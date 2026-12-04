import { useCallback, useEffect, useRef, useState } from 'react'
import type { HostInstance } from 'react-native'
import { Platform } from 'react-native'
import { getNetworkStateAsync } from 'expo-network'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { loadHostCatalog, loadHosts } from '../host-catalog/host-store'
import { formatEndpoint, testHostReachability, unreachableHostDetail } from './host-reachability'
import type { CheckResult, DiagnosticStatus } from './troubleshoot-view'

export function useTroubleshootDiagnostics() {
  const t = useMobileTranslation()
  const [diagnosticStatus, setDiagnosticStatus] = useState<DiagnosticStatus>('idle')
  const [checks, setChecks] = useState<CheckResult[]>([])
  const [hostEndpoints, setHostEndpoints] = useState<string[]>([])
  const abortRef = useRef(false)
  const diagnosticRunRef = useRef(0)

  useEffect(() => {
    let disposed = false
    const initialRunId = diagnosticRunRef.current
    void loadHostCatalog().then(
      (hosts) => {
        if (!disposed && diagnosticRunRef.current === initialRunId) {
          setHostEndpoints(hosts.map((host) => host.endpoint))
        }
      },
      () => {
        // Keep default advice when the saved host catalog cannot be read.
      }
    )
    return () => {
      disposed = true
    }
  }, [])

  const rootRef = useCallback((node: HostInstance | null): void => {
    if (node !== null) {
      return
    }
    // Cancel diagnostics when the route detaches; a run can outlive the screen.
    abortRef.current = true
    diagnosticRunRef.current += 1
  }, [])

  const runDiagnostics = useCallback(async () => {
    const runId = diagnosticRunRef.current + 1
    diagnosticRunRef.current = runId
    abortRef.current = false
    setDiagnosticStatus('running')
    setChecks([])

    const results: CheckResult[] = []
    const isCurrentRun = () => !abortRef.current && diagnosticRunRef.current === runId

    try {
      const [hosts, catalog] = await Promise.all([loadHosts(), loadHostCatalog()])
      if (!isCurrentRun()) {
        return
      }
      setHostEndpoints(catalog.map((host) => host.endpoint))
      results.push(
        hosts.length > 0
          ? {
              label: t('diagnostics.useTroubleshootDiagnostics.pairedHosts', 'Paired hosts'),
              status: 'pass',
              detail: t('diagnostics.useTroubleshootDiagnostics.pairedCount', '{{count}} paired', {
                count: hosts.length
              })
            }
          : {
              label: t('diagnostics.useTroubleshootDiagnostics.pairedHosts', 'Paired hosts'),
              status: 'fail',
              detail: t(
                'diagnostics.useTroubleshootDiagnostics.noPairedHosts',
                'None — scan a QR to pair'
              )
            }
      )
    } catch {
      results.push({
        label: t('diagnostics.useTroubleshootDiagnostics.pairedHosts', 'Paired hosts'),
        status: 'warn',
        detail: t(
          'diagnostics.useTroubleshootDiagnostics.hostDataFailed',
          'Could not read host data'
        )
      })
    }

    if (!isCurrentRun()) {
      return
    }
    setChecks([...results])

    // Why: read the OS network state so diagnostics never probe an external service.
    try {
      const network = await getNetworkStateAsync()
      if (!isCurrentRun()) {
        return
      }
      const online = network.isConnected === true && network.isInternetReachable !== false
      results.push({
        label: t('diagnostics.useTroubleshootDiagnostics.internet', 'Internet'),
        status: online ? 'pass' : 'fail',
        detail: online
          ? t('diagnostics.useTroubleshootDiagnostics.connected', 'Connected')
          : t('diagnostics.useTroubleshootDiagnostics.noConnection', 'No connection')
      })
    } catch {
      // An unreadable network state says nothing about connectivity, so no row.
    }

    if (!isCurrentRun()) {
      return
    }
    setChecks([...results])

    try {
      const hosts = await loadHosts()
      for (const host of hosts) {
        if (!isCurrentRun()) {
          return
        }
        const reachable = await testHostReachability(host.endpoint)
        if (!isCurrentRun()) {
          return
        }
        results.push({
          label: host.name,
          status: reachable ? 'pass' : 'fail',
          detail: reachable
            ? t('diagnostics.useTroubleshootDiagnostics.reachable', 'Reachable at {{endpoint}}', {
                endpoint: formatEndpoint(host.endpoint)
              })
            : unreachableHostDetail(host.endpoint)
        })
        setChecks([...results])
      }
    } catch {
      results.push({
        label: t('diagnostics.useTroubleshootDiagnostics.hosts', 'Hosts'),
        status: 'warn',
        detail: t('diagnostics.useTroubleshootDiagnostics.hostTestFailed', 'Could not test')
      })
    }

    if (!isCurrentRun()) {
      return
    }

    results.push({
      label: t('diagnostics.useTroubleshootDiagnostics.platform', 'Platform'),
      status: 'pass',
      detail: `${Platform.OS} ${Platform.Version ?? ''}`
    })

    setChecks([...results])
    setDiagnosticStatus('done')
  }, [t])

  return { rootRef, diagnosticStatus, checks, hostEndpoints, runDiagnostics }
}
