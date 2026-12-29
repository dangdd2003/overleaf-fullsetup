import { useTranslation } from 'react-i18next'
import {
  countColumn,
  countTable,
  dayTable,
  numberColumn,
  StatCards,
  StatGrid,
  StatsSection,
  StatTables,
  userTable,
} from './stats-blocks'
import type { Section } from './use-admin-stats'

type T = ReturnType<typeof useTranslation>['t']

function languageLabel(row: { key: string; name?: string }, t: T) {
  if (row.key === 'off') return t('off', 'Off')
  return row.name ?? t('other', 'Other')
}

function signInMethodLabel(method: string, t: T) {
  switch (method) {
    case 'local':
      return t('admin_login_method_local', 'Local')
    case 'saml':
      return t('saml', 'SAML')
    case 'ldap':
      return t('ldap', 'LDAP')
    case 'oidc':
      return t('admin_login_method_oidc', 'OIDC')
    default:
      return t('pending', 'Pending')
  }
}

function themeLabel(theme: string, t: T) {
  switch (theme) {
    case 'dark':
      return t('admin_stats_theme_dark', 'Dark')
    case 'light':
      return t('admin_stats_theme_light', 'Light')
    case 'system':
      return t('admin_stats_theme_system', 'Same as the device')
    case 'default':
      return t('admin_stats_default', 'Default')
    default:
      return t('other', 'Other')
  }
}

function keybindingLabel(mode: string, t: T) {
  switch (mode) {
    case 'vim':
      return 'Vim'
    case 'emacs':
      return 'Emacs'
    case 'none':
      return t('admin_none', 'None')
    case 'default':
      return t('admin_stats_default', 'Default')
    default:
      return t('other', 'Other')
  }
}

function pdfViewerLabel(viewer: string, t: T) {
  switch (viewer) {
    case 'pdfjs':
      return t('built_in', 'Built-In')
    case 'native':
      return t('native', 'Native')
    default:
      return t('other', 'Other')
  }
}

