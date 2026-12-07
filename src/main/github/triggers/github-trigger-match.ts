// Target scoping, sender/filter matching, sanitization and event construction for GitHub triggers.
import {
  MAX_AUTOMATION_EVENT_TEXT_LENGTH,
  takesOwnEvents,
  type AutomationConnectorEventTrigger,
  type AutomationRunEvent
} from '../../../shared/automation-event-triggers'
import type { Automation } from '../../../shared/automations/automation-definition'
import type { Bot } from '../../../shared/bot-types'
import { inlineUntrusted } from '../../../shared/quoted-text-fence'
import type { GhActor, GhViewerIdentity } from './github-trigger-api-types'

export type GitHubTriggerRule = Extract<AutomationConnectorEventTrigger, { source: 'github' }>

const REPO_SLUG_PATTERN = /^([A-Za-z0-9][A-Za-z0-9._-]{0,99})\/([A-Za-z0-9._-]{1,100})$/
const REPO_REF_PATTERN = /^github:(\d{1,32}):(\d{1,32})$/
const SUBJECT_PATTERN = /^([A-Za-z0-9][A-Za-z0-9._-]{0,99}\/[A-Za-z0-9._-]{1,100})#([1-9]\d{0,9})$/
const RUN_ID_PATTERN = /^\d{1,20}$/

// GitHub events that report system/CI/merge/close outcomes rather than a human request.
const OWNER_ALLOWED_EVENTS = new Set<string>([
  'ci_failed',
  'ci_passed',
  'ci_finished',
  'pr_conflicted',
  'deploy_finished',
  'security_alert',
  'workflow_finished',
  'pr_merged',
  'pr_closed'
])

export type GitHubRuleScope =
  | { kind: 'workflow'; repoPlace: string; repoSlugHint?: string; runId: string }
  | { kind: 'subject'; repoSlug: string; number: number; subject: string }
  | { kind: 'repos'; repoPlaces: string[]; names: Record<string, string> }
  | { kind: 'notifications-and-repos'; repoSlugs: string[] }

export type GitHubRuleTarget = {
  automationId: string
  automationCreatedAt: number
  botId: string
  rule: GitHubTriggerRule
  scope: GitHubRuleScope
}

export type GitHubEventCandidate = {
  event: GitHubTriggerRule['event']
  key: string
  occurredAt: number
  place: string
  subject?: string
  url?: string
  actor?: GhActor | null
  text?: string
  searchableText?: string
  labelName?: string
  /** Force fromOwner when actor was the viewer (computed against viewer identity). */
  fromOwner?: boolean
}

export function isGitHubTriggerRule(
  trigger: Automation['on'] extends (infer T)[] | undefined ? T : never
): trigger is GitHubTriggerRule {
  return trigger.source === 'github'
}

export function parseGitHubRepoSlug(raw: string): string | null {
  const trimmed = raw.trim()
  if (trimmed.includes('..') || !REPO_SLUG_PATTERN.test(trimmed)) {
    return null
  }
  return trimmed.toLowerCase()
}

export function parseGitHubRepoRef(raw: string): { ownerId: string; repoId: string } | null {
  const match = REPO_REF_PATTERN.exec(raw.trim())
  return match ? { ownerId: match[1]!, repoId: match[2]! } : null
}

export function parseGitHubSubject(
  raw: string
): { repoSlug: string; number: number; subject: string } | null {
  const match = SUBJECT_PATTERN.exec(raw.trim())
  if (!match) {
    return null
  }
  const repoSlug = parseGitHubRepoSlug(match[1]!)
  const number = Number(match[2])
  if (!repoSlug || !Number.isSafeInteger(number) || number <= 0) {
    return null
  }
  return { repoSlug, number, subject: `${repoSlug}#${number}` }
}

