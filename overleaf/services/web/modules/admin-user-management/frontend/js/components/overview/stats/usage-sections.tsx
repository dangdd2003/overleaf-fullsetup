import { useTranslation } from 'react-i18next'
import getMeta from '@/utils/meta'
import { featureLabels } from '../../account/admin-user-features-tab'
import {
  type Column,
  countColumn,
  countTable,
  dayTable,
  numberColumn,
  providerTable,
  StatCards,
  StatGrid,
  StatsSection,
  StatTables,
  UserLink,
  userTable,
} from './stats-blocks'
import {
  formatBytes,
  formatDay,
  formatMilliseconds,
} from './stats-format'
import type { Section } from './use-admin-stats'

type T = ReturnType<typeof useTranslation>['t']

export function CompileSection({ section }: { section: Section }) {
  const { t } = useTranslation()
  const { parts } = section
  const since = parts.summary?.value?.since
  const outcomes = [
    numberColumn(t('total', 'Total'), 'total'),
    numberColumn(t('admin_stats_succeeded', 'Succeeded'), 'success'),
    numberColumn(t('failed', 'Failed'), 'failure'),
    numberColumn(t('timedout', 'Timed out'), 'timedout'),
    numberColumn(t('admin_stats_stopped', 'Stopped'), 'stopped'),
    numberColumn(
      t('admin_stats_average_time', 'Average time'),
      'averageMs',
      formatMilliseconds
    ),
  ]
  const periods: Record<string, string> = {
    today: t('admin_stats_today', 'Today'),
    week: t('admin_stats_last_week', 'Last 7 days'),
    month: t('admin_stats_last_month', 'Last 30 days'),
    all: t('admin_stats_all_time', 'All time'),
  }
  return (
    <StatsSection
      section={section}
      note={
        since
          ? t('admin_stats_counted_since', 'Counted since __date__.', {
              date: formatDay(since),
            })
          : undefined
      }
    >
      <StatTables
        tables={[
          {
            part: parts.summary,
            list: 'periods',
            columns: [
              {
                label: t('admin_stats_period', 'Period'),
                render: row => periods[row.key],
              },
              ...outcomes,
            ],
          },
          dayTable(t, {
            title: t('admin_stats_compiles_per_day', 'Compiles per day'),
            part: parts.perDay,
            columns: outcomes,
          }),
          userTable({
            title: t(
              'admin_stats_most_compiles',
              'Most compiles in the last 30 days'
            ),
            part: parts.busiestUsers,
            columns: [countColumn(t)],
          }),
        ]}
      />
    </StatsSection>
  )
}

function aiRunLabel(status: string, t: T) {
  switch (status) {
    case 'done':
      return t('done', 'Done')
    case 'stopped':
      return t('admin_stats_stopped', 'Stopped')
    case 'error':
      return t('failed', 'Failed')
    case 'interrupted':
      return t('admin_stats_interrupted', 'Interrupted')
    case 'running':
      return t('admin_stats_running', 'Running')
    default:
      return t('other', 'Other')
  }
}

function aiToolLabel(source: string | null, t: T) {
  switch (source) {
    case 'chat':
      return t('admin_ai_feature_chat', 'Chat')
    case 'suggest-fix':
      return t('admin_ai_feature_suggest_fix', 'Suggest fix')
    case 'completion':
      return t('admin_ai_feature_completion', 'Completion')
    case 'language':
      return t('admin_ai_feature_language', 'Language')
    case 'writing':
      return t('admin_ai_feature_writing', 'Writing')
    case 'texgpt':
      return t('admin_ai_feature_texgpt', 'TeXGPT')
    case 'equation':
      return t('admin_ai_feature_equation', 'Equation')
    case 'table':
      return t('admin_ai_feature_table', 'Table')
    default:
      return source || t('other', 'Other')
  }
}

