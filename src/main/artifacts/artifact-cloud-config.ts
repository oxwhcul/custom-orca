import { getAppEnvironment } from '../../shared/app-lifecycle/app-environment'

function isPackaged(): boolean {
  try {
    return getAppEnvironment().isPackaged()
  } catch {
    return false
  }
}

// Hosted sharing is removed from this build; every artifact, skill and bot share request stops here.
export function resolveArtifactCloudApiUrl(
  _override?: string,
  _env: NodeJS.ProcessEnv = process.env,
  _packaged = isPackaged()
): string {
  throw new Error('Cloud sharing is not available in this build.')
}

export function allowsArtifactCloudAuthOverride(
  env: NodeJS.ProcessEnv = process.env,
  packaged = isPackaged()
): boolean {
  return env.NODE_ENV !== 'production' && !packaged
}
