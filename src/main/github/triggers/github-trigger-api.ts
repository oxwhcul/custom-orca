// Local GitHub REST client backed by the signed-in `gh` CLI.
// Validates repo slugs, run IDs, and API URLs strictly and respects Orca's rate-limit guard.
import { ghExecFileAsync } from '../../git/command-runner/hosted-cli/gh-exec-file'
import { noteRateLimitSpend, rateLimitGuard } from '../api/rate-limit'
import { readRestPRCheckRollup } from '../client/check/rest-pr-check-pages'
import type {
  GhComment,
  GhDeployment,
  GhDeploymentStatus,
  GhIssue,
  GhIssueEvent,
  GhNotification,
  GhNotificationDetail,
  GhPullRequest,
  GhRepoIdentity,
  GhReview,
  GhSecurityAlert,
  GhSecurityAlertKind,
  GhViewerIdentity,
  GhWorkflowRun,
  GitHubTriggerApi
} from './github-trigger-api-types'
import {
  GH_API_TIMEOUT_MS,
  ghApiJson,
  GitHubTriggerApiError,
  parseIncludedHttpResponse,
  requireGitHubRepoParts,
  toGitHubApiError
} from './github-trigger-http'
import { parseGitHubRepoRef } from './github-trigger-match'

export { GitHubTriggerApiError }

const VIEWER_CACHE_TTL_MS = 5 * 60_000
const REPO_IDENTITY_CACHE_TTL_MS = 10 * 60_000