export function sanitizeGitHubText(raw: string | null | undefined): string {
  if (!raw) {
    return ''
  }
  // Strip C0 control chars except \n and \t, plus DEL, so untrusted payloads cannot inject terminal/format sequences.
  // oxlint-disable-next-line no-control-regex
  const cleaned = raw.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ')
  return cleaned.slice(0, MAX_AUTOMATION_EVENT_TEXT_LENGTH).trim()
}

export function safeGitHubHtmlUrl(raw: string | null | undefined): string | undefined {
  if (!raw) {
    return undefined
  }
  try {
    const url = new URL(raw)
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.toString() : undefined
  } catch {
    return undefined
  }
}

export function isLoginMentioned(text: string | null | undefined, login: string): boolean {
  if (!text || !login) {
    return false
  }
  const escaped = login.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const pattern = new RegExp(`(^|[^A-Za-z0-9_-])@${escaped}(?![A-Za-z0-9_-])`, 'i')
  return pattern.test(text)
}

const NOTIFICATION_SCOPED_EVENTS = new Set<string>(['mentioned', 'review_requested', 'assigned'])

export function githubRuleTargets(
  automations: readonly Pick<Automation, 'id' | 'createdAt' | 'enabled' | 'bot' | 'on'>[],
  bots: readonly Pick<Bot, 'id' | 'paused'>[],
  botsEnabled: boolean,
  registeredRepoSlugs: readonly string[]
): GitHubRuleTarget[] {
  if (!botsEnabled) {
    return []
  }
  const activeBots = new Set(bots.filter((bot) => !bot.paused).map((bot) => bot.id))
  const validRegistered = [
    ...new Set(registeredRepoSlugs.map(parseGitHubRepoSlug).filter((s): s is string => s !== null))
  ]
  const targets: GitHubRuleTarget[] = []
  for (const automation of automations) {
    const botId = automation.bot?.botId
    if (!automation.enabled || !botId || !activeBots.has(botId)) {
      continue
    }
    for (const rule of automation.on ?? []) {
      if (!isGitHubTriggerRule(rule)) {
        continue
      }
      const scope = resolveRuleScope(rule, validRegistered)
      if (scope) {
        targets.push({
          automationId: automation.id,
          automationCreatedAt: automation.createdAt,
          botId,
          rule,
          scope
        })
      }
    }
  }
  return targets
}

function resolveRuleScope(
  rule: GitHubTriggerRule,
  registeredRepos: readonly string[]
): GitHubRuleScope | null {
  if (rule.event === 'workflow_finished') {
    const repoPlace = rule.in?.[0]
    if (!repoPlace || !rule.run || !RUN_ID_PATTERN.test(rule.run)) {
      return null
    }
    return {
      kind: 'workflow',
      repoPlace,
      ...(rule.names?.[repoPlace] ? { repoSlugHint: rule.names[repoPlace] } : {}),
      runId: rule.run
    }
  }
  if (rule.subject) {
    const parsed = parseGitHubSubject(rule.subject)
    return parsed ? { kind: 'subject', ...parsed } : null
  }
  if (rule.in?.length) {
    const repoPlaces = rule.in.filter(
      (place) => parseGitHubRepoSlug(place) !== null || parseGitHubRepoRef(place) !== null
    )
    return repoPlaces.length > 0 ? { kind: 'repos', repoPlaces, names: rule.names ?? {} } : null
  }
  if (NOTIFICATION_SCOPED_EVENTS.has(rule.event)) {
    return { kind: 'notifications-and-repos', repoSlugs: [...registeredRepos] }
  }
  return registeredRepos.length > 0
    ? { kind: 'repos', repoPlaces: [...registeredRepos], names: {} }
    : null
}

function actorMatchesList(
  list: readonly string[],
  actorId: string | undefined,
  actorLogin: string | undefined,
  names?: Record<string, string>
): boolean {
  const loginLower = actorLogin?.toLowerCase()
  return list.some((entry) => {
    const trimmed = entry.trim()
    if (!trimmed) {
      return false
    }
    if (actorId && trimmed === actorId) {
      return true
    }
    const stripped = trimmed.replace(/^@/, '').toLowerCase()
    if (loginLower && stripped === loginLower) {
      return true
    }
    const named = names?.[trimmed]?.replace(/^@/, '').toLowerCase()
    return Boolean(loginLower && named && named === loginLower)
  })
}

