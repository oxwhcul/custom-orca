// Maps GitHub workflow run, pull request state, and check rollup payloads into trigger candidates.
import { inlineUntrusted } from '../../../shared/quoted-text-fence'
import {
  classifyPRCheckRollupResult,
  normalizeRollupCheck
} from '../../../shared/source-control/checks/pr-check-status'
import {
  classifyCheckOutcome,
  summarizeProviderChecks
} from '../../../shared/source-control/checks/provider-check-summary'
import type { GhPullRequest, GhWorkflowRun } from './github-trigger-api-types'
import type { GitHubEventCandidate } from './github-trigger-match'
import type { GitHubPullCursorState, GitHubSubjectCursorState } from './github-trigger-state'

const SIX_HOURS_MS = 6 * 60 * 60_000

const FAILED_WORKFLOW_CONCLUSIONS = new Set([
  'failure',
  'cancelled',
  'timed_out',
  'action_required',
  'startup_failure',
  'stale'
])

export function parseIsoMs(iso: string | null | undefined): number | null {
  if (!iso) {
    return null
  }
  const ms = Date.parse(iso)
  return Number.isFinite(ms) ? ms : null
}

/** Maps a completed GitHub Actions workflow run into a `workflow_finished` candidate. */
export function workflowFinishedCandidate(
  repoSlug: string,
  run: GhWorkflowRun,
  now: number
): GitHubEventCandidate | null {
  if (run.status?.toLowerCase() !== 'completed') {
    return null
  }
  const conclusion = (run.conclusion ?? 'unknown').toLowerCase()
  const occurredAt = parseIsoMs(run.updated_at) ?? parseIsoMs(run.created_at) ?? now
  const attempt = run.run_attempt ?? 1
  const branch = inlineUntrusted(run.head_branch || run.head_sha?.slice(0, 7) || 'default', 80)
  const name = inlineUntrusted(run.name || 'Workflow run', 120)
  return {
    event: 'workflow_finished',
    key: `github:workflow_finished:${repoSlug}:${run.id}:attempt:${attempt}:${conclusion}`,
    occurredAt,
    place: repoSlug,
    ...(run.html_url ? { url: run.html_url } : {}),
    actor: run.triggering_actor ?? run.actor,
    text: `${name} #${run.run_number ?? run.id} on ${branch}: completed [conclusion=${conclusion}]`
  }
}

/** Maps a failed repo-level workflow run into a `ci_failed` candidate. */
export function workflowRunCiFailedCandidate(
  repoSlug: string,
  run: GhWorkflowRun,
  sinceMs: number
): GitHubEventCandidate | null {
  if (run.status?.toLowerCase() !== 'completed') {
    return null
  }
  const conclusion = (run.conclusion ?? '').toLowerCase()
  if (!FAILED_WORKFLOW_CONCLUSIONS.has(conclusion)) {
    return null
  }
  const occurredAt = parseIsoMs(run.updated_at) ?? parseIsoMs(run.created_at)
  if (!occurredAt || occurredAt < sinceMs) {
    return null
  }
  const prNumber = run.pull_requests?.[0]?.number
  const subject = prNumber ? `${repoSlug}#${prNumber}` : undefined
  const commitKey = run.head_sha ? run.head_sha.toLowerCase() : String(run.id)
  const name = inlineUntrusted(run.name || 'Workflow', 120)
  const branch = inlineUntrusted(run.head_branch || run.head_sha?.slice(0, 7) || repoSlug, 80)
  return {
    event: 'ci_failed',
    key: `github:ci_failed:${repoSlug}:${commitKey}`,
    occurredAt,
    place: repoSlug,
    ...(subject ? { subject } : {}),
    ...(run.html_url ? { url: run.html_url } : {}),
    actor: run.triggering_actor ?? run.actor,
    text: `${name} (${conclusion}) on ${branch}`
  }
}

