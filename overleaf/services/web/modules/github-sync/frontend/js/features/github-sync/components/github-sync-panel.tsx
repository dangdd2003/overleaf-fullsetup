import GitSyncPanel from '@modules/git-sync/frontend/js/components/git-sync-panel'
import { githubProviderUi } from '../github-provider-ui'

export default function GithubSyncPanel() {
  return <GitSyncPanel provider={githubProviderUi} />
}
