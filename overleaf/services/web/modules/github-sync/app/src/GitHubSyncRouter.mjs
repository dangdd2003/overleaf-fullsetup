import {
  createGitSyncRouter,
  sendSyncError,
  SYNC_RATE_LIMIT,
  CREATE_REPO_RATE_LIMIT,
} from '../../../git-sync/app/src/GitSyncRouter.mjs'
import GitHubProvider from './GitHubProvider.mjs'
import GitHubSyncManager from './GitHubSyncManager.mjs'

export { sendSyncError, SYNC_RATE_LIMIT, CREATE_REPO_RATE_LIMIT }

const GitHubSyncRouter = createGitSyncRouter(GitHubProvider, GitHubSyncManager)

export default GitHubSyncRouter
export { GitHubSyncRouter }
