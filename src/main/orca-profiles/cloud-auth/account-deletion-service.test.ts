import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { OrcaCloudSession } from '../cloud-session/profile-cloud-session-store'
import type { OrcaProfileSummary } from '../../../shared/orca-profiles/orca-profiles'

const state = vi.hoisted(
  (): {
    session: OrcaCloudSession | null
    profile: OrcaProfileSummary | null
  } => ({
    session: null,
    profile: null
  })
)

vi.mock('../profile-index-store', () => ({
  ensureActiveOrcaProfile: () => ({
    profile: state.profile,
    index: { schemaVersion: 1, activeProfileId: state.profile?.id ?? 'p1', profiles: [] }
  })
}))

vi.mock('../cloud-session/profile-cloud-session-owner', () => ({
  readCloudSession: () =>
    state.session ? { status: 'found', session: state.session } : { status: 'missing' },
  takeCloudSessionTicket: () => 1,
  commitCloudSessionRotation: () => state.session,
  signOutRevokedCloudSession: () => {
    state.session = null
    return true
  }
}))

import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import {
  previewCurrentOrcaAccountDeletion,
  startCurrentOrcaAccountDeletion
} from './account-deletion-service'

const FIXED_NOW_MS = 1_700_000_000_000

describe('account-deletion-service', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(FIXED_NOW_MS)
    installFakeAppEnvironment({ isPackaged: () => true })
    state.profile = {
      id: 'local-default',
      name: 'Personal',
      avatar: { kind: 'initials', initials: 'J', color: 'neutral' },
      kind: 'cloud-linked',
      createdAt: 1,
      updatedAt: 1,
      lastOpenedAt: 1,
      cloud: {
        cloudProfileId: 'prof_1',
        userId: 'usr_1',
        email: 'jane@example.com',
        linkedAt: 1
      }
    }
    state.session = {
      accessToken: 'access-live',
      refreshToken: 'refresh-stored-in-main',
      expiresAt: FIXED_NOW_MS + 3_600_000,
      capabilities: { flags: { 'account.selfDelete': true }, refreshedAt: FIXED_NOW_MS },
      identity: { userId: 'usr_1', cloudProfileId: 'prof_1' }
    }
  })

  afterEach(() => {
    vi.useRealTimers()
    installFakeAppEnvironment()
  })

  it('never sends an account deletion request, even with a live cloud session', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => new Response(null, { status: 202 }))

    await expect(previewCurrentOrcaAccountDeletion('/tmp/orca', fetchMock)).resolves.toEqual({
      status: 'unconfigured'
    })
    await expect(
      startCurrentOrcaAccountDeletion('/tmp/orca', 'jane@example.com', 'usr_1', fetchMock)
    ).resolves.toEqual({ status: 'failed', error: 'unconfigured', errorCode: 'unconfigured' })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('refuses a blank email or user id before anything else', async () => {
    const fetchMock = vi.fn<typeof fetch>()

    await expect(
      startCurrentOrcaAccountDeletion('/tmp/orca', '   ', 'usr_1', fetchMock)
    ).resolves.toEqual({ status: 'failed', error: 'email_mismatch', errorCode: 'email_mismatch' })
    await expect(
      startCurrentOrcaAccountDeletion('/tmp/orca', 'jane@example.com', '   ', fetchMock)
    ).resolves.toEqual({
      status: 'failed',
      error: 'reconnect_required',
      errorCode: 'reconnect_required'
    })
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
