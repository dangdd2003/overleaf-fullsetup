import GitSyncPanel from '@modules/git-sync/frontend/js/components/git-sync-panel'
import { giteaProviderUi } from '../gitea-provider-ui'

export default function GiteaSyncPanel() {
  return <GitSyncPanel provider={giteaProviderUi} />
}
