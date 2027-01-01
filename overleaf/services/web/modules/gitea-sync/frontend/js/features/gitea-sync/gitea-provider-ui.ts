import getMeta from '@/utils/meta'
import type { GitProviderUi } from '@modules/git-sync/frontend/js/types/git-sync-types'
import GiteaLogo from './components/gitea-logo'

// No OAuth: the user enters a server address and an access token.
export const giteaProviderUi: GitProviderUi = {
  id: 'gitea',
  label: 'Gitea',
  mergeRequestName: 'pull',
  cloudUrl: 'https://gitea.com',
  tokenScopes: ['write:user', 'write:organization', 'write:repository'],
  enabled: () => Boolean(getMeta('ol-giteaSyncEnabled')),
  Logo: GiteaLogo,
}