export function resolveActorFields(
  actor: GhActor | null | undefined,
  viewer: GhViewerIdentity
): { actorName?: string; actorId?: string; actorLogin?: string; fromOwner: boolean } {
  const actorId =
    actor?.id !== undefined && actor.id !== null && String(actor.id).trim() !== ''
      ? String(actor.id).trim()
      : undefined
  const actorLogin = actor?.login?.trim() || undefined
  const fromOwner =
    (actorId !== undefined && actorId === viewer.id) ||
    (actorLogin !== undefined && actorLogin.toLowerCase() === viewer.login.toLowerCase())
  return {
    ...(actorLogin ? { actorName: inlineUntrusted(actorLogin, 80) } : {}),
    ...(actorId ? { actorId } : {}),
    ...(actorLogin ? { actorLogin } : {}),
    fromOwner
  }
}

export function matchesGitHubRule(
  rule: GitHubTriggerRule,
  candidate: GitHubEventCandidate,
  viewer: GhViewerIdentity
): boolean {
  if (candidate.event !== rule.event) {
    return false
  }
  if (rule.label !== undefined) {
    if (
      rule.event !== 'labeled' ||
      !candidate.labelName ||
      candidate.labelName.toLowerCase() !== rule.label.toLowerCase()
    ) {
      return false
    }
  }
  const resolvedActor = resolveActorFields(candidate.actor, viewer)
  const fromOwner = candidate.fromOwner ?? resolvedActor.fromOwner
  if (!OWNER_ALLOWED_EVENTS.has(rule.event)) {
    if (takesOwnEvents(rule)) {
      if (fromOwner && rule.fromOwner !== true) {
        return false
      }
    } else if (fromOwner) {
      // Prevent self-trigger loops when the bot acts as the owner via gh.
      return false
    }
  }
  if (
    rule.exceptFrom?.length &&
    actorMatchesList(rule.exceptFrom, resolvedActor.actorId, resolvedActor.actorLogin, rule.names)
  ) {
    return false
  }
  if (rule.from?.length || rule.fromOwner) {
    const matchedFrom =
      (rule.fromOwner === true && fromOwner) ||
      (rule.from?.length
        ? actorMatchesList(rule.from, resolvedActor.actorId, resolvedActor.actorLogin, rule.names)
        : false)
    if (!matchedFrom) {
      return false
    }
  }
  if (rule.textContains) {
    const haystack = (candidate.searchableText ?? candidate.text ?? '').toLowerCase()
    if (!haystack.includes(rule.textContains.toLowerCase())) {
      return false
    }
  }
  return true
}

export function toAutomationRunEvent(
  target: GitHubRuleTarget,
  candidate: GitHubEventCandidate,
  viewer: GhViewerIdentity
): AutomationRunEvent {
  const actor = resolveActorFields(candidate.actor, viewer)
  const fromOwner = candidate.fromOwner ?? actor.fromOwner
  const text = sanitizeGitHubText(candidate.text)
  const url = safeGitHubHtmlUrl(candidate.url)
  return {
    triggerId: target.rule.id,
    source: 'github',
    event: target.rule.event,
    key: candidate.key,
    ...(candidate.subject ? { subject: candidate.subject } : {}),
    occurredAt: candidate.occurredAt,
    ...(actor.actorName ? { actor: actor.actorName } : {}),
    ...(actor.actorId ? { actorId: actor.actorId } : {}),
    ...(fromOwner ? { fromOwner: true as const } : {}),
    place: inlineUntrusted(candidate.place, 120),
    ...(url ? { url } : {}),
    ...(text ? { text } : {})
  }
}
