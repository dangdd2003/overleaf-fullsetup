import { useTranslation } from 'react-i18next'
import { AdminBadge } from '@/shared/components/admin-panel'
import { relativeTime } from '../../../utils/ui-dates'
import {
  numberColumn,
  StatCards,
  StatGrid,
  StatsSection,
  StatTables,
} from './stats-blocks'
import { formatBytes, formatText, formatUptime } from './stats-format'
import type { Section } from './use-admin-stats'

export function ServerSection({ section }: { section: Section }) {
  const { t } = useTranslation()
  const { parts } = section
  const openLabel = (open: boolean) =>
    open ? t('admin_stats_open', 'Open') : t('admin_stats_closed', 'Closed')
  const softwareNames: Record<string, string> = {
    node: 'Node.js',
    os: t('admin_stats_os', 'Operating system'),
    texLive: 'TeX Live',
    texLiveDefault: t('admin_stats_tex_live_default', 'TeX Live (default)'),
  }
  return (
    <StatsSection section={section}>
      <StatGrid>
        <StatCards
          part={parts.people}
          stats={[
            [
              t('admin_stats_editing_now', 'Users in the editor now'),
              v => v.users,
            ],
            [
              t('admin_stats_guests_now', 'Guests in the editor now'),
              v => v.anonymous,
            ],
            [
              t('admin_stats_projects_now', 'Projects open in the editor now'),
              v => v.projects,
            ],
            [
              t('admin_stats_connections_now', 'Editor connections now'),
              v => v.connections,
            ],
          ]}
        />
        <StatCards
          part={parts.compiles}
          stats={[
            [
              t('admin_stats_compiles_running', 'Compiles running now'),
              v => v.running,
            ],
            [
              t(
                'admin_stats_compiles_refused',
                'Compiles refused since the last restart'
              ),
              v => v.refused,
            ],
          ]}
        />
        <StatCards
          part={parts.ai}
          stats={[
            [
              t('admin_stats_ai_requests_now', 'AI requests running now'),
              v => v.requests,
            ],
            [t('admin_stats_ai_runs_now', 'AI chat runs now'), v => v.runs],
          ]}
        />
        <StatCards
          part={parts.queues}
          stats={[
            [t('admin_stats_queue_edits', 'Queue: edits'), v => v.edits],
          ]}
        />
        <StatCards
          part={parts.history}
          stats={[
            [
              t('admin_stats_queue_history', 'Queue: projects for the history'),
              v => v.waiting,
            ],
          ]}
        />
        <StatCards
          part={parts.digests}
          stats={[
            [
              t('admin_stats_queue_digests', 'Queue: comment emails'),
              v => v.waiting,
            ],
            [
              t('admin_stats_digests_failed', 'Failed comment emails'),
              v => v.failed,
            ],
          ]}
        />
        <StatCards
          part={parts.system}
          stats={[
            [t('admin_stats_cores', 'Processor cores'), v => v.cores],
            [
              t('admin_stats_load', 'Load in the last 5 minutes'),
              v => v.load[1],
            ],
            [
              t('admin_stats_memory_used', 'Memory: used'),
              v => v.memoryUsed,
              formatBytes,
            ],
            [
              t('admin_stats_memory_total', 'Memory: size'),
              v => v.memoryLimit ?? v.memoryTotal,
              formatBytes,
            ],
            [
              t('admin_stats_uptime', 'Machine running for'),
              v => v.uptime,
              formatUptime,
            ],
          ]}
        />
        <StatCards
          part={parts.mongo}
          stats={[
            [
              t('admin_stats_mongo_version', 'MongoDB'),
              v => v.version,
              formatText,
            ],
            [
              t('admin_stats_mongo_connections', 'MongoDB connections'),
              v => v.connections,
            ],
            [
              t('admin_stats_mongo_uptime', 'MongoDB running for'),
              v => v.uptime,
              formatUptime,
            ],
            [
              t('admin_stats_migrations', 'Database updates done'),
              v => v.updates,
            ],
          ]}
        />
        <StatCards
          part={parts.redis}
          stats={[
            [
              t('admin_stats_redis_version', 'Redis'),
              v => v.version,
              formatText,
            ],
            [t('admin_stats_redis_keys', 'Redis keys'), v => v.keys],
            [
              t('admin_stats_redis_memory', 'Redis memory'),
              v => v.memory,
              formatBytes,
            ],
            [
              t('admin_stats_redis_memory_peak', 'Redis memory: highest'),
              v => v.memoryPeak,
              formatBytes,
            ],
            [
              t('admin_stats_redis_memory_limit', 'Redis memory: limit'),
              v => v.memoryLimit,
              formatBytes,
            ],
            [
              t('admin_stats_redis_clients', 'Redis connections'),
              v => v.clients,
            ],
            [
              t('admin_stats_redis_uptime', 'Redis running for'),
              v => v.uptime,
              formatUptime,
            ],
          ]}
        />
        <StatCards
          part={parts.site}
          stats={[
            [
              t('admin_stats_site', 'Site'),
              v => openLabel(v.siteOpen),
              formatText,
            ],
            [t('editor', 'Editor'), v => openLabel(v.editorOpen), formatText],
            [
              t('admin_stats_system_messages', 'System messages shown'),
              v => v.systemMessages,
            ],
          ]}
        />
      </StatGrid>
      <StatTables
        tables={[
          {
            part: parts.services,
            columns: [
              {
                label: t('admin_stats_service', 'Service'),
                render: row => row.name,
                sortBy: 'name',
              },
              {
                label: t('status', 'Status'),
                sortBy: 'up',
                render: row =>
                  row.up ? (
                    <AdminBadge variant="positive">
                      {t('admin_stats_running', 'Running')}
                    </AdminBadge>
                  ) : (
                    <AdminBadge variant="danger">
                      {t('admin_stats_no_answer', 'No answer')}
                    </AdminBadge>
                  ),
              },
              {
                label: t('admin_stats_started', 'Started'),
                render: row =>
                  row.startedAt ? relativeTime(row.startedAt) : '—',
                sortBy: 'startedAt',
                sortOrder: 'desc',
              },
              numberColumn(
                t('admin_stats_memory', 'Memory'),
                'memory',
                formatBytes
              ),
            ],
          },
          {
            part: parts.versions,
            columns: [
              {
                label: t('admin_stats_software', 'Software'),
                render: row => softwareNames[row.key],
              },
              {
                label: t('bib_field_version', 'Version'),
                render: row => row.version ?? t('unknown', 'Unknown'),
              },
            ],
          },
          {
            part: parts.disks,
            columns: [
              {
                label: t('admin_stats_disk', 'Disk'),
                render: row =>
                  row.key === 'templates'
                    ? t('templates', 'Templates')
                    : t('admin_stats_disk_data', 'Application data'),
              },
              numberColumn(
                t('admin_stats_disk_free', 'Free'),
                'free',
                formatBytes
              ),
              numberColumn(t('size', 'Size'), 'total', formatBytes),
            ],
          },
        ]}
      />
    </StatsSection>
  )
}
