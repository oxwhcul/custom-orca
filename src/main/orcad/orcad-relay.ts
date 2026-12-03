import type { RelayHost } from '../runtime/mobile-cloud-relay/relay-host-install'
import type { OrcaRuntimeRpcServer } from '../runtime/rpc/server/runtime-rpc'
import type { BackendServiceCleanup } from '../backend/service-composition'

export type OrcadRelay = Pick<RelayHost, 'accountChanged' | 'signOutStarted'> & {
  start: (rpc: OrcaRuntimeRpcServer) => void
}

/** The cloud relay is removed from this build; phones pair over LAN or Tailscale. */
export function createOrcadRelay(
  _registerCleanup: (cleanup: BackendServiceCleanup) => void
): OrcadRelay {
  return {
    accountChanged: () => {},
    signOutStarted: () => {},
    start: () => {}
  }
}