/** Maps PR creation, merge, close, draft->ready, force-push, and conflict transitions. */
export function pullRequestStateCandidates(
  repoSlug: string,
  pr: GhPullRequest,
  prior:
    | Pick<GitHubPullCursorState | GitHubSubjectCursorState, 'headSha' | 'draft' | 'mergeable'>
    | undefined,
  sinceMs: number,
  now: number,
  includeConflict = false
): GitHubEventCandidate[] {
  const out: GitHubEventCandidate[] = []
  const subject = `${repoSlug}#${pr.number}`
  const title = inlineUntrusted(pr.title || `PR #${pr.number}`, 160)
  const createdAt = parseIsoMs(pr.created_at)
  if (createdAt && createdAt >= sinceMs) {
    out.push({
      event: 'pr_opened',
      key: `github:pr_opened:${subject}`,
      occurredAt: createdAt,
      place: repoSlug,
      subject,
      ...(pr.html_url ? { url: pr.html_url } : {}),
      actor: pr.user,
      text: `${title}\n${pr.body ?? ''}`.trim()
    })
  }
  const mergedAt = parseIsoMs(pr.merged_at)
  if (mergedAt && mergedAt >= sinceMs) {
    out.push({
      event: 'pr_merged',
      key: `github:pr_merged:${subject}:${pr.merged_at}`,
      occurredAt: mergedAt,
      place: repoSlug,
      subject,
      ...(pr.html_url ? { url: pr.html_url } : {}),
      actor: pr.merged_by ?? pr.user,
      text: `Merged: ${title}`
    })
  }
  const closedAt = parseIsoMs(pr.closed_at)
  if (pr.state?.toLowerCase() === 'closed' && !pr.merged_at && closedAt && closedAt >= sinceMs) {
    out.push({
      event: 'pr_closed',
      key: `github:pr_closed:${subject}:${pr.closed_at}`,
      occurredAt: closedAt,
      place: repoSlug,
      subject,
      ...(pr.html_url ? { url: pr.html_url } : {}),
      actor: pr.user,
      text: `Closed without merging: ${title}`
    })
  }
  if (pr.state?.toLowerCase() === 'open') {
    const updatedAt = parseIsoMs(pr.updated_at) ?? now
    if (prior?.draft === true && pr.draft === false) {
      out.push({
        event: 'pr_ready',
        key: `github:pr_ready:${subject}:${pr.updated_at ?? now}`,
        occurredAt: updatedAt,
        place: repoSlug,
        subject,
        ...(pr.html_url ? { url: pr.html_url } : {}),
        actor: pr.user,
        text: `Ready for review: ${title}`
      })
    }
    const headSha = pr.head?.sha?.trim()
    if (headSha && prior?.headSha && prior.headSha !== headSha) {
      out.push({
        event: 'pr_pushed',
        key: `github:pr_pushed:${subject}:${headSha}`,
        occurredAt: updatedAt,
        place: repoSlug,
        subject,
        ...(pr.html_url ? { url: pr.html_url } : {}),
        actor: pr.user,
        text: `New commits pushed (${headSha.slice(0, 7)}) to ${title}`
      })
    }
    if (includeConflict && pr.mergeable === false && prior?.mergeable !== false) {
      const baseSha = pr.base?.sha?.trim() ?? 'base'
      out.push({
        event: 'pr_conflicted',
        key: `github:pr_conflicted:${subject}:${headSha ?? 'head'}:${baseSha}`,
        occurredAt: updatedAt,
        place: repoSlug,
        subject,
        ...(pr.html_url ? { url: pr.html_url } : {}),
        text: `Merge conflicts detected on ${title}`
      })
    }
  }
  return out
}

