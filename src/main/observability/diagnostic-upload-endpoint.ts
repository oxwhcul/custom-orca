// Diagnostic upload is disabled in this build; bundles stay on this machine.
export function resolveDiagnosticTokenEndpoint(): string | null {
  return null
}

export function resolveDiagnosticOrcaChannel(): 'stable' | 'rc' | 'dev' {
  return 'dev'
}
