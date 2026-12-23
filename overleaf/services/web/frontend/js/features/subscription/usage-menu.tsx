import { createRoot } from 'react-dom/client'
import i18n from '@/i18n'
import UsageMenuItem from './components/shared/usage-menu-item'

export async function mountUsageMenuItem(item: HTMLElement, account: Element) {
  await i18n
  const root = createRoot(item)
  const render = () => {
    const menuOpen = account.querySelector('.dropdown-menu.show') !== null
    root.render(<UsageMenuItem menuOpen={menuOpen} />)
  }
  account.addEventListener('shown.bs.dropdown', render)
  account.addEventListener('hidden.bs.dropdown', render)
  render()
}
