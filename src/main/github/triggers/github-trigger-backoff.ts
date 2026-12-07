// Rate-limit/error exponential backoff tracker for local outbound GitHub polling.
import { extractExecError } from '../../git/command-runner/process-capture/exec-error'
import { GitHubTriggerApiError } from './github-trigger-api'

const RATE_LIMIT_BACKOFF_MS = 60_000
const ERROR_BACKOFF_MS = 5 * 60_000
const MAX_BACKOFF_MS = 30 * 60_000

type BackoffState = { failures: number; retryAt: number }

export function isGitHubRateLimitError(error: unknown): boolean {
  if (error instanceof GitHubTriggerApiError) {
    return error.rateLimited || error.status === 429
  }
  const { stderr } = extractExecError(error)
  const msg = error instanceof Error ? error.message : String(error ?? '')
  return /\b429\b|rate limit/i.test(`${msg}\n${stderr}`)
}

/** Tracks per-scope failure counts and exponential retry deadlines. */
export class GitHubTriggerBackoff {
  private readonly entries = new Map<string, BackoffState>()

  isBackedOff(scope: string, now: number): boolean {
    const entry = this.entries.get(scope)
    return Boolean(entry && now < entry.retryAt)
  }

  clear(scope: string): void {
    this.entries.delete(scope)
  }

  setDelay(scope: string, now: number, delayMs = ERROR_BACKOFF_MS): void {
    this.entries.set(scope, { failures: 1, retryAt: now + delayMs })
  }

  noteFailure(
    scope: string,
    error: unknown,
    now: number,
    logWarn?: (message: string, details?: Record<string, unknown>) => void
  ): void {
    const failures = (this.entries.get(scope)?.failures ?? 0) + 1
    const base = isGitHubRateLimitError(error) ? RATE_LIMIT_BACKOFF_MS : ERROR_BACKOFF_MS
    const delay = Math.min(base * 2 ** (failures - 1), MAX_BACKOFF_MS)
    this.entries.set(scope, { failures, retryAt: now + delay })
    logWarn?.('GitHub trigger poll failed; backing off scope', {
      scope,
      failures,
      retryInMs: delay,
      reason: error instanceof Error ? error.message : String(error)
    })
  }
}