export function AiSection({ section }: { section: Section }) {
  const { t } = useTranslation()
  const { parts } = section
  const requests = numberColumn(t('admin_stats_requests', 'Requests'), 'calls')
  const failed = numberColumn(t('failed', 'Failed'), 'failed')
  const credits = numberColumn(t('usage_credits', 'Credits'), 'credits')
  const input = numberColumn(
    t('admin_stats_input_tokens', 'Input tokens'),
    'input'
  )
  const output = numberColumn(
    t('admin_stats_output_tokens', 'Output tokens'),
    'output'
  )
  const cached = numberColumn(
    t('admin_stats_cached_tokens', 'Input tokens from cache'),
    'cached'
  )
  const usageColumns: Column[] = [requests, failed, credits, input, cached, output]
  return (
    <StatsSection
      section={section}
      note={
        parts.usage &&
        t(
          'admin_stats_ai_note',
          'Requests, credits and tokens are of the last 30 days.'
        )
      }
    >
      <StatGrid>
        <StatCards
          part={parts.usage}
          stats={[
            [t('admin_stats_requests', 'Requests'), v => v.totals.calls],
            [
              t('admin_stats_requests_failed', 'Requests without an answer'),
              v => v.totals.failed,
            ],
            [
              t('admin_stats_request_time', 'Average time of a request'),
              v => v.totals.averageMs,
              formatMilliseconds,
            ],
            [t('admin_stats_ai_people', 'Users who sent requests'), v => v.people],
            [t('admin_stats_credits_used', 'Credits used'), v => v.totals.credits],
            [t('admin_stats_input_tokens', 'Input tokens'), v => v.totals.input],
            [
              t('admin_stats_cached_tokens', 'Input tokens from cache'),
              v => v.totals.cached,
            ],
            [
              t('admin_stats_cache_written', 'Input tokens saved to cache'),
              v => v.totals.cacheWritten,
            ],
            [t('admin_stats_output_tokens', 'Output tokens'), v => v.totals.output],
            [
              t('admin_stats_reasoning_tokens', 'Reasoning tokens'),
              v => v.totals.reasoning,
            ],
            [t('admin_stats_web_searches', 'Web searches'), v => v.searches],
            [
              t('admin_stats_cached_searches', 'Web searches from cache'),
              v => v.cachedSearches,
            ],
            [
              t('admin_stats_credits_granted', 'Credits given by an admin'),
              v => v.granted,
            ],
            [
              t('admin_stats_credits_deducted', 'Credits taken by an admin'),
              v => v.deducted,
            ],
          ]}
        />
        <StatCards
          part={parts.balances}
          stats={[
            [t('admin_stats_credits_left', 'Extra credits left'), v => v.available],
            [
              t('admin_stats_credits_expiring', 'Extra credits that expire in 30 days'),
              v => v.expiring,
            ],
            [
              t(
                'admin_stats_monthly_credits_users',
                'Users who used monthly credits this period'
              ),
              v => v.usersThisCycle,
            ],
          ]}
        />
        <StatCards
          part={parts.access}
          stats={[
            [t('admin_stats_ai_on', 'Users with AI turned on'), v => v.enabled],
            [
              t(
                'admin_stats_ai_blocked',
                'Users with AI turned off by an admin'
              ),
              v => v.blocked,
            ],
          ]}
        />
        <StatCards
          part={parts.chats}
          stats={[
            [t('admin_stats_ai_chats', 'AI chats'), v => v.chats],
            [
              t(
                'admin_stats_ai_chats_month',
                'AI chats used in the last 30 days'
              ),
              v => v.activeMonth,
            ],
            [t('admin_stats_ai_messages', 'AI chat messages'), v => v.messages],
            [t('admin_stats_ai_steps', 'AI chat steps'), v => v.steps],
          ]}
        />
        <StatCards
          part={parts.connectors}
          stats={[
            [t('admin_stats_connectors', 'AI connectors'), v => v.total],
            [
              t('admin_stats_connectors_connected', 'AI connectors: connected'),
              v => v.connected,
            ],
            [
              t('admin_stats_connectors_failing', 'AI connectors: not working'),
              v => v.failing,
            ],
            [
              t(
                'admin_stats_connectors_used',
                'AI connectors used in the last 30 days'
              ),
              v => v.usedMonth,
            ],
            [
              t('admin_stats_connector_users', 'Users with AI connectors'),
              v => v.users,
            ],
          ]}
        />
      </StatGrid>
      <StatTables
        tables={[
          dayTable(t, {
            title: t('admin_stats_requests_per_day', 'AI requests per day'),
            part: parts.usage,
            list: 'days',
            columns: [requests, failed, credits, input, output],
          }),
          {
            title: t('admin_stats_by_model', 'By model'),
            part: parts.usage,
            list: 'models',
            columns: [
              {
                label: t('model', 'Model'),
                render: row => row.key,
                sortBy: 'key',
              },
              ...usageColumns,
            ],
          },
          {
            title: t('admin_stats_by_tool', 'By tool'),
            part: parts.usage,
            list: 'tools',
            columns: [
              {
                label: t('admin_stats_tool', 'Tool'),
                render: row => aiToolLabel(row.key, t),
              },
              ...usageColumns,
            ],
          },
          userTable({
            title: t('admin_stats_most_ai', 'Most credits used'),
            part: parts.usage,
            list: 'users',
            columns: [requests, credits],
          }),
          countTable(t, {
            title: t('admin_stats_ai_runs', 'AI chat runs in the last 7 days'),
            part: parts.runs,
            label: row => aiRunLabel(row.key, t),
          }),
        ]}
      />
    </StatsSection>
  )
}

