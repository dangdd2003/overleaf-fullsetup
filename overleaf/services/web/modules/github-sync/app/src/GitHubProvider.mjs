import Settings from '@overleaf/settings'
import { validateRepoRef } from '../../../git-sync/app/src/RepoRef.mjs'
import GitHubApiManager from './GitHubApiManager.mjs'
import GitHubCredentialsManager from './GitHubCredentialsManager.mjs'
import { GithubSyncProjectStates } from './models/GithubSyncModels.mjs'

// GitHub's part of the git sync: storage, API calls, remote URLs and the account
// hooks. Settings are read at call time so tests and runtime changes apply.
// Stored data, routes and the warning/error codes are the ones the GitHub
// frontend already handles, so none of them change here.
const GitHubProvider = {
  id: 'github',
  label: 'GitHub',
  source: 'github',
  codePrefix: 'github',
  codes: {
    emptyRepository: 'github_empty_repository_error',
    noDefaultBranch: 'github_no_master_branch_error',
    ownerOnlyLink: 'only_project_owner_can_link_github',
  },
  States: GithubSyncProjectStates,
  routeBase: '/project/:projectId/github',
  routePrefixes: ['/auth/github', '/auth/github-sync', '/user/github'],
  rateLimitPrefix: 'github-sync',
  // Clones use a blob-less filter; lazy blob fetches run under gitConfig (see SyncEngine)
  partialClone: true,
  // Looked up per call so the credentials module can be replaced at runtime
  credentials: {
    hasAccess: userId => GitHubCredentialsManager.promises.hasAccess(userId),
    requireAccess: userId => GitHubCredentialsManager.promises.requireAccess(userId),
    getCredentials: userId => GitHubCredentialsManager.promises.getCredentials(userId),
    getAccessToken: (userId, creds) =>
      GitHubCredentialsManager.promises.getAccessToken(userId, creds),
    touch: userId => GitHubCredentialsManager.promises.touch(userId),
    markReconnectRequired: userId =>
      GitHubCredentialsManager.promises.markReconnectRequired(userId),
    deleteCredentials: userId => GitHubCredentialsManager.promises.deleteCredentials(userId),
  },
  oauthConfigured: () =>
    Boolean(Settings.githubSync.clientId && Settings.githubSync.clientSecret),
  settings() {
    return {
      reposDir: Settings.githubSync.reposDir,
      maxCloneBytes: Settings.githubSync.maxCloneBytes,
    }
  },
  // Only github.com is supported
  serverUrl() {
    return Settings.githubSync.gitBase
  },
  // Extra git configuration for remote calls. Empty in production; tests use it
  // to allow local repositories (protocol.file.allow).
  async gitConfig() {
    return Settings.githubSync.gitConfig || []
  },
  gitUsername() {
    return 'x-access-token'
  },
  commitIdentity(creds) {
    return { name: creds.githubUsername, email: creds.email }
  },
  usernameOf(creds) {
    return creds?.githubUsername || null
  },
  repoUrl(session, repo) {
    return `${Settings.githubSync.gitBase}/${repo.owner}/${repo.name}.git`
  },
  validateRepoRef,
  api: {
    getRepo: (session, owner, name) =>
      GitHubApiManager.promises.getRepo(session.token, owner, name),
    getUser: session => GitHubApiManager.promises.getUser(session.token),
    createRepo: (session, opts) => GitHubApiManager.promises.createRepo(session.token, opts),
    compareCommits: (session, owner, name, base, head) =>
      GitHubApiManager.promises.compareCommits(session.token, owner, name, base, head),
    listRepos: (session, query) => GitHubApiManager.promises.listRepos(session.token, query),
    listBranches: (session, repo, page) =>
      GitHubApiManager.promises.listBranches(session.token, repo, page),
    listOrgs: session => GitHubApiManager.promises.listOrgs(session.token),
  },
  // After an account unlink: the user's GitHub feature flag and linked identifier
  async afterUnlink(userId) {
    // Loaded here: importing the model would connect to the database at import time
    const { User } = await import('../../../../app/src/models/User.mjs')
    await User.updateOne(
      { _id: userId },
      {
        $set: { 'features.github': false },
        $pull: { thirdPartyIdentifiers: { providerId: 'github' } },
      }
    )
  },
}

export default GitHubProvider
