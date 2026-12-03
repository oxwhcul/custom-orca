import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserWindow } from 'electron'
import type { NativeSettingsProjection } from '../../core-desktop/native-settings-projection'

const loadUpdaterService = vi.fn(() => new Promise<never>(() => {}))
const electronApp = Object.assign(new EventEmitter(), { getVersion: () => '1.0.0' })

vi.mock('electron', () => ({ app: electronApp }))
vi.mock('../updater-service-slot', () => ({ loadUpdaterService }))

describe('scheduleMainWindowAutoUpdaterSetup', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.useFakeTimers()
    loadUpdaterService.mockClear()
    electronApp.removeAllListeners()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('never loads the updater after the window is shown', async () => {
    const { scheduleMainWindowAutoUpdaterSetup } = await import('./main-window-updater')
    const window = Object.assign(new EventEmitter(), { isDestroyed: () => false })
    scheduleMainWindowAutoUpdaterSetup(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: scheduling reads only once() and isDestroyed()
      window as unknown as BrowserWindow,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: disabled setup never reads settings
      {} as NativeSettingsProjection
    )
    window.emit('ready-to-show')

    await vi.advanceTimersByTimeAsync(20_000)
    expect(loadUpdaterService).not.toHaveBeenCalled()
  })
})