export function UserSection({ section }: { section: Section }) {
  const { t } = useTranslation()
  const { parts } = section
  return (
    <StatsSection section={section}>
      <StatGrid>
        <StatCards
          part={parts.accounts}
          stats={[
            [
              t('admin_stats_active_day', 'Active in the last 24 hours'),
              v => v.activeDay,
            ],
            [
              t('admin_stats_active_week', 'Active in the last 7 days'),
              v => v.activeWeek,
            ],
            [
              t('admin_stats_active_month', 'Active in the last 30 days'),
              v => v.activeMonth,
            ],
          ]}
        />
        <StatCards
          part={parts.sessions}
          stats={[
            [t('admin_stats_signed_in', 'Signed in now'), v => v.signedIn],
          ]}
        />
        <StatCards
          part={parts.accounts}
          stats={[
            [
              t('admin_stats_admins', 'Site admins'),
              v => v.admins,
              undefined,
              '/admin/users?role=admin',
            ],
            [
              t('admin_stats_no_project', 'Never opened a project'),
              v => v.neverOpenedProject,
            ],
            [
              t('admin_stats_waiting_for_code', 'Sign-up not finished'),
              v => v.waitingForCode,
            ],
            [
              t('admin_stats_unconfirmed_email', 'Main email not confirmed'),
              v => v.unconfirmedEmail,
            ],
            [
              t('admin_stats_secondary_emails', 'With more than one email'),
              v => v.secondaryEmails,
            ],
            [
              t('admin_stats_overrides', 'With features set by an admin'),
              v => v.adminOverrides,
            ],
            [t('admin_stats_beta', 'In the beta program'), v => v.betaProgram],
            [
              t(
                'admin_stats_failed_sign_in_day',
                'Entered a wrong password in the last 24 hours'
              ),
              v => v.failedSignInDay,
            ],
          ]}
        />
        <StatCards
          part={parts.deletedAccounts}
          stats={[
            [
              t('admin_stats_restorable', 'Deleted, can be restored'),
              v => v.restorable,
              undefined,
              '/admin/users?status=deleted',
            ],
          ]}
        />
        <StatCards
          part={parts.passwordLinks}
          stats={[
            [
              t(
                'admin_stats_password_links',
                'Password links created in the last 30 days'
              ),
              v => v.created,
            ],
            [
              t(
                'admin_stats_password_links_used',
                'Password links used in the last 30 days'
              ),
              v => v.used,
            ],
          ]}
        />
      </StatGrid>
      <StatTables
        tables={[
          dayTable(t, {
            title: t('admin_stats_users_per_day', 'Users per day'),
            part: parts.perDay,
            columns: [
              numberColumn(t('new', 'New'), 'created'),
              numberColumn(t('admin_overview_deleted', 'Deleted'), 'deleted'),
              numberColumn(t('admin_stats_sign_ins', 'Sign-ins'), 'signIns'),
              numberColumn(
                t('admin_stats_people_signing_in', 'Users who signed in'),
                'people'
              ),
              numberColumn(
                t('admin_stats_wrong_passwords', 'Wrong passwords'),
                'failedSignIns'
              ),
              numberColumn(
                t('admin_stats_password_resets', 'Password resets'),
                'passwordResets'
              ),
            ],
          }),
          countTable(t, {
            title: t('admin_stats_sign_in_method', 'Sign-in method'),
            part: parts.accounts,
            list: 'signInMethods',
            label: row => {
              const label = signInMethodLabel(row.key, t)
              const query = new URLSearchParams({ auth: row.auth })
              return row.auth ? (
                <a href={`/admin/users?${query}`}>{label}</a>
              ) : (
                label
              )
            },
          }),
          userTable({
            title: t(
              'admin_stats_most_sign_ins',
              'Most sign-ins in the last 30 days'
            ),
            part: parts.mostSignIns,
            columns: [countColumn(t)],
          }),
          countTable(t, {
            title: t('admin_stats_spell_check', 'Spell check language'),
            part: parts.preferences,
            list: 'languages',
            labelSort: 'name',
            label: row => languageLabel(row, t),
          }),
          countTable(t, {
            title: t('overall_theme', 'Overall theme'),
            part: parts.preferences,
            list: 'themes',
            label: row => themeLabel(row.key, t),
          }),
          countTable(t, {
            title: t('keybindings', 'Keybindings'),
            part: parts.preferences,
            list: 'keybindings',
            label: row => keybindingLabel(row.key, t),
          }),
          countTable(t, {
            title: t('pdf_viewer', 'PDF Viewer'),
            part: parts.preferences,
            list: 'pdfViewers',
            label: row => pdfViewerLabel(row.key, t),
          }),
        ]}
      />
    </StatsSection>
  )
}

function deletedReasonLabel(reason: string, t: T) {
  switch (reason) {
    case 'user':
      return t('admin_stats_deleted_by_user', 'Deleted by a user')
    case 'account-deletion':
      return t('admin_stats_deleted_with_account', 'Deleted with the account')
    case 'script':
      return t('admin_stats_deleted_by_script', 'Deleted by a script')
    case 'zip-import-failure':
      return t('admin_stats_failed_zip', 'Failed ZIP upload')
    case 'clone-failure':
      return t('admin_stats_failed_copy', 'Failed copy')
    case 'github-import-failure':
      return t('admin_stats_failed_git_import', 'Failed Git import')
    default:
      return t('other', 'Other')
  }
}

function fileOriginLabel(origin: string, t: T) {
  switch (origin) {
    case 'uploaded':
      return t('admin_stats_file_uploaded', 'Uploaded')
    case 'url':
      return t('admin_stats_file_url', 'From a URL')
    case 'project_file':
      return t('admin_stats_file_project', 'From another project')
    case 'project_output_file':
      return t('admin_stats_file_output', 'From the output of another project')
    case 'zotero':
      return t('zotero', 'Zotero')
    case 'mendeley':
      return t('mendeley', 'Mendeley')
    default:
      return t('other', 'Other')
  }
}

const COMPILER_NAMES: Record<string, string> = {
  pdflatex: 'pdfLaTeX',
  latex: 'LaTeX',
  xelatex: 'XeLaTeX',
  lualatex: 'LuaLaTeX',
  phitex: 'PhiTeX',
  typst: 'Typst',
}

const EXPORT_NAMES: Record<string, string> = {
  zip: 'ZIP',
  docx: 'DOCX',
  markdown: 'Markdown',
  html: 'HTML',
  html5: 'HTML5',
  epub: 'EPUB',
}

