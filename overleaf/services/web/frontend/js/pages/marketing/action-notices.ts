import '@/marketing'
import { scheduleDismiss } from '@/shared/utils/action-notice'

for (const notice of document.querySelectorAll('[data-ol-action-notice]')) {
  scheduleDismiss(() => notice.remove())
}
