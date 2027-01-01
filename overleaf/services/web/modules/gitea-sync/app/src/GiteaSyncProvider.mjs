import Settings from '@overleaf/settings'
import { createGitSyncManager } from '../../../git-sync/app/src/GitSyncManager.mjs'
import GuardedHttpClient, { gitRemoteConfig } from '../../../file-sync/app/src/GuardedHttpClient.mjs'
import { createGiteaApiManager } from './GiteaApiManager.mjs'
import GiteaCredentialsManager from './GiteaCredentialsManager.mjs'
import { GITEA_COM } from './GiteaServerUrl.mjs'
import { GiteaSyncProjectStates } from './models/GiteaSyncModels.mjs'
import { validateRepoRef } from './GiteaRepoRef.mjs'

const api = createGiteaApiManager(GuardedHttpClient)
export const credentialsManager = GiteaCredentialsManager.createGiteaCredentialsManager({ getUser: api.getUser })

function normalize(repo) {
  validateRepoRef({ owner: repo.owner?.login, name: repo.name, branch: repo.default_branch })
  return {
    name: repo.name, owner: { login: repo.owner.login },
    default_branch: repo.default_branch,
    ...(repo.empty === true ? { size: 0 } : {}),
  }
}

const provider = {
  id: 'gitea', label: 'Gitea', source: 'gitea', codePrefix: 'gitea',
  codes: {
    emptyRepository: 'gitea_empty_repository_error',
    noDefaultBranch: 'gitea_no_master_branch_error',
    ownerOnlyLink: 'only_project_owner_can_link_gitea',
  },
  States: GiteaSyncProjectStates,
  routeBase: '/project/:projectId/gitea', routePrefixes: ['/auth/gitea'],
  rateLimitPrefix: 'gitea-sync', partialClone: false,
  credentials: credentialsManager.promises,
  cloudUrl: GITEA_COM,
  oauthConfigured: () => Boolean(Settings.giteaSync.clientId && Settings.giteaSync.clientSecret),
  settings: () => ({ reposDir: Settings.giteaSync.reposDir }),
  serverUrl: creds => creds.serverUrl || GITEA_COM,
  gitConfig: session => gitRemoteConfig(session.serverUrl),
  gitUsername: creds => creds.giteaUsername,
  commitIdentity: creds => ({ name: creds.giteaUsername, email: creds.email || `${creds.giteaUsername}@users.noreply` }),
  usernameOf: creds => creds?.giteaUsername || null,
  repoUrl: (session, repo) => {
    validateRepoRef(repo)
    return `${session.serverUrl}/${repo.owner}/${repo.name}.git`
  },
  validateRepoRef,
  api: {
    getUser: async session => {
      const user = await api.getUser(session.serverUrl, session.token)
      return { ...user, login: user.username }
    },
    getRepo: async (session, owner, name) => normalize(await api.getRepo(session.serverUrl, session.token, { owner, name })),
    listRepos: (session, query) => api.listRepos(session.serverUrl, session.token, query),
    listBranches: (session, repo, page) => api.listBranches(session.serverUrl, session.token, repo, page),
    listOrgs: session => api.listOwners(session.serverUrl, session.token, session.creds.giteaUsername),
    createRepo: async (session, { name, isPrivate, orgLogin }) => normalize(await api.createRepo(session.serverUrl, session.token, {
      name, isPrivate, owner: orgLogin || session.creds.giteaUsername, personalOwner: !orgLogin,
    })),
    compareCommits: async (session, owner, name, base, head) => ({
      ahead_by: await api.countIncoming(session.serverUrl, session.token, { owner, name }, base, head),
    }),
    openMergeRequest: (session, { owner, name }, request) =>
      api.openPullRequest(session.serverUrl, session.token, { owner, name }, request),
  },
}

export const manager = createGitSyncManager(provider)
export default { provider, manager }
