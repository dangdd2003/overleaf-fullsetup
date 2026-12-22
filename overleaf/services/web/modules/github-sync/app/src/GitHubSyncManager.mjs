import {
  createGitSyncManager,
  planRemoteApply,
  renewLock as renewLockWith,
  validateRepoRef,
  LOCK_TTL_MS,
  LOCK_RENEW_MS,
  MAX_CLONE_BYTES,
  STATUS_CACHE_MS,
} from '../../../git-sync/app/src/GitSyncManager.mjs'
import GitHubProvider from './GitHubProvider.mjs'
import { GithubSyncProjectStates } from './models/GithubSyncModels.mjs'

export {
  planRemoteApply,
  validateRepoRef,
  LOCK_TTL_MS,
  LOCK_RENEW_MS,
  MAX_CLONE_BYTES,
  STATUS_CACHE_MS,
}

export function renewLock(projectId, token) {
  return renewLockWith(GithubSyncProjectStates, projectId, token)
}

const GitHubSyncManager = createGitSyncManager(GitHubProvider)

export default GitHubSyncManager