/** Maps a PR's head check rollup into `ci_failed`, `ci_passed`, and `ci_finished` candidates. */
export function pullRequestCiCandidates(args: {
  repoSlug: string
  pr: GhPullRequest
  rollup: readonly unknown[]
  headFirstSeenAt: number
  emitted: readonly string[]
  now: number
}): {
  candidates: GitHubEventCandidate[]
  emittedKinds: ('ci_failed' | 'ci_passed' | 'ci_finished')[]
} {
  const { repoSlug, pr, rollup, headFirstSeenAt, emitted, now } = args
  const headSha = pr.head?.sha?.trim()
  if (!headSha || rollup.length === 0) {
    return { candidates: [], emittedKinds: [] }
  }
  const subject = `${repoSlug}#${pr.number}`
  const shortSha = headSha.slice(0, 7)
  const normalized = rollup.map(normalizeRollupCheck)
  const summary = summarizeProviderChecks(normalized)
  const result = classifyPRCheckRollupResult(rollup, true)
  const nonPassingNames: string[] = []
  for (let i = 0; i < rollup.length; i++) {
    const row = rollup[i]
    const norm = normalized[i]!
    const actionRequired = (norm.conclusion ?? '').toLowerCase() === 'action_required'
    if (classifyCheckOutcome(norm) === 'failed' || actionRequired) {
      const rawName =
        row && typeof row === 'object'
          ? 'name' in row && typeof row.name === 'string'
            ? row.name
            : 'context' in row && typeof row.context === 'string'
              ? row.context
              : 'check'
          : 'check'
      const label = actionRequired ? 'waiting for approval' : (norm.conclusion ?? 'failed')
      nonPassingNames.push(`${inlineUntrusted(rawName, 80)} (${label})`)
    }
  }
  const candidates: GitHubEventCandidate[] = []
  const emittedKinds: ('ci_failed' | 'ci_passed' | 'ci_finished')[] = []
  if (!emitted.includes('ci_failed') && nonPassingNames.length > 0) {
    emittedKinds.push('ci_failed')
    candidates.push({
      event: 'ci_failed',
      key: `github:ci_failed:${repoSlug}:${headSha}`,
      occurredAt: now,
      place: repoSlug,
      subject,
      ...(pr.html_url ? { url: pr.html_url } : {}),
      text: `CI check did not pass on ${subject} (${shortSha}): ${nonPassingNames.slice(0, 5).join(', ')}`
    })
  }
  if (!emitted.includes('ci_passed') && result.final && result.verdict === 'success') {
    emittedKinds.push('ci_passed')
    candidates.push({
      event: 'ci_passed',
      key: `github:ci_passed:${repoSlug}:${headSha}`,
      occurredAt: now,
      place: repoSlug,
      subject,
      ...(pr.html_url ? { url: pr.html_url } : {}),
      text: `All ${summary.total} CI checks passed on ${subject} (${shortSha})`
    })
  }
  if (!emitted.includes('ci_finished')) {
    if (result.final) {
      const token = result.verdict === 'success' ? 'result=passed' : 'result=failed'
      const details =
        nonPassingNames.length > 0 ? `: ${nonPassingNames.slice(0, 5).join(', ')}` : ''
      emittedKinds.push('ci_finished')
      candidates.push({
        event: 'ci_finished',
        key: `github:ci_finished:${repoSlug}:${headSha}`,
        occurredAt: now,
        place: repoSlug,
        subject,
        ...(pr.html_url ? { url: pr.html_url } : {}),
        text: `CI finished (${token}) on ${subject} (${shortSha})${details}`
      })
    } else if (summary.total > 0 && summary.pending > 0 && now - headFirstSeenAt >= SIX_HOURS_MS) {
      emittedKinds.push('ci_finished')
      candidates.push({
        event: 'ci_finished',
        key: `github:ci_finished:${repoSlug}:${headSha}`,
        occurredAt: now,
        place: repoSlug,
        subject,
        ...(pr.html_url ? { url: pr.html_url } : {}),
        text: `CI still running after 6 hours (result=pending) on ${subject} (${shortSha})`
      })
    }
  }
  return { candidates, emittedKinds }
}
