import type { Translate } from '../i18n/mobile-i18n'

function isOrcaInstallUrl(data: string): boolean {
  try {
    const url = new URL(data.trim())
    return (
      url.origin === 'https://github.com' &&
      url.pathname.replace(/\/$/, '') === '/oxwhcul/custom-orca/releases'
    )
  } catch {
    return false
  }
}

export function getPairingScanErrorMessage(data: string, t: Translate): string {
  return isOrcaInstallUrl(data)
    ? t(
        'app.pairScan.downloadCodeScanned',
        'That’s the download code. Scan the pairing code in Settings → Mobile on your computer.'
      )
    : t('app.pairScan.invalidQrCode', 'Not a valid Orca QR code')
}
