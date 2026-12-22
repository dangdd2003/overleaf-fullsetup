import NewProjectGitModalWrapper from '@modules/git-sync/frontend/js/components/new-project-git-modal-wrapper'
import { githubProviderUi } from '../github-provider-ui'

type Props = { onHide: () => void }

export default function NewProjectGithubModalWrapper({ onHide }: Props) {
  return (
    <NewProjectGitModalWrapper provider={githubProviderUi} onHide={onHide} />
  )
}
