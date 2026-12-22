import NewProjectGitMenu from '@modules/git-sync/frontend/js/components/new-project-git-menu'
import { githubProviderUi } from '../github-provider-ui'

type Props = { onClick: (e: React.MouseEvent) => void }

export default function NewProjectGithubMenu({ onClick }: Props) {
  return <NewProjectGitMenu provider={githubProviderUi} onClick={onClick} />
}