export function createGhTriggerApi(): GitHubTriggerApi {
  let viewerCache: { value: GhViewerIdentity; expiresAt: number } | null = null
  const repoCache = new Map<string, { value: GhRepoIdentity; expiresAt: number }>()

  async function resolveRepo(slugOrRef: string): Promise<GhRepoIdentity | null> {
    const key = slugOrRef.trim().toLowerCase()
    const now = Date.now()
    const cached = repoCache.get(key)
    if (cached && cached.expiresAt > now) {
      return cached.value
    }
    const ref = parseGitHubRepoRef(key)
    let path: string
    if (ref) {
      path = `repositories/${ref.repoId}`
    } else {
      const { owner, repo } = requireGitHubRepoParts(key)
      path = `repos/${owner}/${repo}`
    }
    try {
      const data = await ghApiJson<{ id?: number; owner?: { id?: number }; full_name?: string }>(
        path
      )
      if (!data.id || !data.owner?.id || !data.full_name) {
        return null
      }
      const identity: GhRepoIdentity = {
        id: String(data.id),
        ownerId: String(data.owner.id),
        fullName: data.full_name.toLowerCase()
      }
      repoCache.set(key, { value: identity, expiresAt: now + REPO_IDENTITY_CACHE_TTL_MS })
      repoCache.set(identity.fullName, {
        value: identity,
        expiresAt: now + REPO_IDENTITY_CACHE_TTL_MS
      })
      return identity
    } catch (error) {
      const apiError = toGitHubApiError(error)
      if (apiError.status === 404) {
        return null
      }
      throw apiError
    }
  }

  return {
    async getViewer() {
      const now = Date.now()
      if (viewerCache && viewerCache.expiresAt > now) {
        return viewerCache.value
      }
      try {
        const data = await ghApiJson<{ id?: number; login?: string }>('user')
        if (!data.id || !data.login?.trim()) {
          return null
        }
        const value: GhViewerIdentity = { id: String(data.id), login: data.login.trim() }
        viewerCache = { value, expiresAt: now + VIEWER_CACHE_TTL_MS }
        return value
      } catch (error) {
        const apiError = toGitHubApiError(error)
        if (apiError.status === 401) {
          viewerCache = null
          return null
        }
        throw apiError
      }
    },

    resolveRepo,

    async getWorkflowRun(repoSlug, runId) {
      if (!/^\d{1,20}$/.test(runId)) {
        return null
      }
      const { owner, repo } = requireGitHubRepoParts(repoSlug)
      try {
        return await ghApiJson<GhWorkflowRun>(`repos/${owner}/${repo}/actions/runs/${runId}`)
      } catch (error) {
        const apiError = toGitHubApiError(error)
        if (apiError.status === 404) {
          return null
        }
        throw apiError
      }
    },

    async listWorkflowRuns(repoSlug) {
      const { owner, repo } = requireGitHubRepoParts(repoSlug)
      const res = await ghApiJson<{ workflow_runs?: GhWorkflowRun[] }>(
        `repos/${owner}/${repo}/actions/runs?per_page=30`
      )
      return Array.isArray(res.workflow_runs) ? res.workflow_runs : []
    },

    async getPullRequest(repoSlug, number) {
      const { owner, repo } = requireGitHubRepoParts(repoSlug)
      try {
        return await ghApiJson<GhPullRequest>(`repos/${owner}/${repo}/pulls/${number}`)
      } catch (error) {
        const apiError = toGitHubApiError(error)
        if (apiError.status === 404) {
          return null
        }
        throw apiError
      }
    },

    async getPRCheckRollup(repoSlug, headSha) {
      if (!/^[0-9a-f]{7,64}$/i.test(headSha)) {
        return null
      }
      const repository = requireGitHubRepoParts(repoSlug)
      const guard = rateLimitGuard('core')
      if (guard.blocked) {
        throw new GitHubTriggerApiError('GitHub API rate limit guard active', 429, true)
      }
      try {
        return await readRestPRCheckRollup(repository, headSha, { host: 'github.com' }, 3)
      } catch (error) {
        throw toGitHubApiError(error)
      }
    },

    async listPullRequests(repoSlug) {
      const { owner, repo } = requireGitHubRepoParts(repoSlug)
      const rows = await ghApiJson<GhPullRequest[]>(
        `repos/${owner}/${repo}/pulls?state=all&sort=updated&direction=desc&per_page=30`
      )
      return Array.isArray(rows) ? rows : []
    },

    async listIssues(repoSlug, sinceIso) {
      const { owner, repo } = requireGitHubRepoParts(repoSlug)
      const rows = await ghApiJson<GhIssue[]>(
        `repos/${owner}/${repo}/issues?state=all&sort=updated&direction=desc&since=${encodeURIComponent(sinceIso)}&per_page=50`
      )
      return Array.isArray(rows) ? rows : []
    },

    async listIssueComments(repoSlug, sinceIso, prNumber) {
      const { owner, repo } = requireGitHubRepoParts(repoSlug)
      const path =
        prNumber !== undefined
          ? `repos/${owner}/${repo}/issues/${prNumber}/comments?since=${encodeURIComponent(sinceIso)}&per_page=100`
          : `repos/${owner}/${repo}/issues/comments?sort=created&direction=desc&since=${encodeURIComponent(sinceIso)}&per_page=50`
      const rows = await ghApiJson<GhComment[]>(path)
      return Array.isArray(rows) ? rows : []
    },

    async listReviewComments(repoSlug, sinceIso, prNumber) {
      const { owner, repo } = requireGitHubRepoParts(repoSlug)
      const path =
        prNumber !== undefined
          ? `repos/${owner}/${repo}/pulls/${prNumber}/comments?since=${encodeURIComponent(sinceIso)}&per_page=100`
          : `repos/${owner}/${repo}/pulls/comments?sort=created&direction=desc&since=${encodeURIComponent(sinceIso)}&per_page=50`
      const rows = await ghApiJson<GhComment[]>(path)
      return Array.isArray(rows) ? rows : []
    },

    async listPRReviews(repoSlug, prNumber) {
      const { owner, repo } = requireGitHubRepoParts(repoSlug)
      const rows = await ghApiJson<GhReview[]>(
        `repos/${owner}/${repo}/pulls/${prNumber}/reviews?per_page=50`
      )
      return Array.isArray(rows) ? rows : []
    },

    async listIssueEvents(repoSlug, prNumber) {
      const { owner, repo } = requireGitHubRepoParts(repoSlug)
      const path =
        prNumber !== undefined
          ? `repos/${owner}/${repo}/issues/${prNumber}/events?per_page=50`
          : `repos/${owner}/${repo}/issues/events?per_page=50`
      const rows = await ghApiJson<GhIssueEvent[]>(path)
      return Array.isArray(rows) ? rows : []
    },

    async listDeployments(repoSlug) {
      const { owner, repo } = requireGitHubRepoParts(repoSlug)
      const rows = await ghApiJson<GhDeployment[]>(`repos/${owner}/${repo}/deployments?per_page=10`)
      return Array.isArray(rows) ? rows : []
    },

    async listDeploymentStatuses(repoSlug, deploymentId) {
      const { owner, repo } = requireGitHubRepoParts(repoSlug)
      const rows = await ghApiJson<GhDeploymentStatus[]>(
        `repos/${owner}/${repo}/deployments/${deploymentId}/statuses?per_page=10`
      )
      return Array.isArray(rows) ? rows : []
    },

    async listSecurityAlerts(repoSlug, kind: GhSecurityAlertKind) {
      const { owner, repo } = requireGitHubRepoParts(repoSlug)
      const endpoint =
        kind === 'dependabot'
          ? 'dependabot/alerts'
          : kind === 'code_scanning'
            ? 'code-scanning/alerts'
            : 'secret-scanning/alerts'
      try {
        const rows = await ghApiJson<GhSecurityAlert[]>(
          `repos/${owner}/${repo}/${endpoint}?state=open&sort=created&direction=desc&per_page=30`
        )
        return { status: 'ok', alerts: Array.isArray(rows) ? rows : [] }
      } catch (error) {
        const apiError = toGitHubApiError(error)
        if (apiError.status === 403 || apiError.status === 404) {
          return { status: 'disabled' }
        }
        throw apiError
      }
    },

    async listNotifications(sinceIso, lastModified) {
      const guard = rateLimitGuard('core')
      if (guard.blocked) {
        throw new GitHubTriggerApiError('GitHub API rate limit guard active', 429, true)
      }
      const query = new URLSearchParams({ participating: 'true', per_page: '50' })
      if (sinceIso) {
        query.set('since', sinceIso)
      }
      const args = ['api', '--include']
      if (lastModified) {
        args.push('-H', `If-Modified-Since: ${lastModified}`)
      }
      args.push(`notifications?${query.toString()}`)
      try {
        const { stdout } = await ghExecFileAsync(args, {
          host: 'github.com',
          timeout: GH_API_TIMEOUT_MS,
          encoding: 'utf-8'
        })
        const parsed = parseIncludedHttpResponse(stdout)
        if (parsed.status === 304) {
          return { notModified: true, lastModified, notifications: [] }
        }
        noteRateLimitSpend('core', 1)
        const rows = JSON.parse(parsed.body) as GhNotification[]
        return {
          notModified: false,
          lastModified: parsed.headers['last-modified'] ?? lastModified,
          notifications: Array.isArray(rows) ? rows : []
        }
      } catch (error) {
        const apiError = toGitHubApiError(error)
        if (apiError.status === 304) {
          return { notModified: true, lastModified, notifications: [] }
        }
        throw apiError
      }
    },

    async readApiResource(apiUrl: string): Promise<GhNotificationDetail | null> {
      let parsed: URL
      try {
        parsed = new URL(apiUrl)
      } catch {
        return null
      }
      // Strict origin guard so notification URLs can never cause SSRF against arbitrary hosts.
      if (parsed.origin !== 'https://api.github.com') {
        return null
      }
      const relative = `${parsed.pathname.replace(/^\/+/, '')}${parsed.search}`
      try {
        return await ghApiJson<GhNotificationDetail>(relative)
      } catch (error) {
        const apiError = toGitHubApiError(error)
        if (apiError.status === 404) {
          return null
        }
        throw apiError
      }
    }
  }
}