function syncErrorLabel(code: string, t: T) {
  switch (code) {
    case 'reconnect_required':
      return t('admin_stats_reconnect', 'Must reconnect')
    case 'rate_limited':
      return t('admin_stats_rate_limited', 'Too many requests to the provider')
    case 'folder_missing':
      return t('admin_stats_folder_missing', 'Folder deleted or moved')
    case 'sync_failed':
      return t('admin_stats_sync_failed', 'Sync failed')
    default:
      return t('other', 'Other')
  }
}

export function IntegrationSection({ section }: { section: Section }) {
  const { t } = useTranslation()
  const { parts } = section
  const users = numberColumn(t('admin_stats_users', 'Users'), 'users')
  const reconnect = numberColumn(
    t('admin_stats_reconnect', 'Must reconnect'),
    'reconnect'
  )
  const synced = numberColumn(
    t('admin_stats_synced_day', 'Synced in the last 24 hours'),
    'synced'
  )
  const failing = numberColumn(
    t('admin_stats_sync_failing', 'Sync failing'),
    'failing'
  )
  const projectColumns = [
    users,
    reconnect,
    numberColumn(t('projects', 'Projects'), 'projects'),
    numberColumn(t('syncing', 'Syncing'), 'syncing'),
    synced,
    numberColumn(t('admin_stats_conflicts', 'With conflicts'), 'conflicts'),
    failing,
  ]
  // One table for each kind of provider, with a row for each that is on
  const providers = [
    { label: t('github', 'GitHub'), part: parts.github },
    { label: t('gitlab', 'GitLab'), part: parts.gitlab },
    { label: t('gitea', 'Gitea'), part: parts.gitea },
    { label: t('dropbox', 'Dropbox'), part: parts.dropbox },
    { label: t('google_drive', 'Google Drive'), part: parts.googleDrive },
    { label: t('nextcloud', 'Nextcloud'), part: parts.nextcloud },
    { label: t('git_integration', 'Git integration'), part: parts.gitBridge },
    { label: t('zotero', 'Zotero'), part: parts.zotero },
    { label: t('mendeley', 'Mendeley'), part: parts.mendeley },
  ].flatMap(({ label, part }) => (part ? [{ label, part }] : []))
  return (
    <StatsSection section={section}>
      <StatGrid>
        <StatCards
          part={parts.gitActivity}
          stats={[
            [
              t('admin_stats_git_linked', 'Git accounts linked in 30 days'),
              v => v.linked,
            ],
            [
              t('admin_stats_git_unlinked', 'Git accounts unlinked in 30 days'),
              v => v.unlinked,
            ],
            [
              t('admin_stats_git_imports', 'Failed Git imports in 30 days'),
              v => v.failedImports,
            ],
          ]}
        />
        <StatCards
          part={parts.driveJobs}
          stats={[
            [
              t(
                'admin_stats_cloud_outbound',
                'Projects waiting to go to the cloud'
              ),
              v => v.outbound,
            ],
            [
              t('admin_stats_cloud_queued', 'Cloud jobs: queued'),
              v => v.queued,
            ],
            [
              t('admin_stats_cloud_running', 'Cloud jobs: running'),
              v => v.running,
            ],
            [
              t('admin_stats_cloud_completed', 'Cloud jobs: completed'),
              v => v.completed,
            ],
            [
              t('admin_stats_cloud_failed', 'Cloud jobs: failed'),
              v => v.failed,
            ],
          ]}
        />
      </StatGrid>
      <StatTables
        tables={[
          providerTable(t, {
            providers,
            columns: projectColumns,
          }),
          countTable(t, {
            title: t(
              'admin_stats_cloud_sync_errors',
              'Why projects do not sync with Dropbox, Google Drive or Nextcloud'
            ),
            part: parts.cloudErrors,
            label: row => syncErrorLabel(row.key, t),
          }),
        ]}
      />
    </StatsSection>
  )
}

