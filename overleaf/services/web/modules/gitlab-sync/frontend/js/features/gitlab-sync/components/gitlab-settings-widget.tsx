import GitSettingsWidget from '@modules/git-sync/frontend/js/components/git-settings-widget'
import { gitlabProviderUi } from '../gitlab-provider-ui'

export default function GitLabSettingsWidget() {
  return <GitSettingsWidget provider={gitlabProviderUi} />
}
