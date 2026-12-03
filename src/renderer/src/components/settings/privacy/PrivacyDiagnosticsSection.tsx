import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { FileText } from 'lucide-react'
import type {
  DiagnosticsBundlePayload,
  DiagnosticsStatusPayload
} from '../../../../../preload/api/diagnostics/telemetry-api'
import { Label } from '../../ui/label'
import {
  getDiagnosticBundleDescription,
  PrivacyDiagnosticBundleControls
} from './PrivacyDiagnosticBundleControls'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { diagnosticsErrorText } from './diagnostics-bundle-error-copy'
import { PRIVACY_SETTING_ANCHORS } from './privacy-search'

export function PrivacyDiagnosticsSection(): React.JSX.Element {
  const t = useTranslate()
  const [status, setStatus] = useState<DiagnosticsStatusPayload | null>(null)
  const [bundle, setBundle] = useState<DiagnosticsBundlePayload | null>(null)
  const [previewOpened, setPreviewOpened] = useState(false)
  const [collecting, setCollecting] = useState(false)
  const [openingPreview, setOpeningPreview] = useState(false)
  const [discarding, setDiscarding] = useState(false)
  const mountedRef = useRef(true)
  const activeBundleSubmissionIdRef = useRef<string | null>(null)

  const refreshStatus = useCallback(async (): Promise<void> => {
    try {
      const next = await window.api.diagnostics.getStatus()
      if (mountedRef.current) {
        setStatus(next)
      }
    } catch {
      /* Show N/A while IPC is unavailable. */
    }
  }, [])

  useEffect(() => {
    void refreshStatus()
  }, [refreshStatus])

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      if (activeBundleSubmissionIdRef.current) {
        void window.api.diagnostics.discardBundlePreview(activeBundleSubmissionIdRef.current)
      }
    }
  }, [])

  const handleCollectBundle = useCallback(async (): Promise<void> => {
    setCollecting(true)
    try {
      const nextBundle = await window.api.diagnostics.collectBundle()
      if (!mountedRef.current) {
        await window.api.diagnostics.discardBundlePreview(nextBundle.bundleSubmissionId)
        return
      }
      // Update retained preview IDs at mutation sites; unmount cleanup can precede passive ref mirrors.
      activeBundleSubmissionIdRef.current = nextBundle.bundleSubmissionId
      setBundle(nextBundle)
      setPreviewOpened(false)
      toast.success(
        translate(
          'auto.components.settings.PrivacyDiagnosticsSection.a2b3505c77',
          'Review file created'
        )
      )
    } catch (error) {
      if (mountedRef.current) {
        toast.error(
          diagnosticsErrorText(
            error,
            translate('settings.diagnostics.errors.createFailed', 'Could not create review file')
          )
        )
      }
    } finally {
      if (mountedRef.current) {
        setCollecting(false)
      }
    }
  }, [])

  const handleOpenPreview = useCallback(async (): Promise<void> => {
    if (!bundle) {
      return
    }
    setOpeningPreview(true)
    try {
      await window.api.diagnostics.openBundlePreview(bundle.bundleSubmissionId)
      if (!mountedRef.current) {
        return
      }
      setPreviewOpened(true)
      toast.success(
        translate(
          'auto.components.settings.PrivacyDiagnosticsSection.db3228e01a',
          'Review file opened'
        )
      )
    } catch (error) {
      if (mountedRef.current) {
        toast.error(
          diagnosticsErrorText(
            error,
            translate('settings.diagnostics.errors.openFailed', 'Could not open review file')
          )
        )
      }
    } finally {
      if (mountedRef.current) {
        setOpeningPreview(false)
      }
    }
  }, [bundle])

  const handleDiscardBundle = useCallback(async (): Promise<void> => {
    if (!bundle) {
      return
    }
    setDiscarding(true)
    try {
      await window.api.diagnostics.discardBundlePreview(bundle.bundleSubmissionId)
      if (!mountedRef.current) {
        return
      }
      activeBundleSubmissionIdRef.current = null
      setBundle(null)
      setPreviewOpened(false)
      toast.success(
        translate(
          'auto.components.settings.PrivacyDiagnosticsSection.860bca9ec9',
          'Review file discarded'
        )
      )
    } catch (error) {
      if (mountedRef.current) {
        toast.error(
          diagnosticsErrorText(
            error,
            translate('settings.diagnostics.errors.discardFailed', 'Could not discard review file')
          )
        )
      }
    } finally {
      if (mountedRef.current) {
        setDiscarding(false)
      }
    }
  }, [bundle])

  return (
    <>
      {status?.disabledReason ? (
        <DiagnosticsDisabledStateNote reason={status.disabledReason} />
      ) : null}
      <PrivacyDiagnosticsRow
        icon={<FileText className="size-4" />}
        title={t('settings.diagnostics.local.title', 'App diagnostics')}
        description={getDiagnosticBundleDescription(bundle, t)}
      >
        <PrivacyDiagnosticBundleControls
          status={status}
          bundle={bundle}
          previewOpened={previewOpened}
          collecting={collecting}
          openingPreview={openingPreview}
          discarding={discarding}
          onCollect={handleCollectBundle}
          onOpenPreview={handleOpenPreview}
          onDiscard={handleDiscardBundle}
        />
      </PrivacyDiagnosticsRow>
    </>
  )
}

function DiagnosticsDisabledStateNote({
  reason
}: {
  reason: NonNullable<DiagnosticsStatusPayload['disabledReason']>
}): React.JSX.Element {
  const t = useTranslate()
  const message =
    reason === 'do_not_track'
      ? t(
          'auto.components.settings.PrivacyDiagnosticsRows.5a7cbe069a',
          'DO_NOT_TRACK=1 is set — creating and sending diagnostic files is disabled.'
        )
      : reason === 'orca_telemetry_disabled'
        ? t(
            'auto.components.settings.PrivacyDiagnosticsRows.63d03261d1',
            'ORCA_TELEMETRY_DISABLED=1 is set — creating and sending diagnostic files is disabled.'
          )
        : reason === 'orca_diagnostics_disabled'
          ? t(
              'auto.components.settings.PrivacyDiagnosticsRows.d37e92a06b',
              'ORCA_DIAGNOSTICS_DISABLED=1 is set — app diagnostics are off.'
            )
          : reason === 'ci'
            ? t(
                'auto.components.settings.PrivacyDiagnosticsRows.5ebb31e1fb',
                'Running in CI — diagnostics are off.'
              )
            : t(
                'auto.components.settings.PrivacyDiagnosticsRows.e27c8d45bf',
                'Diagnostics are disabled by an environment variable.'
              )

  return (
    <div className="rounded border border-dashed border-border/60 bg-card/30 px-3 py-2 text-xs text-muted-foreground">
      {message}
    </div>
  )
}

function PrivacyDiagnosticsRow({
  icon,
  title,
  description,
  children
}: {
  icon: React.ReactNode
  title: string
  description: string
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <div
      id={PRIVACY_SETTING_ANCHORS.diagnostics}
      data-settings-row=""
      className="flex items-center justify-between gap-4 py-2"
    >
      <div className="flex min-w-0 flex-1 items-start gap-2.5">
        <div className="mt-0.5 text-muted-foreground">{icon}</div>
        <div className="min-w-0 space-y-0.5">
          <Label className="text-sm">{title}</Label>
          <p className="text-xs text-muted-foreground">{description}</p>
        </div>
      </div>
      <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">{children}</div>
    </div>
  )
}
