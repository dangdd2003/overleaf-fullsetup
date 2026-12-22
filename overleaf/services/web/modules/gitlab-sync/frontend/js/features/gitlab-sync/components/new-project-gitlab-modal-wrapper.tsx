import NewProjectGitModalWrapper from '@modules/git-sync/frontend/js/components/new-project-git-modal-wrapper'
import { gitlabProviderUi } from '../gitlab-provider-ui'

type Props = { onHide: () => void }

export default function NewProjectGitLabModalWrapper({ onHide }: Props) {
  return <NewProjectGitModalWrapper provider={gitlabProviderUi} onHide={onHide} />
}
