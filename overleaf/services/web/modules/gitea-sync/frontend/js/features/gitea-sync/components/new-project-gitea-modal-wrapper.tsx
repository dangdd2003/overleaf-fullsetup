import NewProjectGitModalWrapper from '@modules/git-sync/frontend/js/components/new-project-git-modal-wrapper'
import { giteaProviderUi } from '../gitea-provider-ui'

type Props = { onHide: () => void }

export default function NewProjectGiteaModalWrapper({ onHide }: Props) {
  return <NewProjectGitModalWrapper provider={giteaProviderUi} onHide={onHide} />
}
