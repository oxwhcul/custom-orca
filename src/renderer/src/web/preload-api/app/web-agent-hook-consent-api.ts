import type { PreloadApi } from '../../../../../preload/api-types'

export function createWebAgentHookConsentApi(): Partial<PreloadApi> {
  return {
    // Hooks install on the host's own desktop; a paired browser never asks.
    agentHookConsent: {
      offer: () => Promise.resolve({ ask: false, agents: [], configPath: '' }),
      decide: () => Promise.resolve([]),
      statuses: () => Promise.resolve([])
    }
  }
}
