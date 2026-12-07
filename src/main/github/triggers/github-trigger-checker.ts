// Polls GitHub via local `gh` API and dispatches deduplicated automation trigger events.
import type { AutomationRunEvent } from '../../../shared/automation-event-triggers'
import type { Automation } from '../../../shared/automations/automation-definition'
import type { Bot } from '../../../shared/bot-types'
import type { GhViewerIdentity, GitHubTriggerApi } from './github-trigger-api-types'
import { GitHubTriggerBackoff } from './github-trigger-backoff'
import {
  githubRuleTargets,
  matchesGitHubRule,
  toAutomationRunEvent,
  type GitHubEventCandidate,
  type GitHubRuleTarget
} from './github-trigger-match'
import { workflowFinishedCandidate } from './github-trigger-pr-events'
import { pollNotificationsScope, pollRepoScope } from './github-trigger-repo-poll'
import {
  emptyGitHubTriggerState,
  hasDeliveredKey,
  listenerKey,
  pruneInactiveGitHubCursors,
  rememberDeliveredKey,
  syncGitHubListeners,
  type GitHubTriggerState
} from './github-trigger-state'
import {
  groupGitHubRuleTargets,
  pollSubjectScope,
  resolveGitHubPlaceSlug,
  type ScopePollContext
} from './github-trigger-subject-poll'

const DEFAULT_INTERVAL_MS = 60_000
const MAX_REMEMBERED_FIRES = 500

export type GitHubTriggerCheckerDeps = {
  automations: () => Pick<Automation, 'id' | 'createdAt' | 'enabled' | 'bot' | 'on'>[]
  bots: () => Pick<Bot, 'id' | 'paused'>[]
  botsEnabled?: () => boolean
  registeredRepos: () => string[] | Promise<string[]>
  isCloudConnected?: () => boolean
  isGhSignedIn: () => Promise<'signed-in' | 'signed-out' | 'missing' | undefined>
  api: GitHubTriggerApi
  runForEvent: (automationId: string, event: AutomationRunEvent) => Promise<unknown>
  readState: () => Promise<GitHubTriggerState>
  writeState: (state: GitHubTriggerState) => Promise<void>
  now?: () => number
  rateLimitResetAt?: () => number | null
  logWarn?: (message: string, details?: Record<string, unknown>) => void
}

/** Local outbound GitHub poller that turns repository & CI activity into automation runs. */
export class GitHubTriggerChecker {
  private readonly now: () => number
  private checking = false
  private stopped = false
  private inflight: Promise<void> | null = null
  private lastTickAt = 0
  private readonly backoff = new GitHubTriggerBackoff()
  private readonly fired = new Set<string>()
  private readonly resolvedRepos = new Map<string, string>()

  constructor(private readonly deps: GitHubTriggerCheckerDeps) {
    this.now = deps.now ?? Date.now
  }

  /** Polls active GitHub trigger scopes when the poll interval has elapsed (coalesced). */
  tick(): Promise<void> {
    if (this.stopped) {
      return Promise.resolve()
    }
    if (this.inflight) {
      return this.inflight
    }
    const current = this.now()
    if (this.lastTickAt > 0 && current - this.lastTickAt < DEFAULT_INTERVAL_MS) {
      return Promise.resolve()
    }
    const run = this.pollOnce().finally(() => {
      if (this.inflight === run) {
        this.inflight = null
      }
    })
    this.inflight = run
    return run
  }

  /** Stops future polls cleanly. */
  stop(): void {
    this.stopped = true
  }

  private async runWithBackoff(
    scopeKey: string,
    now: number,
    work: () => Promise<void>
  ): Promise<void> {
    if (this.stopped || this.backoff.isBackedOff(scopeKey, now)) {
      return
    }
    try {
      await work()
      this.backoff.clear(scopeKey)
    } catch (error) {
      this.backoff.noteFailure(scopeKey, error, now, this.deps.logWarn)
    }
  }

  private async pollOnce(): Promise<void> {
    if (this.checking || this.stopped || this.deps.isCloudConnected?.()) {
      return
    }
    this.checking = true
    try {
      const now = this.now()
      this.lastTickAt = now
      const registeredRepos = await this.deps.registeredRepos()
      const targets = githubRuleTargets(
        this.deps.automations(),
        this.deps.bots(),
        this.deps.botsEnabled?.() ?? true,
        registeredRepos
      )
      const state = await this.deps.readState().catch(() => emptyGitHubTriggerState())
      const beforeJson = JSON.stringify(state)

      if (targets.length === 0) {
        state.listeners = {}
        state.repos = {}
        state.subjects = {}
        delete state.notifications
        await this.persistIfChanged(state, beforeJson)
        return
      }
      if (this.backoff.isBackedOff('auth:gh', now)) {
        return
      }
      if ((await this.deps.isGhSignedIn()) !== 'signed-in') {
        this.backoff.setDelay('auth:gh', now)
        return
      }
      const resetAt = this.deps.rateLimitResetAt?.()
      if (resetAt && resetAt * 1000 > now) {
        return
      }
      const viewer = await this.readViewer(now)
      if (!viewer) {
        return
      }
      syncGitHubListeners(
        state,
        targets.map((t) => ({
          automationId: t.automationId,
          ruleId: t.rule.id,
          createdAt: t.automationCreatedAt
        })),
        now
      )
      await this.pollGroupedScopes(targets, state, viewer, now)
      await this.persistIfChanged(state, beforeJson)
    } finally {
      this.checking = false
    }
  }

