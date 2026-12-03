import type { OrcaCloudCapabilities } from '../../../shared/orca-profiles/orca-cloud-capabilities'
import type { OrcaCloudSessionIdentity } from '../cloud-session/profile-cloud-session-store'

// Desktop client reporting is disabled in this build: no host or version headers are collected.
export function collectAuthorizedDesktopReport(
  _capabilities: OrcaCloudCapabilities,
  _identity: OrcaCloudSessionIdentity | undefined
): Record<string, string> | undefined {
  return undefined
}
