import { Linking } from 'react-native'

export const NEW_APP_PLAY_URL = 'https://github.com/oxwhcul/custom-orca/releases'
const RELEASES_PAGE_URL = 'https://github.com/oxwhcul/custom-orca/releases'

export async function openNewAppDownload(): Promise<void> {
  await Linking.openURL(RELEASES_PAGE_URL).catch(() => {})
}
