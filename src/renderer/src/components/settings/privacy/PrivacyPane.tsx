import { PrivacyDiagnosticsSection } from './PrivacyDiagnosticsSection'
import { PRIVACY_SETTING_ANCHORS } from './privacy-search'
import { SettingsGroup } from '../section-layout/SettingsGroup'

export function PrivacyPane(): React.JSX.Element {
  return (
    <SettingsGroup id={PRIVACY_SETTING_ANCHORS.overview}>
      <PrivacyDiagnosticsSection />
    </SettingsGroup>
  )
}
