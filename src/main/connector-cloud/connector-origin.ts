import { cleanCloudServiceOrigin } from '../../shared/network/cloud-service-url'

// No hosted connector in this build.
export const DEFAULT_CONNECTOR_ORIGIN = 'https://connector.invalid'

export function resolveConnectorOrigin(env: NodeJS.ProcessEnv, packaged: boolean): string {
  return cleanCloudServiceOrigin(env.ORCA_CONNECTOR_URL, !packaged) ?? DEFAULT_CONNECTOR_ORIGIN
}
