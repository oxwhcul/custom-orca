// Persisted cursor and deduplication state for the local outbound GitHub poller.
// Stored beside this runtime's own data (never shared across profiles or hosts), with no secrets.
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { getDataFile } from '../../persistence/loading-store/user-data-path'

export const MAX_DELIVERED_KEYS = 1000
export const MAX_PULL_STATES_PER_REPO = 200
export const MAX_CI_EMITTED_SHAS = 10

const PullStateSchema = lazyZodSchema(() =>
  z.object({
    headSha: z.string(),
    draft: z.boolean(),
    mergeable: z.boolean().nullable().optional(),
    updatedAt: z.number(),
    headFirstSeenAt: z.number()
  })
)

const RepoCursorSchema = lazyZodSchema(() =>
  z.object({
    lastPolledAt: z.number(),
    pullStates: z.record(z.string(), PullStateSchema).optional(),
    disabledSecurityFeeds: z
      .object({
        dependabot: z.number().optional(),
        code_scanning: z.number().optional(),
        secret_scanning: z.number().optional()
      })
      .optional()
  })
)

const SubjectCursorSchema = lazyZodSchema(() =>
  z.object({
    lastPolledAt: z.number(),
    headSha: z.string().optional(),
    headFirstSeenAt: z.number().optional(),
    draft: z.boolean().optional(),
    mergeable: z.boolean().nullable().optional(),
    ciEmitted: z.record(z.string(), z.array(z.string())).optional()
  })
)

const NotificationsCursorSchema = lazyZodSchema(() =>
  z.object({
    lastModified: z.string().optional(),
    lastPolledAt: z.number().optional()
  })
)

const StateSchema = lazyZodSchema(() =>
  z.object({
    listeners: z.record(z.string(), z.number()).default({}),
    repos: z.record(z.string(), RepoCursorSchema).default({}),
    subjects: z.record(z.string(), SubjectCursorSchema).default({}),
    notifications: NotificationsCursorSchema.optional(),
    deliveredKeys: z.array(z.string()).default([])
  })
)

export type GitHubPullCursorState = z.infer<typeof PullStateSchema>
export type GitHubRepoCursorState = z.infer<typeof RepoCursorSchema>
export type GitHubSubjectCursorState = z.infer<typeof SubjectCursorSchema>
export type GitHubTriggerState = z.infer<typeof StateSchema>

export const emptyGitHubTriggerState = (): GitHubTriggerState => ({
  listeners: {},
  repos: {},
  subjects: {},
  deliveredKeys: []
})

export const githubTriggerStatePath = () =>
  join(dirname(getDataFile()), 'orca-github-triggers.json')

export const listenerKey = (automationId: string, ruleId: string) => `${automationId}:${ruleId}`

export const deliveredKey = (automationId: string, eventKey: string) =>
  `${automationId}\0${eventKey}`

export function hasDeliveredKey(
  state: GitHubTriggerState,
  automationId: string,
  eventKey: string
): boolean {
  return state.deliveredKeys.includes(deliveredKey(automationId, eventKey))
}

export function rememberDeliveredKey(
  state: GitHubTriggerState,
  automationId: string,
  eventKey: string
): void {
  const key = deliveredKey(automationId, eventKey)
  if (state.deliveredKeys.includes(key)) {
    return
  }
  state.deliveredKeys.push(key)
  if (state.deliveredKeys.length > MAX_DELIVERED_KEYS) {
    state.deliveredKeys.splice(0, state.deliveredKeys.length - MAX_DELIVERED_KEYS)
  }
}

export function pruneRepoPullStates(
  pullStates: Record<string, GitHubPullCursorState>
): Record<string, GitHubPullCursorState> {
  const entries = Object.entries(pullStates)
  if (entries.length <= MAX_PULL_STATES_PER_REPO) {
    return pullStates
  }
  entries.sort(([, a], [, b]) => b.updatedAt - a.updatedAt)
  return Object.fromEntries(entries.slice(0, MAX_PULL_STATES_PER_REPO))
}

export function recordSubjectCiEmitted(
  subject: GitHubSubjectCursorState,
  headSha: string,
  eventKind: string
): void {
  const emitted = (subject.ciEmitted ??= {})
  const list = (emitted[headSha] ??= [])
  if (!list.includes(eventKind)) {
    list.push(eventKind)
  }
  const shas = Object.keys(emitted)
  if (shas.length > MAX_CI_EMITTED_SHAS) {
    for (const stale of shas.slice(0, shas.length - MAX_CI_EMITTED_SHAS)) {
      delete emitted[stale]
    }
  }
}

export async function readGitHubTriggerState(
  path = githubTriggerStatePath()
): Promise<GitHubTriggerState> {
  try {
    const raw = await readFile(path, 'utf-8')
    const parsed = StateSchema.safeParse(JSON.parse(raw))
    if (parsed.success) {
      return parsed.data
    }
  } catch {
    // Missing or unreadable state starts cleanly from current time.
  }
  return emptyGitHubTriggerState()
}

export function syncGitHubListeners(
  state: GitHubTriggerState,
  activeListeners: readonly { automationId: string; ruleId: string; createdAt: number }[],
  now: number
): void {
  const active = new Set<string>()
  for (const item of activeListeners) {
    const key = listenerKey(item.automationId, item.ruleId)
    active.add(key)
    state.listeners[key] ??= item.createdAt || now
  }
  for (const key of Object.keys(state.listeners)) {
    if (!active.has(key)) {
      delete state.listeners[key]
    }
  }
}

export function pruneInactiveGitHubCursors(
  state: GitHubTriggerState,
  subjectKeys: ReadonlySet<string>,
  repoKeys: ReadonlySet<string>,
  keepNotifications: boolean
): void {
  for (const subject of Object.keys(state.subjects)) {
    if (!subjectKeys.has(subject)) {
      delete state.subjects[subject]
    }
  }
  for (const repo of Object.keys(state.repos)) {
    if (!repoKeys.has(repo)) {
      delete state.repos[repo]
    }
  }
  if (!keepNotifications) {
    delete state.notifications
  }
}

export async function writeGitHubTriggerState(
  state: GitHubTriggerState,
  path = githubTriggerStatePath()
): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  const tmpPath = `${path}.${process.pid}.${randomUUID()}.tmp`
  try {
    await writeFile(tmpPath, `${JSON.stringify(state)}\n`, { encoding: 'utf-8', mode: 0o600 })
    await rename(tmpPath, path)
  } catch (error) {
    await rm(tmpPath, { force: true }).catch(() => undefined)
    throw error
  }
}
