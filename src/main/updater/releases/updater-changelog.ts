import type { ChangelogData } from '../../../shared/updater/update-status-types'

// The remote changelog is disabled in this build.
export async function fetchChangelog(
  _incomingVersion: string,
  _localVersion: string
): Promise<ChangelogData | null> {
  return null
}
