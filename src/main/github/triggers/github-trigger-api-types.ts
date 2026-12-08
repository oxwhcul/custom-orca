// Typed REST payloads and API interface used by the local outbound GitHub trigger poller.

export type GhActor = {
  id?: number | string
  login?: string
  type?: string
}

export type GhLabel = {
  name?: string
}

export type GhWorkflowRun = {
  id: number
  name?: string | null
  run_number?: number
  run_attempt?: number
  status?: string | null
  conclusion?: string | null
  head_branch?: string | null
  head_sha?: string | null
  html_url?: string | null
  created_at?: string | null
  updated_at?: string | null
  actor?: GhActor | null
  triggering_actor?: GhActor | null
  pull_requests?: { number?: number }[] | null
}

export type GhPullRequest = {
  number: number
  title?: string | null
  body?: string | null
  state?: string | null
  draft?: boolean
  merged?: boolean
  mergeable?: boolean | null
  mergeable_state?: string | null
  html_url?: string | null
  created_at?: string | null
  updated_at?: string | null
  closed_at?: string | null
  merged_at?: string | null
  user?: GhActor | null
  merged_by?: GhActor | null
  head?: { sha?: string | null; ref?: string | null } | null
  base?: { sha?: string | null; ref?: string | null } | null
}

export type GhIssue = {
  number: number
  title?: string | null
  body?: string | null
  state?: string | null
  html_url?: string | null
  created_at?: string | null
  updated_at?: string | null
  closed_at?: string | null
  user?: GhActor | null
  pull_request?: unknown
}

export type GhComment = {
  id: number
  body?: string | null
  html_url?: string | null
  created_at?: string | null
  updated_at?: string | null
  user?: GhActor | null
  issue_url?: string | null
  pull_request_url?: string | null
}

export type GhReview = {
  id: number
  body?: string | null
  state?: string | null
  html_url?: string | null
  submitted_at?: string | null
  user?: GhActor | null
}

export type GhIssueEvent = {
  id: number
  event?: string | null
  created_at?: string | null
  actor?: GhActor | null
  label?: GhLabel | null
  assignee?: GhActor | null
  requested_reviewer?: GhActor | null
  issue?: {
    number?: number
    title?: string | null
    html_url?: string | null
    pull_request?: unknown
  } | null
}

export type GhDeployment = {
  id: number
  environment?: string | null
  ref?: string | null
  sha?: string | null
  created_at?: string | null
  updated_at?: string | null
  creator?: GhActor | null
}

export type GhDeploymentStatus = {
  id: number
  state?: string | null
  description?: string | null
  environment?: string | null
  target_url?: string | null
  log_url?: string | null
  created_at?: string | null
  creator?: GhActor | null
}

export type GhSecurityAlertKind = 'dependabot' | 'code_scanning' | 'secret_scanning'

export type GhSecurityAlert = {
  number?: number
  state?: string | null
  html_url?: string | null
  created_at?: string | null
  rule?: { id?: string | null; description?: string | null; severity?: string | null } | null
  security_advisory?: { summary?: string | null; severity?: string | null } | null
  dependency?: { package?: { name?: string | null } | null } | null
  secret_type_display_name?: string | null
  secret_type?: string | null
}

export type GhNotification = {
  id: string
  reason?: string | null
  updated_at?: string | null
  subject?: {
    title?: string | null
    url?: string | null
    latest_comment_url?: string | null
    type?: string | null
  } | null
  repository?: {
    full_name?: string | null
    html_url?: string | null
  } | null
}

export type GhViewerIdentity = {
  id: string
  login: string
}

export type GhRepoIdentity = {
  id: string
  ownerId: string
  fullName: string
}

export type GhNotificationDetail = {
  user?: GhActor | null
  actor?: GhActor | null
  body?: string | null
  html_url?: string | null
}

export type GitHubTriggerApi = {
  getViewer(): Promise<GhViewerIdentity | null>
  resolveRepo(slugOrRef: string): Promise<GhRepoIdentity | null>
  getWorkflowRun(repoSlug: string, runId: string): Promise<GhWorkflowRun | null>
  listWorkflowRuns(repoSlug: string): Promise<GhWorkflowRun[]>
  getPullRequest(repoSlug: string, number: number): Promise<GhPullRequest | null>
  getPRCheckRollup(repoSlug: string, headSha: string): Promise<unknown[] | null>
  listPullRequests(repoSlug: string): Promise<GhPullRequest[]>
  listIssues(repoSlug: string, sinceIso: string): Promise<GhIssue[]>
  listIssueComments(repoSlug: string, sinceIso: string, prNumber?: number): Promise<GhComment[]>
  listReviewComments(repoSlug: string, sinceIso: string, prNumber?: number): Promise<GhComment[]>
  listPRReviews(repoSlug: string, prNumber: number): Promise<GhReview[]>
  listIssueEvents(repoSlug: string, prNumber?: number): Promise<GhIssueEvent[]>
  listDeployments(repoSlug: string): Promise<GhDeployment[]>
  listDeploymentStatuses(repoSlug: string, deploymentId: number): Promise<GhDeploymentStatus[]>
  listSecurityAlerts(
    repoSlug: string,
    kind: GhSecurityAlertKind
  ): Promise<{ status: 'ok'; alerts: GhSecurityAlert[] } | { status: 'disabled' }>
  listNotifications(
    sinceIso?: string,
    lastModified?: string
  ): Promise<{ notModified: boolean; lastModified?: string; notifications: GhNotification[] }>
  readApiResource(apiUrl: string): Promise<GhNotificationDetail | null>
}
