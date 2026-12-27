import Path from 'node:path'
import Settings from '@overleaf/settings'
import { expressify } from '@overleaf/promise-utils'
import Modules from '../../../../app/src/infrastructure/Modules.mjs'
import AuthenticationController from '../../../../app/src/Features/Authentication/AuthenticationController.mjs'
import SessionManager from '../../../../app/src/Features/Authentication/SessionManager.mjs'
import ProjectGetter from '../../../../app/src/Features/Project/ProjectGetter.mjs'

const VIEW = Path.join(import.meta.dirname, '../views/manage')

// The page exists while at least one sync service is on
export function isEnabled() {
  return Boolean(
    Settings.enableGoogleDriveSync ||
      Settings.enableDropboxSync ||
      Settings.enableNextcloudSync ||
      Settings.enableGithubSync ||
      Settings.enableGitlabSync ||
      Settings.enableGiteaSync
  )
}

// Shows "Sync management" in the account menu
export function exposeSyncManagement(req, res, next) {
  const exposed = res.locals.ExposedSettings
  if (exposed && SessionManager.getLoggedInUserId(req.session)) {
    res.locals.ExposedSettings = { ...exposed, syncManagementEnabled: true }
  }
  next()
}

// Each sync module lists its links; only projects the user still owns are shown
export async function listProjects(req, res) {
  const userId = SessionManager.getLoggedInUserId(req.session)
  const [lists, { owned }] = await Promise.all([
    Modules.promises.hooks.fire('listSyncedProjects', userId),
    ProjectGetter.promises.findAllUsersProjects(userId, 'name'),
  ])
  const names = new Map(owned.map(project => [String(project._id), project.name]))
  const projects = lists
    .flat()
    .filter(row => names.has(row.projectId))
    .map(row => ({ ...row, name: names.get(row.projectId) }))
    .sort((a, b) => a.name.localeCompare(b.name) || a.provider.localeCompare(b.provider))
  res.json({ projects })
}

export function apply(webRouter) {
  const requireLogin = AuthenticationController.requireLogin()
  webRouter.get('/user/sync', requireLogin, (req, res) => res.render(VIEW))
  webRouter.get('/user/sync/api/projects', requireLogin, expressify(listProjects))
}
