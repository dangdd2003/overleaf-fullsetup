import NewProjectGitMenu from '@modules/git-sync/frontend/js/components/new-project-git-menu'
import { giteaProviderUi } from '../gitea-provider-ui'

type Props = { onClick: (e: React.MouseEvent) => void }

export default function NewProjectGiteaMenu({ onClick }: Props) {
  return <NewProjectGitMenu provider={giteaProviderUi} onClick={onClick} />
}
