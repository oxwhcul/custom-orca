import type { AppUpdateSource } from './app-update-source'

// External update lookups are disabled in this build.
export const ANDROID_RELEASE_TAG_PREFIX = 'android-v'
export const RETIRED_ANDROID_RELEASE_TAG_PREFIX = 'mobile-android-v'

export function createGithubReleaseUpdateSource(
  _fetchImpl: typeof fetch,
  _tagPrefix: string
): AppUpdateSource {
  return {
    async check() {
      return { kind: 'current' }
    }
  }
}
