// Local GitHub place/subject/user resolution via `gh` when Orca Cloud is disconnected.
import { GITHUB_LOGIN_PATTERN } from '../../../shared/connector-bot-github-contract'
import { legacyPlaceOf, legacySubjectOf } from '../../../shared/connector-place-names'
import type { TriggerPeopleSearch } from '../../automations/bot-trigger-people'
import {
  ConnectorRefNotFoundError,
  type ConnectorRefResolver
} from '../../connector-cloud/connector-ref-resolution'
import { ghExecFileAsync } from '../../git/command-runner/hosted-cli/gh-exec-file'
import { extractExecError } from '../../git/command-runner/process-capture/exec-error'
import { readGhSignIn } from '../../bots/bot-local-sign-ins'
import { isDefaultGitHubHost } from '../../../shared/github/repositories/repository-identity-key'
import { getRepoRoutingConnectionId } from '../../../shared/execution-host/execution-host'
import type { Repo } from '../../../shared/repository/repo-types'
import { getIssueGitHubApiRepository } from '../repositories/github-api-repository'
import { parseGitHubRepoRef, parseGitHubRepoSlug, parseGitHubSubject } from './github-trigger-match'

const LOOKUP_TIMEOUT_MS = 10_000

const GITHUB_PLACE_LINK =
  /^https?:\/\/(?:www\.)?github\.com\/([\w.-]+\/[\w.-]+?)(?:\.git)?(?:[/?#]|$)/i
const GITHUB_SUBJECT_LINK =
  /^https?:\/\/(?:www\.)?github\.com\/([\w.-]+\/[\w.-]+)\/(?:pull|issues)\/([1-9]\d*)(?:\/[^?#]*)?(?:[?#].*)?$/i

function isHttp404(error: unknown): boolean {
  const { stderr } = extractExecError(error)
  const msg = error instanceof Error ? error.message : String(error ?? '')
  return /\bHTTP\s+404\b/i.test(`${msg}\n${stderr}`)
}

async function lookupRepoIdentity(path: string): Promise<{ ref: string; label: string } | null> {
  const { stdout } = await ghExecFileAsync(
    ['api', path, '--jq', '{id: .id, ownerId: .owner.id, fullName: .full_name}'],
    { host: 'github.com', timeout: LOOKUP_TIMEOUT_MS, encoding: 'utf-8' }
  )
  const parsed = JSON.parse(stdout) as { id?: number; ownerId?: number; fullName?: string }
  if (!parsed.id || !parsed.ownerId || !parsed.fullName) {
    return null
  }
  return {
    ref: `github:${parsed.ownerId}:${parsed.id}`,
    label: parsed.fullName.toLowerCase()
  }
}

/**
 * Resolves GitHub repos (`owner/repo`, link, or `github:<ownerId>:<repoId>`) and PR/issue subjects
 * (`owner/repo#n` or link) locally via `gh`. Non-GitHub sources are rejected because Orca Cloud is off.
 */
export const localGitHubRefResolver: ConnectorRefResolver = async (_botId, source, role, input) => {
  if (source !== 'github') {
    throw new Error(`Orca Cloud is disconnected, so ${source} places cannot be resolved.`)
  }
  const trimmed = input.trim()
  if (role === 'place') {
    const ref = parseGitHubRepoRef(trimmed)
    const slugFromLink = GITHUB_PLACE_LINK.exec(trimmed)?.[1]
    const slug = parseGitHubRepoSlug(slugFromLink ?? trimmed)
    const apiPath = ref ? `repositories/${ref.repoId}` : slug ? `repos/${slug}` : null
    if (!apiPath) {
      throw new ConnectorRefNotFoundError(
        `"${input}" is not a valid GitHub repository (pass owner/repo or a GitHub repo link).`
      )
    }
    try {
      const resolved = await lookupRepoIdentity(apiPath)
      if (resolved) {
        return resolved
      }
      throw new ConnectorRefNotFoundError(`GitHub repository "${input}" was not found.`)
    } catch (error) {
      if (error instanceof ConnectorRefNotFoundError) {
        throw error
      }
      if (isHttp404(error)) {
        throw new ConnectorRefNotFoundError(
          `${slug ?? trimmed} was not found or is not accessible to your signed-in gh account.`
        )
      }
      // Transient/offline failures let `withPlaceRefs` fall back to `legacyPlaceOf` for non-workflow rules.
      const legacy = legacyPlaceOf('github', trimmed)
      if (legacy) {
        return { ref: legacy, label: legacy }
      }
      throw error
    }
  }
  if (role === 'subject') {
    const linkMatch = GITHUB_SUBJECT_LINK.exec(trimmed)
    const normalized = linkMatch
      ? `${linkMatch[1]!.toLowerCase()}#${linkMatch[2]!}`
      : legacySubjectOf('github', trimmed)
    const subject = normalized ? parseGitHubSubject(normalized) : null
    if (!subject) {
      throw new ConnectorRefNotFoundError(
        `"${input}" is not a valid GitHub issue or pull request (pass owner/repo#123 or its GitHub link).`
      )
    }
    return { ref: subject.subject, label: subject.subject }
  }
  throw new Error(`Unsupported GitHub ref role: ${role}`)
}

/** Looks up exact GitHub usernames via `gh api users/<login>` for `from=` / `except=`. */
export const localGitHubPeopleSearch: TriggerPeopleSearch = async (source, query) => {
  if (source !== 'github') {
    return null
  }
  const clean = query.replace(/^@/, '').trim()
  if (!GITHUB_LOGIN_PATTERN.test(clean)) {
    return []
  }
  try {
    const { stdout } = await ghExecFileAsync(
      ['api', `users/${encodeURIComponent(clean)}`, '--jq', '{id: (.id | tostring), name: .login}'],
      { host: 'github.com', timeout: LOOKUP_TIMEOUT_MS, encoding: 'utf-8' }
    )
    const user = JSON.parse(stdout) as { id?: string; name?: string }
    return user.id && user.name ? [{ id: user.id, name: user.name }] : []
  } catch (error) {
    if (isHttp404(error)) {
      return []
    }
    return null
  }
}

/** Resolves unique `owner/repo` slugs on `github.com` from Orca's registered repos. */
export async function resolveRegisteredGitHubRepoSlugs(
  repos: readonly Pick<Repo, 'path' | 'connectionId' | 'executionHostId'>[]
): Promise<string[]> {
  const resolved = await Promise.all(
    repos.map(async (repo) => {
      try {
        const info = await getIssueGitHubApiRepository(repo.path, getRepoRoutingConnectionId(repo))
        if (!info || !isDefaultGitHubHost(info.host)) {
          return null
        }
        return parseGitHubRepoSlug(`${info.owner}/${info.repo}`)
      } catch {
        return null
      }
    })
  )
  return [...new Set(resolved.filter((slug): slug is string => slug !== null))]
}

/** Reads local `gh` sign-in state into the bot hearing shape used when Orca Cloud is off. */
export async function readLocalGitHubHearingState(): Promise<{
  githubLocalPoller: boolean
  localGh?: 'signed-in' | 'signed-out' | 'missing'
}> {
  const gh = await readGhSignIn()
  return { githubLocalPoller: gh === 'signed-in', ...(gh ? { localGh: gh } : {}) }
}
