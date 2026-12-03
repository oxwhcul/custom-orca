import type { BrowserWindow } from 'electron'
import type { NativeSettingsProjection } from '../../core-desktop/native-settings-projection'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { PreQuitCleanupFailureMode, UpdateInstallMode } from './updater-state'

// Auto-update is disabled in this build; these entry points deliberately do nothing.
type UpdaterSetupHooks = {
  onBeforeUpdateQuit?: () => void | Promise<void>
  onBeforeUpdateQuitFailure?: PreQuitCleanupFailureMode
  updateInstallMode?: UpdateInstallMode
  isServeMode?: boolean
  hasWorkingAgents?: () => boolean
}

export function ensureAutoUpdaterConfigured(): Promise<void> {
  return Promise.resolve()
}

export function setupHeadlessServeAutoUpdater(
  _nativeSettings: NativeSettingsProjection,
  _runtime: Pick<OrcaRuntimeService, 'getAgentStatusSnapshotFn'>,
  _options: UpdaterSetupHooks
): void {}

export function scheduleMainWindowAutoUpdaterSetup(
  _mainWindow: BrowserWindow,
  _nativeSettings: NativeSettingsProjection,
  _options?: UpdaterSetupHooks
): void {}
