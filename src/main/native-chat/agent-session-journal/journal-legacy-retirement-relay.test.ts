import { expect, it, vi } from 'vitest'
import { setAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { observeRemoteLegacyJournalRetirement } from '../../ipc/runtime-environments/subscriptions/remote-legacy-journal-retirement'
import type { Store } from '../../persistence/loading-store/store'
import {
  initTelemetry,
  persistBannerAcknowledgeWithoutEmitting,
  setOptIn,
  shutdownTelemetry
} from '../../telemetry/client'
import { LegacyJournalRetirementReporter } from './journal-legacy-retirement-outcome'
import {
  getLegacyJournalRetirementRelay,
  installLegacyJournalRetirementRelay
} from './journal-legacy-retirement-relay'

const capture = vi.hoisted(() => {
  vi.stubGlobal('ORCA_BUILD_IDENTITY', 'stable')
  vi.stubGlobal('ORCA_POSTHOG_WRITE_KEY', 'test-only')
  return vi.fn<(event: { event: string; properties: Record<string, unknown> }) => void>()
})

vi.mock('posthog-node', () => ({
  PostHog: class {
    optedOut = false
    capture = capture
    on = () => () => {}
    optIn = () => {
      this.optedOut = false
    }
    optOut = () => {
      this.optedOut = true
    }
    shutdown = async () => {}
  }
}))

function initTestTelemetry(optedIn: boolean) {
  for (const variable of ['CI', 'GITHUB_ACTIONS', 'ORCA_TELEMETRY_DISABLED', 'DO_NOT_TRACK']) {
    vi.stubEnv(variable, '')
  }
  setAppEnvironment({
    getVersion: () => '1.2.3',
    getPath: () => '',
    getAppPath: () => '',
    isPackaged: () => false,
    onWillQuit: () => {},
    exit: () => {},
    getAppMetrics: () => []
  })
  const settings = {
    telemetry: {
      installId: 'f7e1e00c-de2a-40b7-9c0f-0116fbf142ee',
      existedBeforeTelemetryRelease: true,
      optedIn
    }
  }
  const store = {
    getSettings: () => settings,
    updateSettings: (changes: Partial<typeof settings>) => Object.assign(settings, changes)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this flow only reads and updates the desktop telemetry settings.
  initTelemetry(store as unknown as Store, (start) => start())
  return settings
}

it('never claims or captures an outcome in this no-telemetry build, even after opting in', async () => {
  initTestTelemetry(true)
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const stop = installLegacyJournalRetirementRelay()
  const relay = getLegacyJournalRetirementRelay()!
  const writer = { maintain: vi.fn(async () => true) }
  const reporter = new LegacyJournalRetirementReporter(writer, '1.2.3', () => false)
  const request = vi.fn(async (_runtimeId: string, params: { notAccepting?: true | number }) => {
    relay.backOff('desktop', params.notAccepting)
    return null
  })
  const observer = observeRemoteLegacyJournalRetirement(request, () => true)
  const disconnect = relay.subscribe('desktop', () => observer.available('host'))
  try {
    await reporter.report({ outcome: 'absent' })
    await setOptIn('settings', true)
    await persistBannerAcknowledgeWithoutEmitting()
    await reporter.resendUnsent()
    await vi.advanceTimersByTimeAsync(60 * 60_000)

    expect(request.mock.calls.map(([, params]) => params)).toEqual([
      { consumer: expect.any(String), notAccepting: true }
    ])
    expect(capture).not.toHaveBeenCalled()
    expect(writer.maintain).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  } finally {
    observer.close()
    disconnect()
    stop()
    vi.useRealTimers()
    await shutdownTelemetry()
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  }
})

it('retains a lost reply for the claiming desktop and retries a failed write after acceptance', async () => {
  const stop = installLegacyJournalRetirementRelay()
  const relay = getLegacyJournalRetirementRelay()!
  let saved: string | undefined
  const writer = {
    maintain: vi
      .fn(async ({ value }: { value: string }) => {
        saved = value
        return true
      })
      .mockRejectedValueOnce(new Error('temporary storage failure'))
  }
  const reporter = new LegacyJournalRetirementReporter(writer, '1.2.3', () => false)
  try {
    await reporter.report({ outcome: 'proving' })
    const disconnect = relay.subscribe('desktop-one', () => {})
    relay.backOff('desktop-one')
    const replacementNotice = vi.fn()
    const closeReplacement = relay.subscribe('desktop-one', replacementNotice)
    disconnect()
    expect(replacementNotice).toHaveBeenCalledTimes(1)
    const lostReply = relay.claim('desktop-one', 'desktop-one')!
    closeReplacement()
    expect(lostReply.event.outcome).toBe('proving')
    expect(writer.maintain).not.toHaveBeenCalled()
    await reporter.report({ outcome: 'absent' })
    expect(relay.claim('desktop-two', 'desktop-two')).toBeNull()
    expect(relay.claim('desktop-one', 'desktop-one')).toEqual(lostReply)

    await reporter.report({ outcome: 'proving' })
    relay.settle('desktop-two', { receipt: lostReply.receipt, accepted: true })
    expect(writer.maintain).not.toHaveBeenCalled()
    relay.settle('desktop-one', { receipt: lostReply.receipt, accepted: false })
    const reoffered = relay.claim('desktop-two', 'desktop-two')!
    expect(reoffered.event.outcome).toBe('proving')
    expect(reoffered.receipt).not.toBe(lostReply.receipt)
    await reporter.report({ outcome: 'absent' })
    await relay.settle('desktop-two', { receipt: reoffered.receipt, accepted: true })
    expect(writer.maintain).toHaveBeenCalledTimes(1)
    expect(saved).toBeUndefined()
    expect(relay.claim('desktop-one', 'desktop-one')).toBeNull()

    await reporter.report({ outcome: 'proving' })
    await vi.waitFor(() => expect(saved).toContain('proving'))
    expect(relay.claim('desktop-two', 'desktop-two')).toBeNull()
    expect(writer.maintain).toHaveBeenCalledTimes(2)
  } finally {
    stop()
  }
})

it('publishes one availability notice when a timed admission refusal expires', async () => {
  const clock = vi.spyOn(performance, 'now').mockReturnValue(100)
  const stop = installLegacyJournalRetirementRelay()
  const relay = getLegacyJournalRetirementRelay()!
  const notify = vi.fn()
  const disconnect = relay.subscribe('desktop', notify)
  try {
    const writer = { maintain: async () => true }
    const reporter = new LegacyJournalRetirementReporter(writer, '1.2.3', () => false)
    await reporter.report({ outcome: 'absent' })
    relay.backOff('desktop', 2_000)
    await reporter.report({ outcome: 'proving' })
    clock.mockReturnValue(2_099)
    await reporter.resendUnsent()
    expect(notify).toHaveBeenCalledTimes(1)
    clock.mockReturnValue(2_100)
    await reporter.resendUnsent()
    await reporter.resendUnsent()
    expect(notify).toHaveBeenCalledTimes(2)
    expect(relay.claim('desktop', 'desktop')?.event.outcome).toBe('proving')
  } finally {
    disconnect()
    stop()
    clock.mockRestore()
  }
})
