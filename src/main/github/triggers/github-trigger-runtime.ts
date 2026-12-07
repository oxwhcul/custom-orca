// Local GitHub rules ride the host's automation tick on desktop and `orcad` when Orca Cloud is absent.
import type { AutomationService } from '../../automations/automation-service'
import type { Store } from '../../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { GitHubTriggerChecker } from './github-trigger-checker'

function isGitHubRule(trigger: { source?: string }): boolean {
  return trigger.source === 'github'
}

function hasEnabledLocalGitHubRule(
  store: Pick<Store, 'listAutomations' | 'getBots' | 'getSettings'>,
  runtime: Pick<OrcaRuntimeService, 'getConnectorCloud'>
): boolean {
  if (runtime.getConnectorCloud() !== null || store.getSettings().botsEnabled === false) {
    return false
  }
  const activeBots = new Set(
    store
      .getBots()
      .filter((bot) => !bot.paused)
      .map((bot) => bot.id)
  )
  for (const automation of store.listAutomations()) {
    const botId = automation.bot?.botId
    if (!automation.enabled || !botId || !activeBots.has(botId)) {
      continue
    }
    if ((automation.on ?? []).some(isGitHubRule)) {
      return true
    }
  }
  return false
}

/** Binds local outbound GitHub trigger polling onto the runtime's automation tick loop. */
export function bindGitHubTriggersToAutomations(
  service: Pick<AutomationService, 'onTick' | 'stop'>,
  store: Pick<Store, 'listAutomations' | 'getBots' | 'getSettings'>,
  runtime: Pick<OrcaRuntimeService, 'runAutomationForEvent' | 'getConnectorCloud' | 'listRepos'>
): void {
  let checker: GitHubTriggerChecker | null = null
  let loading: Promise<GitHubTriggerChecker> | null = null
  let stopped = false
  let reconciledIdleState = false

  const loadChecker = (): Promise<GitHubTriggerChecker> => {
    if (checker) {
      return Promise.resolve(checker)
    }
    if (!loading) {
      const pending = Promise.all([
        import('./github-trigger-checker'),
        import('./github-trigger-api'),
        import('./github-trigger-state'),
        import('./github-ref-resolution'),
        import('../../bots/bot-local-sign-ins'),
        import('../api/rate-limit')
      ])
        .then(
          ([
            { GitHubTriggerChecker },
            { createGhTriggerApi },
            { readGitHubTriggerState, writeGitHubTriggerState },
            { resolveRegisteredGitHubRepoSlugs },
            { readGhSignIn },
            { rateLimitGuard }
          ]) => {
            const instance = new GitHubTriggerChecker({
              automations: () => store.listAutomations(),
              bots: () => store.getBots(),
              botsEnabled: () => store.getSettings().botsEnabled !== false,
              registeredRepos: () => resolveRegisteredGitHubRepoSlugs(runtime.listRepos()),
              isCloudConnected: () => runtime.getConnectorCloud() !== null,
              isGhSignedIn: readGhSignIn,
              api: createGhTriggerApi(),
              runForEvent: (automationId, event) =>
                runtime.runAutomationForEvent(automationId, event),
              readState: () => readGitHubTriggerState(),
              writeState: (state) => writeGitHubTriggerState(state),
              rateLimitResetAt: () => {
                const guard = rateLimitGuard('core')
                return guard.blocked ? guard.resetAt : null
              },
              now: () => Date.now()
            })
            if (stopped) {
              instance.stop()
            }
            checker = instance
            return instance
          }
        )
        .catch((error: unknown) => {
          if (loading === pending) {
            loading = null
          }
          throw error
        })
      loading = pending
    }
    return loading
  }

  const prevTick = service.onTick
  service.onTick = () => {
    prevTick?.()
    if (stopped) {
      return
    }
    if (checker) {
      void checker.tick()
      return
    }
    if (!hasEnabledLocalGitHubRule(store, runtime)) {
      if (!reconciledIdleState && !loading) {
        reconciledIdleState = true
        void import('./github-trigger-state')
          .then(async ({ readGitHubTriggerState, writeGitHubTriggerState }) => {
            const state = await readGitHubTriggerState()
            if (
              Object.keys(state.listeners).length > 0 ||
              Object.keys(state.repos).length > 0 ||
              Object.keys(state.subjects).length > 0 ||
              state.notifications !== undefined
            ) {
              await writeGitHubTriggerState({
                listeners: {},
                repos: {},
                subjects: {},
                deliveredKeys: state.deliveredKeys
              })
            }
          })
          .catch(() => undefined)
      }
      return
    }
    void loadChecker()
      .then((instance) => {
        if (!stopped) {
          void instance.tick()
        }
      })
      .catch(() => undefined)
  }

  const stop = service.stop.bind(service)
  service.stop = () => {
    stopped = true
    checker?.stop()
    stop()
  }
}
