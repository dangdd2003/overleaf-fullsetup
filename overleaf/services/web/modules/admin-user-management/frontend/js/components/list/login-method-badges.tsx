import { useTranslation } from 'react-i18next'
import { AdminBadge, Badges } from '@/shared/components/admin-panel'
import type { AuthMethod } from './list-types'

export default function LoginMethodBadges({
  authMethods,
}: {
  authMethods?: AuthMethod[]
}) {
  const { t } = useTranslation()

  if (!authMethods || authMethods.length === 0) {
    return <span className="admin-panel-muted">—</span>
  }

  return (
    <Badges>
      {authMethods.map(method => {
        switch (method.type) {
          case 'local':
            return (
              <AdminBadge key="local">
                {t('admin_login_method_local', 'Local')}
              </AdminBadge>
            )
          case 'saml':
            return (
              <AdminBadge key="saml" variant="info">
                {t('saml', 'SAML')}
              </AdminBadge>
            )
          case 'ldap':
            return (
              <AdminBadge key="ldap" variant="info">
                {t('ldap', 'LDAP')}
              </AdminBadge>
            )
          case 'pending':
            return (
              <AdminBadge key="pending" variant="warning">
                {t('pending', 'Pending')}
              </AdminBadge>
            )
          default:
            return (
              <AdminBadge
                key={`oidc-${method.providerId}`}
                variant="info"
              >
                {method.name || t('admin_login_method_oidc', 'OIDC')}
              </AdminBadge>
            )
        }
      })}
    </Badges>
  )
}
