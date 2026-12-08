// Maps GitHub issues, comments, reviews, issue events, deployments, security alerts and notifications.
import { inlineUntrusted } from '../../../shared/quoted-text-fence'
import type {
  GhActor,
  GhComment,
  GhDeployment,
  GhDeploymentStatus,
  GhIssue,
  GhIssueEvent,
  GhNotification,
  GhReview,
  GhSecurityAlert,
  GhSecurityAlertKind,
  GhViewerIdentity
} from './github-trigger-api-types'
import type { GitHubEventCandidate } from './github-trigger-match'
import { isLoginMentioned } from './github-trigger-match'
import { parseIsoMs } from './github-trigger-pr-events'

function issueNumberFromApiUrl(url: string | null | undefined): number | undefined {
  if (!url) {
    return undefined
  }
  const match = /\/(?:issues|pulls)\/([1-9]\d*)(?:[/?#]|$)/.exec(url)
  return match ? Number(match[1]) : undefined
}

/** Maps issue creation and closure into `issue_opened` / `issue_closed` candidates. */
export function issueCandidates(
  repoSlug: string,
  issue: GhIssue,
  sinceMs: number
): GitHubEventCandidate[] {
  if (issue.pull_request) {
    return []
  }
  const out: GitHubEventCandidate[] = []
  const subject = `${repoSlug}#${issue.number}`
  const title = inlineUntrusted(issue.title || `Issue #${issue.number}`, 160)
  const createdAt = parseIsoMs(issue.created_at)
  if (createdAt && createdAt >= sinceMs) {
    out.push({
      event: 'issue_opened',
      key: `github:issue_opened:${subject}`,
      occurredAt: createdAt,
      place: repoSlug,
      subject,
      ...(issue.html_url ? { url: issue.html_url } : {}),
      actor: issue.user,
      text: `${title}\n${issue.body ?? ''}`.trim()
    })
  }
  const closedAt = parseIsoMs(issue.closed_at)
  if (issue.state?.toLowerCase() === 'closed' && closedAt && closedAt >= sinceMs) {
    out.push({
      event: 'issue_closed',
      key: `github:issue_closed:${subject}:${issue.closed_at}`,
      occurredAt: closedAt,
      place: repoSlug,
      subject,
      ...(issue.html_url ? { url: issue.html_url } : {}),
      actor: issue.user,
      text: `Closed issue: ${title}`
    })
  }
  return out
}

/** Maps an issue or PR review comment into `comment`/`review_comment` plus optional `mentioned`. */
export function commentCandidates(
  repoSlug: string,
  comment: GhComment,
  kind: 'comment' | 'review_comment',
  sinceMs: number,
  viewer: GhViewerIdentity,
  explicitSubjectNumber?: number
): GitHubEventCandidate[] {
  const createdAt = parseIsoMs(comment.created_at)
  if (!createdAt || createdAt < sinceMs) {
    return []
  }
  const num =
    explicitSubjectNumber ?? issueNumberFromApiUrl(comment.issue_url ?? comment.pull_request_url)
  const subject = num ? `${repoSlug}#${num}` : undefined
  const body = comment.body ?? ''
  const base = {
    occurredAt: createdAt,
    place: repoSlug,
    ...(subject ? { subject } : {}),
    ...(comment.html_url ? { url: comment.html_url } : {}),
    actor: comment.user,
    text: body
  }
  const out: GitHubEventCandidate[] = [
    { ...base, event: kind, key: `github:${kind}:${repoSlug}:${comment.id}` }
  ]
  if (isLoginMentioned(body, viewer.login)) {
    out.push({
      ...base,
      event: 'mentioned',
      key: `github:mentioned:${repoSlug}:${kind}:${comment.id}`
    })
  }
  return out
}

/** Maps a submitted PR review into `review` plus optional `mentioned`. */
export function reviewCandidates(
  repoSlug: string,
  prNumber: number,
  review: GhReview,
  sinceMs: number,
  viewer: GhViewerIdentity
): GitHubEventCandidate[] {
  const state = (review.state ?? '').toUpperCase()
  if (state === 'PENDING') {
    return []
  }
  const submittedAt = parseIsoMs(review.submitted_at)
  if (!submittedAt || submittedAt < sinceMs) {
    return []
  }
  const subject = `${repoSlug}#${prNumber}`
  const body = review.body ?? ''
  const base = {
    occurredAt: submittedAt,
    place: repoSlug,
    subject,
    ...(review.html_url ? { url: review.html_url } : {}),
    actor: review.user,
    text: body ? `[${state}] ${body}` : `Submitted review: ${state}`
  }
  const out: GitHubEventCandidate[] = [
    { ...base, event: 'review', key: `github:review:${repoSlug}:${review.id}` }
  ]
  if (isLoginMentioned(body, viewer.login)) {
    out.push({
      ...base,
      event: 'mentioned',
      key: `github:mentioned:${repoSlug}:review:${review.id}`
    })
  }
  return out
}

/** Maps repo/subject issue events (`labeled`, `assigned`, `review_requested`). */
export function issueEventCandidates(
  repoSlug: string,
  ev: GhIssueEvent,
  sinceMs: number,
  viewer: GhViewerIdentity,
  explicitSubjectNumber?: number
): GitHubEventCandidate[] {
  const createdAt = parseIsoMs(ev.created_at)
  if (!createdAt || createdAt < sinceMs) {
    return []
  }
  const num = explicitSubjectNumber ?? ev.issue?.number
  const subject = num ? `${repoSlug}#${num}` : undefined
  const url = ev.issue?.html_url ?? undefined
  const title = ev.issue?.title ? inlineUntrusted(ev.issue.title, 160) : (subject ?? repoSlug)
  const kind = (ev.event ?? '').toLowerCase()
  const shared = {
    occurredAt: createdAt,
    place: repoSlug,
    ...(subject ? { subject } : {}),
    ...(url ? { url } : {}),
    actor: ev.actor
  }
  if (kind === 'labeled' && ev.label?.name) {
    const labelName = inlineUntrusted(ev.label.name, 80)
    return [
      {
        ...shared,
        event: 'labeled',
        key: `github:labeled:${repoSlug}:${ev.id}`,
        labelName: ev.label.name,
        text: `Added label "${labelName}" on ${title}`
      }
    ]
  }
  if (kind === 'assigned' && ev.assignee?.login?.toLowerCase() === viewer.login.toLowerCase()) {
    return [
      {
        ...shared,
        event: 'assigned',
        key: `github:assigned:${repoSlug}:${ev.id}`,
        text: `Assigned you to ${title}`
      }
    ]
  }
  if (
    kind === 'review_requested' &&
    ev.requested_reviewer?.login?.toLowerCase() === viewer.login.toLowerCase()
  ) {
    return [
      {
        ...shared,
        event: 'review_requested',
        key: `github:review_requested:${repoSlug}:${ev.id}`,
        text: `Requested your review on ${title}`
      }
    ]
  }
  return []
}

const TERMINAL_DEPLOY_STATES = new Set(['success', 'failure', 'error'])

/** Maps terminal deployment statuses into `deploy_finished`. */
export function deploymentCandidate(
  repoSlug: string,
  deployment: GhDeployment,
  status: GhDeploymentStatus,
  sinceMs: number
): GitHubEventCandidate | null {
  const state = (status.state ?? '').toLowerCase()
  if (!TERMINAL_DEPLOY_STATES.has(state)) {
    return null
  }
  const createdAt = parseIsoMs(status.created_at)
  if (!createdAt || createdAt < sinceMs) {
    return null
  }
  const env = inlineUntrusted(status.environment ?? deployment.environment ?? 'deployment', 80)
  const desc = status.description ? ` — ${inlineUntrusted(status.description, 200)}` : ''
  const url = status.target_url ?? status.log_url ?? undefined
  return {
    event: 'deploy_finished',
    key: `github:deploy_finished:${repoSlug}:${deployment.id}:${status.id}`,
    occurredAt: createdAt,
    place: repoSlug,
    ...(url ? { url } : {}),
    actor: status.creator ?? deployment.creator,
    text: `Deployment to ${env} finished (${state})${desc}`
  }
}

/** Maps Dependabot, code-scanning, and secret-scanning alerts into `security_alert`. */
export function securityAlertCandidate(
  repoSlug: string,
  kind: GhSecurityAlertKind,
  alert: GhSecurityAlert,
  sinceMs: number
): GitHubEventCandidate | null {
  const createdAt = parseIsoMs(alert.created_at)
  if (!createdAt || createdAt < sinceMs) {
    return null
  }
  const idPart = alert.number !== undefined ? String(alert.number) : String(createdAt)
  const summary =
    kind === 'dependabot'
      ? `Dependabot alert (${inlineUntrusted(alert.security_advisory?.severity ?? 'unknown', 30)}): ${inlineUntrusted(alert.dependency?.package?.name ?? 'package', 80)} — ${inlineUntrusted(alert.security_advisory?.summary ?? 'vulnerability', 200)}`
      : kind === 'code_scanning'
        ? `Code scanning alert (${inlineUntrusted(alert.rule?.severity ?? 'unknown', 30)}): ${inlineUntrusted(alert.rule?.description ?? alert.rule?.id ?? 'finding', 200)}`
        : `Secret scanning alert: ${inlineUntrusted(alert.secret_type_display_name ?? alert.secret_type ?? 'secret detected', 160)}`
  return {
    event: 'security_alert',
    key: `github:security_alert:${repoSlug}:${kind}:${idPart}`,
    occurredAt: createdAt,
    place: repoSlug,
    ...(alert.html_url ? { url: alert.html_url } : {}),
    text: summary
  }
}

/** Maps a participating GitHub notification into `mentioned`, `review_requested`, or `assigned`. */
export function notificationCandidate(
  notification: GhNotification,
  sinceMs: number,
  detail?: { actor?: GhActor | null; body?: string | null; html_url?: string | null }
): GitHubEventCandidate | null {
  const updatedAt = parseIsoMs(notification.updated_at)
  if (!updatedAt || updatedAt < sinceMs) {
    return null
  }
  const repoSlug = notification.repository?.full_name?.toLowerCase()
  if (!repoSlug) {
    return null
  }
  const reason = (notification.reason ?? '').toLowerCase()
  const event =
    reason === 'mention' || reason === 'team_mention'
      ? ('mentioned' as const)
      : reason === 'review_requested'
        ? ('review_requested' as const)
        : reason === 'assign'
          ? ('assigned' as const)
          : null
  if (!event) {
    return null
  }
  const num = issueNumberFromApiUrl(notification.subject?.url)
  const subject = num ? `${repoSlug}#${num}` : undefined
  const title = inlineUntrusted(notification.subject?.title ?? subject ?? repoSlug, 160)
  const url = detail?.html_url ?? notification.repository?.html_url ?? undefined
  return {
    event,
    key: `github:${event}:notif:${notification.id}:${notification.updated_at ?? updatedAt}`,
    occurredAt: updatedAt,
    place: repoSlug,
    ...(subject ? { subject } : {}),
    ...(url ? { url } : {}),
    actor: detail?.actor,
    text: detail?.body ? `${title}\n${detail.body}` : title
  }
}
