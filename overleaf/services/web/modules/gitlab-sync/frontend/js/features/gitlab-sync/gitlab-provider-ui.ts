import getMeta from '@/utils/meta'
import type { GitProviderUi } from '@modules/git-sync/frontend/js/types/git-sync-types'
import GitlabLogo from './components/gitlab-logo'

export const gitlabProviderUi: GitProviderUi = {
  id: 'gitlab',
  label: 'GitLab',
  linkUrl: '/auth/gitlab/oauth',
  ownServer: true,
  cloudUrl: 'https://gitlab.com',
  tokenScopes: ['api'],
  mergeRequestName: 'merge',
  enabled: () => Boolean(getMeta('ol-gitlabSyncEnabled')),
  Logo: GitlabLogo,
}