export function ProjectSection({ section }: { section: Section }) {
  const { t } = useTranslation()
  const { parts } = section
  return (
    <StatsSection section={section}>
      <StatGrid>
        <StatCards
          part={parts.overview}
          stats={[
            [t('total', 'Total'), v => v.total],
            [
              t('admin_stats_edited_day', 'Edited in the last 24 hours'),
              v => v.editedDay,
            ],
            [
              t('admin_stats_edited_week', 'Edited in the last 7 days'),
              v => v.editedWeek,
            ],
            [
              t('admin_stats_edited_month', 'Edited in the last 30 days'),
              v => v.editedMonth,
            ],
            [
              t('admin_stats_opened_day', 'Opened in the last 24 hours'),
              v => v.openedDay,
            ],
            [
              t('admin_stats_opened_week', 'Opened in the last 7 days'),
              v => v.openedWeek,
            ],
            [
              t('admin_stats_opened_month', 'Opened in the last 30 days'),
              v => v.openedMonth,
            ],
            [t('admin_stats_never_opened', 'Never opened'), v => v.neverOpened],
            [
              t('admin_stats_archived_by_owner', 'Archived by the owner'),
              v => v.archivedByOwner,
            ],
            [
              t('admin_stats_archived_by_anyone', 'Archived by anyone'),
              v => v.archived,
            ],
            [
              t('admin_stats_trashed_by_owner', 'Trashed by the owner'),
              v => v.trashedByOwner,
            ],
            [
              t('admin_stats_trashed_by_anyone', 'Trashed by anyone'),
              v => v.trashed,
            ],
            [
              t(
                'admin_stats_inactive_projects',
                'Deactivated, not used for long'
              ),
              v => v.inactive,
            ],
            [t('admin_stats_shared', 'Shared with others'), v => v.shared],
            [
              t('admin_stats_link_sharing', 'With link sharing on'),
              v => v.linkSharing,
            ],
            [
              t('admin_stats_track_changes', 'With track changes on'),
              v => v.trackChanges,
            ],
            [
              t('collaborators_per_project', 'Collaborators per project'),
              v => v.averagePeople,
            ],
            [
              t('admin_stats_most_people', 'Most collaborators in a project'),
              v => v.mostPeople,
            ],
            [
              t('admin_stats_editors', 'Collaborators: editors'),
              v => v.editors,
            ],
            [
              t('admin_stats_reviewers', 'Collaborators: reviewers'),
              v => v.reviewers,
            ],
            [
              t('admin_stats_viewers', 'Collaborators: viewers'),
              v => v.viewers,
            ],
            [
              t('admin_stats_access_requests', 'Open requests to edit'),
              v => v.accessRequests,
            ],
          ]}
        />
        <StatCards
          part={parts.deleted}
          stats={[
            [
              t('admin_stats_restorable', 'Deleted, can be restored'),
              v => v.restorable,
            ],
            [t('admin_stats_purged', 'Deleted for good'), v => v.purged],
          ]}
        />
        <StatCards
          part={parts.docs}
          stats={[
            [t('admin_stats_docs', 'Text files'), v => v.live],
            [
              t('admin_stats_docs_average', 'Text files per project'),
              v => v.average,
            ],
            [
              t('admin_stats_docs_most', 'Most text files in a project'),
              v => v.most,
            ],
            [
              t('admin_stats_docs_deleted', 'Deleted text files'),
              v => v.deleted,
            ],
          ]}
        />
        <StatCards
          part={parts.files}
          stats={[
            [t('admin_stats_files', 'Other files'), v => v.total],
            [
              t('admin_stats_files_average', 'Other files per project'),
              v => v.average,
            ],
            [
              t('admin_stats_files_most', 'Most other files in a project'),
              v => v.most,
            ],
          ]}
        />
        <StatCards
          part={parts.tags}
          stats={[
            [t('tags', 'Tags'), v => v.total],
            [t('admin_stats_tag_users', 'Users with tags'), v => v.users],
          ]}
        />
        <StatCards
          part={parts.historyFailures}
          stats={[
            [
              t(
                'admin_stats_history_failures',
                'Projects with a history error'
              ),
              v => v.total,
            ],
          ]}
        />
      </StatGrid>
      <StatTables
        tables={[
          dayTable(t, {
            title: t('admin_stats_projects_per_day', 'Projects per day'),
            part: parts.perDay,
            columns: [
              numberColumn(t('new', 'New'), 'created'),
              numberColumn(t('admin_overview_deleted', 'Deleted'), 'deleted'),
              numberColumn(
                t('admin_stats_zip_downloads', 'ZIP downloads'),
                'downloads'
              ),
              numberColumn(t('admin_stats_exports', 'Other exports'), 'exports'),
            ],
          }),
          countTable(t, {
            title: t('compiler', 'Compiler'),
            part: parts.overview,
            list: 'compilers',
            label: row => COMPILER_NAMES[row.key] ?? t('other', 'Other'),
          }),
          countTable(t, {
            title: t('tex_live_version', 'TeX Live version'),
            part: parts.overview,
            list: 'images',
            labelSort: 'key',
            label: row => row.key ?? t('admin_stats_default', 'Default'),
          }),
          countTable(t, {
            title: t('collaborators', 'Collaborators'),
            part: parts.overview,
            list: 'people',
            label: row => row.key,
          }),
          countTable(t, {
            title: t('admin_stats_spell_check', 'Spell check language'),
            part: parts.overview,
            list: 'languages',
            labelSort: 'name',
            label: row => languageLabel(row, t),
          }),
          countTable(t, {
            title: t('admin_stats_file_origin', 'Where other files come from'),
            part: parts.files,
            list: 'origins',
            label: row => fileOriginLabel(row.key, t),
          }),
          countTable(t, {
            title: t('admin_stats_downloads', 'Downloads in the last 30 days'),
            part: parts.exportFormats,
            label: row => EXPORT_NAMES[row.key] ?? t('other', 'Other'),
          }),
          countTable(t, {
            title: t('admin_stats_deleted_why', 'Deleted projects'),
            part: parts.deleted,
            list: 'reasons',
            label: row => deletedReasonLabel(row.key, t),
          }),
          userTable({
            title: t('admin_stats_most_projects', 'Most projects'),
            part: parts.topOwners,
            columns: [countColumn(t)],
          }),
        ]}
      />
    </StatsSection>
  )
}

