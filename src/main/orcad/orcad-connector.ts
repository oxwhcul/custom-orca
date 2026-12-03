import type { Store } from '../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { BackendServiceCleanup } from '../backend/service-composition'

/** The connector cloud is removed from this build, so nothing is installed or connected. */
export function installOrcadConnector(
  _runtime: OrcaRuntimeService,
  _store: Store,
  _registerCleanup: (cleanup: BackendServiceCleanup) => void
): { connect: () => void } {
  return { connect: () => {} }
}
