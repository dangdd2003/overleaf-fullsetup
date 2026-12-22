import GitSettingsWidget from '@modules/git-sync/frontend/js/components/git-settings-widget'
import { giteaProviderUi } from '../gitea-provider-ui'

export default function GiteaSettingsWidget() {
  return <GitSettingsWidget provider={giteaProviderUi} />
}
