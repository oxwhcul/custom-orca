import type { AppUpdateSource } from './app-update-source'

// External update lookups are disabled in this build.
export const appStoreUpdateSource: AppUpdateSource = {
  async check() {
    return { kind: 'current' }
  }
}
