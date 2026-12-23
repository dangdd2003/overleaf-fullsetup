import './utils/webpack-public-path'
import './infrastructure/error-reporter'
import './infrastructure/hotjar'
import './features/form-helpers/hydrate-form'
import './features/form-helpers/form-phosphor-icons'
import './features/form-helpers/password-visibility'
import './features/link-helpers/slow-link'
import './features/event-tracking'
import './features/fallback-image'
import './features/multi-submit'
import './features/cookie-banner'
import './features/autoplay-video'
import './features/mathjax'
import './features/contact-form'

const usageItem = document.querySelector<HTMLElement>('[data-usage-menu-item]')
const account = usageItem?.closest('.dropdown')
if (usageItem && account) {
  account.addEventListener(
    'shown.bs.dropdown',
    async () => {
      const { mountUsageMenuItem } = await import(
        './features/subscription/usage-menu'
      )
      await mountUsageMenuItem(usageItem, account)
    },
    { once: true }
  )
}

const socketMonitor =
  document.getElementById('admin-socket-monitor') ||
  document.getElementById('admin-ai-monitor')
if (socketMonitor) {
  import('./features/admin-socket-monitor').then(({ mountAdminSocketMonitor }) =>
    mountAdminSocketMonitor(socketMonitor)
  )
}

const projectAuditLog = document.getElementById('admin-project-audit-log')
if (projectAuditLog) {
  import(
    '../../modules/admin-project-management/frontend/js/mount-audit-log'
  ).then(({ mountProjectAuditLog }) => mountProjectAuditLog(projectAuditLog))
}

const localDates = document.querySelectorAll<HTMLTimeElement>(
  'time[data-ol-local-date]'
)
if (localDates.length) {
  import('../../modules/admin-project-management/frontend/js/local-dates').then(
    ({ formatLocalDates }) => formatLocalDates(localDates)
  )
}
