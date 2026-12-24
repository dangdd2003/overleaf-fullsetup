import GitSettingsWidget from '@modules/git-sync/frontend/js/components/git-settings-widget'
import { githubProviderUi } from '../github-provider-ui'

export function GithubSettingsWidget() {
  return <GitSettingsWidget provider={githubProviderUi} />
}
