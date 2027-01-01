import Settings from '@overleaf/settings'
import { createGitSyncManager } from '../../../git-sync/app/src/GitSyncManager.mjs'
import { gitRemoteConfig } from '../../../file-sync/app/src/GuardedHttpClient.mjs'
import GitLabApiManager, { GITLAB_COM } from './GitLabApiManager.mjs'
import GitLabCredentialsManager from './GitLabCredentialsManager.mjs'
import { GitlabSyncProjectStates } from './models/GitlabSyncModels.mjs'
import { validateRepoRef } from './GitLabRepoRef.mjs'

const api = GitLabApiManager.promises
const credentials = GitLabCredentialsManager.promises

function normalize(project) {
  const parts = project.path_with_namespace?.split('/') || []
  const name = parts.pop() || project.path
  const owner = parts.join('/') || project.namespace?.full_path
  validateRepoRef({ owner, name, branch: project.default_branch })
  return {
    name,
    owner: { login: owner },
    default_branch: project.default_branch,
    ...(project.empty_repo === true ? { size: 0 } : {}),
  }
}

const provider = {
  id: 'gitlab', label: 'GitLab', source: 'gitlab', codePrefix: 'gitlab',
  codes: {
    emptyRepository: 'gitlab_empty_repository_error',
    noDefaultBranch: 'gitlab_no_master_branch_error',
    ownerOnlyLink: 'only_project_owner_can_link_gitlab',
  },
  States: GitlabSyncProjectStates,
  routeBase: '/project/:projectId/gitlab', routePrefixes: ['/auth/gitlab'],
  rateLimitPrefix: 'gitlab-sync',
  // On a user's own server no git command may fetch missing files later, at an unchecked address
  partialClone: session => session.serverUrl === GITLAB_COM,
  credentials,
  cloudUrl: GITLAB_COM,
  oauthConfigured: () => Boolean(Settings.gitlabSync.clientId && Settings.gitlabSync.clientSecret),
  settings: () => ({ reposDir: Settings.gitlabSync.reposDir }),
  serverUrl: creds => creds.serverUrl || GITLAB_COM,
  gitConfig: async session => (session.serverUrl === GITLAB_COM ? [] : gitRemoteConfig(session.serverUrl)),
  gitUsername: () => 'oauth2',
  commitIdentity: creds => ({ name: creds.gitlabUsername, email: creds.email }),
  usernameOf: creds => creds?.gitlabUsername || null,
  repoUrl: (session, repo) => {
    validateRepoRef(repo)
    return `${session.serverUrl}/${repo.owner}/${repo.name}.git`
  },
  validateRepoRef,
  api: {
    getUser: async session => {
      const user = await api.getUser(session)
      return { ...user, login: user.username }
    },
    getRepo: async (session, owner, name) => normalize(await api.getRepo(session, { owner, name })),
    listRepos: (session, query) => api.listRepos(session, query),
    listBranches: (session, repo, page) => api.listBranches(session, repo, page),
    listOrgs: session => api.listOwners(session, session.creds.gitlabUsername),
    createRepo: async (session, { name, isPrivate, orgLogin }) => {
      let namespaceId
      if (orgLogin) {
        const owners = await api.listOwners(session, session.creds.gitlabUsername)
        const owner = owners.find(item => item.login === orgLogin)
        if (!owner) throw Object.assign(new Error('GitLab namespace unavailable'), { code: 'invalidParameters', status: 400 })
        namespaceId = owner.id
      }
      return normalize(await api.createRepo(session, { name, namespaceId, isPrivate }))
    },
    compareCommits: async (session, owner, name, base, head) => ({
      ahead_by: await api.countIncoming(session, { owner, name }, base, head),
    }),
    openMergeRequest: (session, { owner, name }, request) =>
      api.openMergeRequest(session, { owner, name }, request),
  },
}

export const manager = createGitSyncManager(provider)
export default { provider, manager }
