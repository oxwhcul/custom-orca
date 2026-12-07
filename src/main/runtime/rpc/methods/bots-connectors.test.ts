import { afterEach, describe, expect, it, vi } from 'vitest'
import { formatBotConnectors } from '../../../../shared/bots/bot-connectors-view'
import type { RpcContext } from '../core'
import { BOT_CONNECTORS_METHOD } from './bots-connectors'

vi.mock('node:os', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  hostname: () => 'm4-air'
}))
const gh = vi.hoisted((): { error: Error | null; stdout: string } => ({
  error: Object.assign(new Error('Command failed: gh auth token'), {
    stderr: 'no oauth token found for github.com\n',
    code: 1
  }),
  stdout: ''
}))
vi.mock('../../../git/command-runner/hosted-cli/gh-exec-file', () => ({
  ghExecFileAsync: async () => {
    if (gh.error) {
      throw gh.error
    }
    return { stdout: gh.stdout, stderr: '' }
  }
}))
vi.mock('../../../github/triggers/github-ref-resolution', () => ({
  resolveRegisteredGitHubRepoSlugs: async () => ['acme/widgets']
}))
vi.mock('../../../bots/bot-session-tabs', () => ({
  botOfSession: () => ({ name: 'Ada', github: {}, slack: null, linear: null, google: false })
}))
vi.mock('../../../google/google-connect-slot', () => ({ resolveGoogleConnect: async () => null }))
vi.mock('./connector-act', () => ({
  CONNECTOR_ACT_METHOD: { handler: async () => ({ ok: false, message: 'Not connected.' }) }
}))

async function gitHubLine(servesWithoutWindow: boolean): Promise<string | undefined> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the method reads only these runtime members.
  const context = {
    caller: { kind: 'desktop' },
    runtime: {
      bots: { assertEnabled: () => {} },
      linearStatus: async () => ({ connected: true }),
      servesWithoutWindow: () => servesWithoutWindow
    }
  } as unknown as RpcContext
  const view = await BOT_CONNECTORS_METHOD.handler({ callerSessionId: 'chat-1' }, context)
  return formatBotConnectors(view).split('\n')[0]
}

afterEach(() => {
  vi.useRealTimers()
  gh.error = Object.assign(new Error('Command failed: gh auth token'), {
    stderr: 'no oauth token found for github.com\n',
    code: 1
  })
  gh.stdout = ''
})

describe('orca bot connectors', () => {
  it('names the computer gh is signed out on, unless it is the one with Orca open', async () => {
    expect(await gitHubLine(true)).toBe(
      'GitHub: `gh`, as your owner. gh is signed out on m4-air. Ask your owner to run `gh auth login` on m4-air.'
    )
    expect(await gitHubLine(false)).toBe(
      'GitHub: `gh`, as your owner. gh is signed out on this computer. Ask your owner to run `gh auth login` here.'
    )
  })

  it("doesn't call gh signed out when its read timed out", async () => {
    vi.useFakeTimers()
    vi.advanceTimersByTime(60_000)
    gh.error = Object.assign(new Error('Command failed: gh auth token'), {
      killed: true,
      signal: 'SIGTERM',
      stderr: ''
    })
    expect(await gitHubLine(false)).toBe(
      "GitHub: `gh`, as your owner. Orca couldn't read gh's sign-in on this computer; `gh auth status` shows it."
    )
  })

  it('marks GitHub as waking via local outbound poller and lists local repos when Orca Cloud is absent', async () => {
    vi.useFakeTimers()
    vi.advanceTimersByTime(120_000)
    gh.error = null
    gh.stdout = 'gho_local_token\n'
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the method reads only these runtime members.
    const context = {
      caller: { kind: 'desktop' },
      runtime: {
        bots: { assertEnabled: () => {} },
        linearStatus: async () => ({ connected: false }),
        servesWithoutWindow: () => false,
        getConnectorCloud: () => null,
        listRepos: () => [{ id: 'r1', path: '/tmp/repo', connectionId: null }]
      }
    } as unknown as RpcContext
    const view = await BOT_CONNECTORS_METHOD.handler({ callerSessionId: 'chat-1' }, context)
    const githubService = view.services.find((s) => s.source === 'github')
    expect(githubService?.signedIn).toBe(true)
    expect(githubService?.wakes).toBe(true)
    expect(githubService?.detail).toContain('Local outbound GitHub poller active')
    expect(view.workspaces).toEqual([
      {
        source: 'github',
        ref: 'local-gh',
        label: 'Local GitHub (gh CLI)',
        places: [{ ref: 'acme/widgets', label: 'acme/widgets' }]
      }
    ])
  })
})
