import GitSyncPanel from '@modules/git-sync/frontend/js/components/git-sync-panel'
import { gitlabProviderUi } from '../gitlab-provider-ui'

export default function GitLabSyncPanel() {
  return <GitSyncPanel provider={gitlabProviderUi} />
}
