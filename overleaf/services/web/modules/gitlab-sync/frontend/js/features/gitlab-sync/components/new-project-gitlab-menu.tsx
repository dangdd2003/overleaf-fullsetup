import NewProjectGitMenu from '@modules/git-sync/frontend/js/components/new-project-git-menu'
import { gitlabProviderUi } from '../gitlab-provider-ui'

type Props = { onClick: (e: React.MouseEvent) => void }

export default function NewProjectGitLabMenu({ onClick }: Props) {
  return <NewProjectGitMenu provider={gitlabProviderUi} onClick={onClick} />
}
