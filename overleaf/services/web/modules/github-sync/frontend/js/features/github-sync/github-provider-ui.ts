import getMeta from '@/utils/meta'
import GithubLogoBlack from '@/shared/svgs/github-logo-black'
import type { GitProviderUi } from '@modules/git-sync/frontend/js/types/git-sync-types'

export const githubProviderUi: GitProviderUi = {
  id: 'github',
  label: 'GitHub',
  linkUrl: '/auth/github/oauth',
  enabled: () => Boolean(getMeta('ol-githubSyncEnabled')),
  Logo: GithubLogoBlack,
}
