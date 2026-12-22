import Settings from '@overleaf/settings'
import { createGitSyncManager } from '../../../git-sync/app/src/GitSyncManager.mjs'
import GitLabApiManager from './GitLabApiManager.mjs'
import GitLabCredentialsManager from './GitLabCredentialsManager.mjs'
import { GitlabSyncProjectStates } from './models/GitlabSyncModels.mjs'
import { validateRepoRef } from './GitLabRepoRef.mjs'

const api = GitLabApiManager.promises
const credentials = GitLabCredentialsManager.promises

function normalize(project) {
  const parts = project.path_with_namespace?.split('/') || []
  const name = parts.pop() || project.path
  const owner = parts.join('/') || project.namespace?.full_path
  validateRepoRef({ owner, name })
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
  rateLimitPrefix: 'gitlab-sync', partialClone: true,
  credentials,
  settings: () => ({ reposDir: Settings.gitlabSync.reposDir }),
  serverUrl: () => 'https://gitlab.com',
  gitConfig: async () => [],
  gitUsername: () => 'oauth2',
  commitIdentity: creds => ({ name: creds.gitlabUsername, email: creds.email }),
  usernameOf: creds => creds?.gitlabUsername || null,
  repoUrl: (session, repo) => {
    validateRepoRef(repo)
    return `https://gitlab.com/${repo.owner}/${repo.name}.git`
  },
  validateRepoRef,
  api: {
    getUser: async session => {
      const user = await api.getUser(session.token)
      return { ...user, login: user.username }
    },
    getRepo: async (session, owner, name) => normalize(await api.getRepo(session.token, { owner, name })),
    listRepos: (session, query) => api.listRepos(session.token, query),
    listBranches: (session, repo, page) => api.listBranches(session.token, repo, page),
    listOrgs: session => api.listOwners(session.token, session.creds.gitlabUsername),
    createRepo: async (session, { name, isPrivate, orgLogin }) => {
      let namespaceId
      if (orgLogin) {
        const owners = await api.listOwners(session.token, session.creds.gitlabUsername)
        const owner = owners.find(item => item.login === orgLogin)
        if (!owner) throw Object.assign(new Error('GitLab namespace unavailable'), { code: 'invalidParameters', status: 400 })
        namespaceId = owner.id
      }
      return normalize(await api.createRepo(session.token, { name, namespaceId, isPrivate }))
    },
    compareCommits: async (session, owner, name, base, head) => ({
      ahead_by: await api.countIncoming(session.token, { owner, name }, base, head),
    }),
  },
}

export const manager = createGitSyncManager(provider)
export default { provider, manager }
