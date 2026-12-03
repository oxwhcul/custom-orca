import { afterEach, expect, it, vi } from 'vitest'
import type { OrcaCloudCapabilities } from '../../../shared/orca-profiles/orca-cloud-capabilities'
import type { OrcaCloudSession } from '../cloud-session/profile-cloud-session-store'
import type { OrcaCloudAuthConfig } from './profile-cloud-auth-config'
import {
  refreshOrcaCloudCapabilities,
  refreshOrcaCloudSession,
  uploadDesktopReportAfterCapabilityRefresh
} from './profile-cloud-client'

vi.mock('../../../shared/app-lifecycle/app-environment', () => ({
  hasAppEnvironment: () => true,
  getAppEnvironment: () => ({ getVersion: () => '4.2.0' })
}))
vi.mock('../../plugins/catalog/required-plugin-failures', () => ({
  getRequiredPluginFailureHeader: () => 'acme.theme'
}))

afterEach(() => vi.unstubAllGlobals())

// The build cannot configure Orca Cloud, so the client is driven with a hand-built config.
const config: OrcaCloudAuthConfig = {
  apiBaseUrl: 'https://auth.example.test',
  authorizeEndpoint: 'https://auth.example.test/authorize',
  sessionEndpoint: 'https://auth.example.test/session',
  refreshEndpoint: 'https://auth.example.test/refresh',
  capabilitiesEndpoint: 'https://auth.example.test/capabilities',
  profileEndpoint: 'https://auth.example.test/profile',
  orgEndpoint: 'https://auth.example.test/org',
  logoutEndpoint: 'https://auth.example.test/logout',
  relayTokenEndpoint: 'https://auth.example.test/relay-token',
  connectorTokenEndpoint: 'https://auth.example.test/connector-token',
  relayDirectorUrl: 'https://relay.example.test',
  clientId: 'orca-desktop',
  scope: 'openid'
}

it('never sends device data, even when a team opts in to reporting', async () => {
  const optedIn: OrcaCloudCapabilities = {
    flags: { team_settings: true, 'desktop.deviceReporting': true },
    refreshedAt: 1,
    teamPolicy: { orgIds: ['org_team'], reportingOrgIds: ['org_team'] }
  }
  const session: OrcaCloudSession = {
    accessToken: 'fixture-access',
    refreshToken: 'fixture-refresh',
    expiresAt: 10_000,
    capabilities: optedIn
  }
  const cloud = { cloudProfileId: 'desktop', userId: 'member', email: 'member@example.test' }
  const sent: Headers[] = []
  let capabilities: OrcaCloudCapabilities = optedIn
  vi.stubGlobal('fetch', async (_url: string, request: RequestInit) => {
    sent.push(new Headers(request.headers))
    return Response.json({ ...session, cloud, capabilities })
  })

  await refreshOrcaCloudSession(config, session)
  for (const teamPolicy of [
    undefined,
    { orgIds: ['org_team'] },
    { orgIds: ['org_team'], reportingOrgIds: [] }
  ]) {
    capabilities = teamPolicy ? { ...optedIn, teamPolicy } : { flags: {}, refreshedAt: 2 }
    const fresh = await refreshOrcaCloudCapabilities(config, session)
    await uploadDesktopReportAfterCapabilityRefresh(config, session, fresh.capabilities)
  }
  capabilities = { ...optedIn, flags: { team_settings: true } }
  const legacy = await refreshOrcaCloudCapabilities(config, session)
  await uploadDesktopReportAfterCapabilityRefresh(config, session, legacy.capabilities)

  capabilities = optedIn
  const fresh = await refreshOrcaCloudCapabilities(config, session)
  await uploadDesktopReportAfterCapabilityRefresh(config, session, fresh.capabilities)
  // One request per refresh; no report upload follows any of them.
  expect(sent).toHaveLength(6)
  for (const headers of sent) {
    expect(headers.has('x-orca-client')).toBe(false)
    expect(headers.has('x-orca-app-version')).toBe(false)
    expect(headers.has('x-orca-required-plugin-failures')).toBe(false)
  }
})