export function StorageSection({ section }: { section: Section }) {
  const { t } = useTranslation()
  const { parts } = section
  const canDisplayProjectUrlLookup =
    getMeta('ol-navbar')?.canDisplayProjectUrlLookup
  const bytes = numberColumn(t('size', 'Size'), 'bytes', formatBytes)
  const folderLabels: Record<string, string> = {
    chunks: t('history', 'History'),
    zips: t('admin_stats_folder_zips', 'History downloads'),
    compiles: t('admin_stats_folder_compiles', 'Compile folders'),
    output: t('admin_stats_folder_output', 'Compile results'),
    cache: t('admin_stats_folder_cache', 'Compile cache'),
    ai: t('admin_stats_ai_chats', 'AI chats'),
    git: t('admin_stats_folder_git', 'Git sync'),
    templates: t('templates', 'Templates'),
    uploads: t('admin_stats_folder_uploads', 'Temporary files'),
    logs: t('logs', 'Logs'),
  }
  return (
    <StatsSection
      section={section}
      note={
        parts.files &&
        t(
          'admin_stats_storage_note',
          'Files count with all their old versions in the history.'
        )
      }
    >
      <StatGrid>
        <StatCards
          part={parts.files}
          stats={[
            [
              t('admin_stats_file_size', 'Project files'),
              v => v.bytes,
              formatBytes,
            ],
            [
              t('admin_stats_file_count', 'Number of project files'),
              v => v.files,
            ],
            [
              t('admin_stats_file_deleted', 'Files of deleted projects'),
              v => v.deletedBytes,
              formatBytes,
            ],
          ]}
        />
        <StatCards
          part={parts.historyChunks}
          stats={[
            [t('admin_stats_history_chunks', 'History chunks'), v => v.total],
          ]}
        />
        <StatCards
          part={parts.library}
          stats={[
            [
              t('admin_stats_library_references', 'Library references'),
              v => v.references,
            ],
            [
              t('admin_stats_library_users', 'Users with library references'),
              v => v.users,
            ],
            [
              t('admin_stats_library_size', 'Size of library references'),
              v => v.bytes,
              formatBytes,
            ],
          ]}
        />
        <StatCards
          part={parts.database}
          stats={[
            [
              t('admin_stats_db_storage', 'Database on disk'),
              v => v.storage + v.indexes,
              formatBytes,
            ],
            [
              t('admin_stats_db_data', 'Database, not compressed'),
              v => v.data,
              formatBytes,
            ],
            [
              t('admin_stats_db_indexes', 'Database indexes'),
              v => v.indexes,
              formatBytes,
            ],
            [
              t('admin_stats_db_documents', 'Database documents'),
              v => v.documents,
            ],
            [
              t('admin_stats_db_collections', 'Database collections'),
              v => v.collections,
            ],
            [
              t('admin_stats_db_disk_used', 'Disk of the database: used'),
              v => v.diskUsed,
              formatBytes,
            ],
            [
              t('admin_stats_db_disk_total', 'Disk of the database: size'),
              v => v.diskTotal,
              formatBytes,
            ],
          ]}
        />
      </StatGrid>
      <StatTables
        tables={[
          {
            part: parts.files,
            list: 'projects',
            search: true,
            columns: [
              {
                label: t('admin_stats_biggest_projects', 'Biggest projects'),
                render: row =>
                  canDisplayProjectUrlLookup ? (
                    <a href={`/admin/project/${row.projectId}`}>
                      {row.projectId}
                    </a>
                  ) : (
                    row.projectId
                  ),
              },
              {
                label: t('owner', 'Owner'),
                render: row => <UserLink user={row} />,
                sortBy: 'email',
              },
              bytes,
            ],
          },
          userTable({
            title: t('admin_stats_biggest_users', 'Users with the most storage'),
            part: parts.files,
            list: 'users',
            columns: [bytes],
          }),
          {
            part: parts.folders,
            columns: [
              {
                label: t('admin_stats_folders', 'Folders on this server'),
                render: row => folderLabels[row.key],
              },
              {
                label: t('size', 'Size'),
                render: row =>
                  row.failed
                    ? t('admin_stats_unreadable', 'Can’t be read')
                    : formatBytes(row.bytes),
                sortBy: 'bytes',
                sortOrder: 'desc',
              },
            ],
          },
          {
            part: parts.database,
            list: 'largest',
            search: true,
            columns: [
              {
                label: t(
                  'admin_stats_biggest_collections',
                  'Biggest database collections'
                ),
                render: row => row.name,
                sortBy: 'name',
              },
              numberColumn(
                t('admin_stats_documents', 'Documents'),
                'documents'
              ),
              bytes,
            ],
          },
        ]}
      />
    </StatsSection>
  )
}