  private async readViewer(now: number): Promise<GhViewerIdentity | null> {
    try {
      const viewer = await this.deps.api.getViewer()
      if (!viewer) {
        this.backoff.setDelay('auth:gh', now)
        return null
      }
      this.backoff.clear('auth:gh')
      return viewer
    } catch (error) {
      this.backoff.noteFailure('auth:gh', error, now, this.deps.logWarn)
      return null
    }
  }

  private async pollGroupedScopes(
    targets: readonly GitHubRuleTarget[],
    state: GitHubTriggerState,
    viewer: GhViewerIdentity,
    now: number
  ): Promise<void> {
    const { workflowTargets, subjectGroups, repoGroups, notificationTargets } =
      await groupGitHubRuleTargets(targets, this.deps.api, this.resolvedRepos)

    const ctx: ScopePollContext = {
      api: this.deps.api,
      state,
      viewer,
      now,
      targetSince: (t) =>
        state.listeners[listenerKey(t.automationId, t.rule.id)] ?? (t.automationCreatedAt || now),
      dispatch: (t, candidate, sinceMs) =>
        this.dispatchCandidate(t, candidate, state, viewer, sinceMs)
    }

    for (const target of workflowTargets) {
      if (target.scope.kind !== 'workflow') {
        continue
      }
      const { repoPlace, repoSlugHint, runId } = target.scope
      await this.runWithBackoff(`workflow:${repoPlace}:${runId}`, now, async () => {
        const repoSlug = await resolveGitHubPlaceSlug(
          this.deps.api,
          this.resolvedRepos,
          repoPlace,
          repoSlugHint
        )
        const run = repoSlug ? await this.deps.api.getWorkflowRun(repoSlug, runId) : null
        const candidate = repoSlug && run ? workflowFinishedCandidate(repoSlug, run, now) : null
        if (candidate) {
          await this.dispatchCandidate(target, candidate, state, viewer, 0)
        }
      })
    }
    for (const [subject, group] of subjectGroups) {
      await this.runWithBackoff(`subject:${subject}`, now, () =>
        pollSubjectScope(ctx, subject, group)
      )
    }
    for (const [repoSlug, group] of repoGroups) {
      await this.runWithBackoff(`repo:${repoSlug}`, now, () => pollRepoScope(ctx, repoSlug, group))
    }
    if (notificationTargets.length > 0) {
      await this.runWithBackoff('notifications', now, () =>
        pollNotificationsScope(ctx, notificationTargets)
      )
    }

    pruneInactiveGitHubCursors(
      state,
      new Set(subjectGroups.keys()),
      new Set(repoGroups.keys()),
      notificationTargets.length > 0
    )
  }

  private async dispatchCandidate(
    target: GitHubRuleTarget,
    candidate: GitHubEventCandidate,
    state: GitHubTriggerState,
    viewer: GhViewerIdentity,
    sinceMs: number
  ): Promise<boolean> {
    if (candidate.occurredAt < sinceMs || !matchesGitHubRule(target.rule, candidate, viewer)) {
      return false
    }
    const fireId = `${target.automationId}\0${candidate.key}`
    if (this.fired.has(fireId) || hasDeliveredKey(state, target.automationId, candidate.key)) {
      return false
    }
    try {
      await this.deps.runForEvent(
        target.automationId,
        toAutomationRunEvent(target, candidate, viewer)
      )
    } catch (error) {
      this.deps.logWarn?.('GitHub trigger dispatch failed; will retry on next poll', {
        automationId: target.automationId,
        key: candidate.key,
        reason: error instanceof Error ? error.message : String(error)
      })
      return false
    }
    this.fired.add(fireId)
    if (this.fired.size > MAX_REMEMBERED_FIRES) {
      const first = this.fired.values().next().value
      if (first !== undefined) {
        this.fired.delete(first)
      }
    }
    rememberDeliveredKey(state, target.automationId, candidate.key)
    return true
  }

  private async persistIfChanged(state: GitHubTriggerState, beforeJson: string): Promise<void> {
    if (JSON.stringify(state) !== beforeJson) {
      await this.deps.writeState(state)
    }
  }
}
