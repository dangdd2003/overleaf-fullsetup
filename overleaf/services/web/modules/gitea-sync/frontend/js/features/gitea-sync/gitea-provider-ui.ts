import getMeta from '@/utils/meta'
import type { GitProviderUi } from '@modules/git-sync/frontend/js/types/git-sync-types'
import GiteaLogo from './components/gitea-logo'

export const giteaProviderUi: GitProviderUi = {
  id: 'gitea',
  label: 'Gitea',
  linkUrl: '/auth/gitea/oauth',
  ownServer: true,
  mergeRequestName: 'pull',
  cloudUrl: 'https://gitea.com',
  tokenScopes: ['write:user', 'write:organization', 'write:repository'],
  enabled: () => Boolean(getMeta('ol-giteaSyncEnabled')),
  Logo: GiteaLogo,
}