export function CollaborationSection({ section }: { section: Section }) {
  const { t } = useTranslation()
  const { parts } = section
  const notificationLabel = (key: string) => {
    switch (key) {
      case 'notification_project_invite':
        return t('admin_stats_notification_invite', 'Project invite')
      case 'notification_project_comment':
        return t('comment', 'Comment')
      default:
        return t('other', 'Other')
    }
  }
  return (
    <StatsSection section={section}>
      <StatGrid>
        <StatCards
          part={parts.messages}
          stats={[
            [t('admin_stats_chat_messages', 'Chat messages'), v => v.chat],
            [
              t('admin_stats_chat_projects', 'Projects with chat messages'),
              v => v.chatProjects,
            ],
            [
              t('admin_stats_comments', 'Comments and replies'),
              v => v.comments,
            ],
          ]}
        />
        <StatCards
          part={parts.threads}
          stats={[
            [t('admin_stats_threads_open', 'Open comments'), v => v.open],
            [
              t('admin_stats_threads_resolved', 'Resolved comments'),
              v => v.resolved,
            ],
            [
              t('admin_stats_threads_projects', 'Projects with comments'),
              v => v.projects,
            ],
          ]}
        />
        <StatCards
          part={parts.pendingInvites}
          stats={[
            [
              t('admin_stats_invites_open', 'Open project invites'),
              v => v.total,
            ],
          ]}
        />
        <StatCards
          part={parts.notifications}
          stats={[
            [
              t('admin_stats_notifications', 'Unread notifications'),
              v => v.unread,
            ],
          ]}
        />
        <StatCards
          part={parts.labels}
          stats={[
            [t('admin_stats_labels', 'Labels in the history'), v => v.total],
            [
              t('admin_stats_label_projects', 'Projects with labels'),
              v => v.projects,
            ],
            [
              t('admin_stats_contacts', 'Users with saved contacts'),
              v => v.contacts,
            ],
          ]}
        />
      </StatGrid>
      <StatTables
        tables={[
          dayTable(t, {
            title: t('admin_stats_messages_per_day', 'Messages per day'),
            part: parts.messages,
            list: 'days',
            columns: [
              numberColumn(t('admin_stats_chat_messages', 'Chat messages'), 'chat'),
              numberColumn(
                t('admin_stats_comments', 'Comments and replies'),
                'comments'
              ),
            ],
          }),
          dayTable(t, {
            title: t('admin_stats_sharing_per_day', 'Sharing per day'),
            part: parts.sharing,
            columns: [
              numberColumn(
                t('admin_stats_invites_sent', 'Invites sent'),
                'invitesSent'
              ),
              numberColumn(
                t('admin_stats_invites_accepted', 'Invites accepted'),
                'invitesAccepted'
              ),
              numberColumn(
                t('admin_stats_joined_by_link', 'Joined by link'),
                'joinedByLink'
              ),
              numberColumn(t('admin_stats_left', 'Left or removed'), 'left'),
            ],
          }),
          userTable({
            title: t(
              'admin_stats_most_messages',
              'Most messages and comments in the last 30 days'
            ),
            part: parts.busiestUsers,
            columns: [countColumn(t)],
          }),
          countTable(t, {
            title: t('admin_stats_notifications', 'Unread notifications'),
            part: parts.notifications,
            list: 'types',
            label: row => notificationLabel(row.key),
          }),
        ]}
      />
    </StatsSection>
  )
}

