import { useTranslation } from 'react-i18next'

type UsersTab = 'users' | 'overview'

// Page-level tabs of /admin/users, in the ol-tabs style of the other admin pages
export default function UsersNavTabs({ active }: { active: UsersTab }) {
  const { t } = useTranslation()
  const items: { tab: UsersTab; href: string; label: string }[] = [
    {
      tab: 'users',
      href: '/admin/users',
      label: t('user_administration', 'User administration'),
    },
    {
      tab: 'overview',
      href: '/admin/users/overview',
      label: t('overview', 'Overview'),
    },
  ]
  return (
    <div className="ol-tabs mb-4">
      <div className="nav-tabs-container">
        <ul className="nav nav-tabs align-left">
          {items.map(item => (
            <li key={item.tab} className="nav-item">
              <a
                href={item.href}
                className={`nav-link ${active === item.tab ? 'active' : ''}`}
                aria-current={active === item.tab ? 'page' : undefined}
              >
                {item.label}
              </a>
            </li>
          ))}
        </ul>
      </div>
    </div>
  )
}
