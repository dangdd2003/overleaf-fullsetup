import { useTranslation } from 'react-i18next'
import type { DefaultNavbarMetadata } from '@/shared/components/types/default-navbar-metadata'
import NavDropdownMenu from '@/shared/components/navbar/nav-dropdown-menu'
import NavDropdownLinkItem from '@/shared/components/navbar/nav-dropdown-link-item'
import { useSendProjectListMB } from '@/features/project-list/components/project-list-events'

export default function AdminMenu({
  canDisplayAdminMenu,
  canDisplayAdminUserManagement,
  canDisplayAdminTemplates,
  canDisplayAdminAi,
  canDisplayAdminRedirect,
  canDisplayProjectUrlLookup,
  canDisplaySplitTestMenu,
  canDisplaySurveyMenu,
  canDisplayScriptLogMenu,
  adminUrl,
}: Pick<
  DefaultNavbarMetadata,
  | 'canDisplayAdminMenu'
  | 'canDisplayAdminUserManagement'
  | 'canDisplayAdminTemplates'
  | 'canDisplayAdminAi'
  | 'canDisplayAdminRedirect'
  | 'canDisplayProjectUrlLookup'
  | 'canDisplaySplitTestMenu'
  | 'canDisplaySurveyMenu'
  | 'canDisplayScriptLogMenu'
  | 'adminUrl'
>) {
  const { t } = useTranslation()
  const sendProjectListMB = useSendProjectListMB()
  return (
    <NavDropdownMenu
      title={t('admin_menu_label', 'Admin')}
      className="subdued"
      onToggle={nextShow => {
        if (nextShow) {
          sendProjectListMB('menu-expand', {
            item: 'admin',
            location: 'top-menu',
          })
        }
      }}
    >
      {canDisplayAdminMenu ? (
        <>
          <NavDropdownLinkItem href="/admin">
            {t('manage_site', 'Manage Site')}
          </NavDropdownLinkItem>
          {canDisplayAdminTemplates ? (
            <NavDropdownLinkItem href="/admin/templates">
              {t('manage_templates', 'Manage Templates')}
            </NavDropdownLinkItem>
          ) : null}
          {canDisplayAdminUserManagement ? (
            <NavDropdownLinkItem href="/admin/users">
              {t('manage_users', 'Manage Users')}
            </NavDropdownLinkItem>
          ) : null}
          {canDisplayAdminAi ? (
            <NavDropdownLinkItem href="/admin/ai">
              {t('manage_ai', 'Manage AI')}
            </NavDropdownLinkItem>
          ) : null}
          <NavDropdownLinkItem href="/admin/register">
            {t('register_users', 'Register Users')}
          </NavDropdownLinkItem>
        </>
      ) : null}
      {canDisplayProjectUrlLookup ? (
        <NavDropdownLinkItem href="/admin/project">
          {t('project_object_lookup', 'Project/Object Lookup')}
        </NavDropdownLinkItem>
      ) : null}
      {canDisplayAdminRedirect && adminUrl ? (
        <NavDropdownLinkItem href={adminUrl}>
          {t('switch_to_admin', 'Switch to Admin')}
        </NavDropdownLinkItem>
      ) : null}
      {canDisplaySplitTestMenu ? (
        <NavDropdownLinkItem href="/admin/split-test">
          {t('manage_feature_flags', 'Manage Feature Flags')}
        </NavDropdownLinkItem>
      ) : null}
      {canDisplaySurveyMenu ? (
        <NavDropdownLinkItem href="/admin/survey">
          {t('manage_surveys', 'Manage Surveys')}
        </NavDropdownLinkItem>
      ) : null}
      {canDisplayScriptLogMenu ? (
        <NavDropdownLinkItem href="/admin/script-logs">
          {t('view_script_logs', 'View Script Logs')}
        </NavDropdownLinkItem>
      ) : null}
    </NavDropdownMenu>
  )
}