function templateStateLabel(state: string, t: T) {
  switch (state) {
    case 'uploaded':
      return t('template_gallery_state_uploaded', 'Not submitted')
    case 'pending':
      return t('pending', 'Pending')
    case 'published':
      return t('template_gallery_state_published', 'Published')
    case 'rejected':
      return t('template_gallery_state_rejected', 'Rejected')
    case 'unpublished':
      return t('template_gallery_state_unpublished', 'Unpublished')
    default:
      return t('other', 'Other')
  }
}

export function TemplateSection({ section }: { section: Section }) {
  const { t } = useTranslation()
  const { parts } = section
  return (
    <StatsSection section={section}>
      <StatGrid>
        <StatCards
          part={parts.catalogue}
          stats={[
            [
              t('admin_stats_gallery_templates', 'Gallery templates'),
              v => v.total,
            ],
            [t('synced', 'Synced'), v => v.synced],
            [t('syncing', 'Syncing'), v => v.syncing],
            [t('queued', 'Queued'), v => v.queued],
            [t('failed', 'Failed'), v => v.failed],
            [t('admin_stats_templates_removed', 'Removed'), v => v.removed],
            [t('admin_stats_duplicates', 'Duplicates'), v => v.duplicates],
            [
              t('admin_stats_templates_used', 'Gallery templates used'),
              v => v.uses,
            ],
          ]}
        />
        <StatCards
          part={parts.uploads}
          stats={[
            [
              t('admin_stats_own_templates_used', 'User templates used'),
              v => v.uses,
            ],
            [
              t('admin_stats_template_updates', 'Updates waiting for review'),
              v => v.updates,
            ],
          ]}
        />
      </StatGrid>
      <StatTables
        tables={[
          countTable(t, {
            title: t('admin_stats_own_templates', 'User templates'),
            part: parts.uploads,
            list: 'states',
            label: row => templateStateLabel(row.key, t),
          }),
        ]}
      />
    </StatsSection>
  )
}
