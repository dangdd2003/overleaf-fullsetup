import Settings from '@overleaf/settings'
import Features from '../../app/src/infrastructure/Features.mjs'
import AdminUserManagementRouter from './app/src/AdminUserManagementRouter.mjs'

const AdminUserManagementModule = {
  router: AdminUserManagementRouter,

  async start() {
    if (
      !Settings.enabledServices?.includes('web') ||
      !Features.hasFeature('admin-user-management')
    ) {
      return
    }
    const { startBackgroundRefresh } = await import(
      './app/src/stats/AdminStats.mjs'
    )
    startBackgroundRefresh()
  },
}

export default AdminUserManagementModule