export function FeatureSection({ section }: { section: Section }) {
  const { t } = useTranslation()
  const { parts } = section
  const labels: Record<string, string> = featureLabels(t)
  return (
    <StatsSection section={section}>
      <StatGrid>
        <StatCards
          part={parts.tokens}
          stats={[
            [t('admin_stats_tokens', 'Active access tokens'), v => v.active],
            [
              t('admin_stats_tokens_git', 'Access tokens for Git'),
              v => v.git_bridge,
            ],
            [t('admin_stats_tokens_mcp', 'Access tokens for MCP'), v => v.mcp],
            [
              t('admin_stats_tokens_week', 'Access tokens used in 7 days'),
              v => v.usedWeek,
            ],
            [
              t('admin_stats_tokens_month', 'Access tokens used in 30 days'),
              v => v.usedMonth,
            ],
            [
              t('admin_stats_tokens_unused', 'Access tokens never used'),
              v => v.neverUsed,
            ],
            [
              t('admin_stats_tokens_expired', 'Expired access tokens'),
              v => v.expired,
            ],
            [
              t('admin_stats_token_users', 'Users with access tokens'),
              v => v.users,
            ],
          ]}
        />
        <StatCards
          part={parts.mcp}
          stats={[
            [t('admin_stats_mcp', 'MCP app connections'), v => v.connections],
            [
              t('admin_stats_mcp_week', 'MCP apps used in 7 days'),
              v => v.usedWeek,
            ],
            [
              t('admin_stats_mcp_month', 'MCP apps used in 30 days'),
              v => v.usedMonth,
            ],
            [
              t('admin_stats_mcp_users', 'Users with MCP apps'),
              v => v.users,
            ],
            [
              t('admin_stats_mcp_clients', 'MCP app registrations'),
              v => v.clients,
            ],
          ]}
        />
        <StatCards
          part={parts.openInImports}
          stats={[
            [
              t(
                'admin_stats_open_in',
                'Imports from other websites in 30 days'
              ),
              v => v.imports,
            ],
            [
              t('admin_stats_open_in_files', 'Files in these imports'),
              v => v.files,
            ],
            [
              t('admin_stats_open_in_size', 'Size of these imports'),
              v => v.bytes,
              formatBytes,
            ],
          ]}
        />
        <StatCards
          part={parts.dictionaries}
          stats={[
            [
              t('admin_stats_dictionaries', 'Users with their own dictionary'),
              v => v.users,
            ],
          ]}
        />
        <StatCards
          part={parts.adminActions}
          stats={[
            [
              t('admin_stats_admin_actions', 'Actions by admins in 30 days'),
              v => v.total,
            ],
          ]}
        />
      </StatGrid>
      <StatTables
        tables={[
          dayTable(t, {
            title: t(
              'admin_stats_admin_actions_per_day',
              'Actions by admins per day'
            ),
            part: parts.adminActions,
            list: 'days',
            columns: [countColumn(t)],
          }),
          {
            part: parts.overrides,
            columns: [
              {
                label: t(
                  'admin_stats_features_by_admin',
                  'Features set by an admin'
                ),
                render: row => labels[row.key],
              },
              numberColumn(t('admin_stats_users_on', 'Users: on'), 'on'),
              numberColumn(t('admin_stats_users_off', 'Users: off'), 'off'),
            ],
          },
          countTable(t, {
            title: t('admin_stats_mcp_apps', 'MCP apps'),
            part: parts.mcp,
            list: 'apps',
            labelSort: 'key',
            label: row => row.key ?? t('unknown', 'Unknown'),
          }),
        ]}
      />
    </StatsSection>
  )
}
