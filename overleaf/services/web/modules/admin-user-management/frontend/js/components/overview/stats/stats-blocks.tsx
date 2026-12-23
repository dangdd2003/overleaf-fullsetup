import { type ReactNode, useEffect, useId, useState } from 'react'
import { useTranslation } from 'react-i18next'
import classnames from 'classnames'
import Notification from '@/shared/components/notification'
import OLButton from '@/shared/components/ol/ol-button'
import OLSpinner from '@/shared/components/ol/ol-spinner'
import OLToggleButton from '@/shared/components/ol/ol-toggle-button'
import {
  AdminSection,
  AdminTable,
  EmptyRow,
  ListFooter,
  ListSearch,
  ListToolbar,
  SortHeader,
  type SortOrder,
  useDebouncedSearch,
} from '@/shared/components/admin-panel'
import { relativeTime } from '../../../utils/ui-dates'
import { formatDay, formatNumber, type Format } from './stats-format'
import type { Part, Section } from './use-admin-stats'
import { PAGE_SIZE, useStatsTable } from './use-stats-table'

// What every section of statistics is made of. Each block shows one part, so a
// number that fails or is still worked out leaves the others alone. A block
// without a part belongs to a feature that is off, and is not shown.

type Read<T> = (value: any) => T
type T = ReturnType<typeof useTranslation>['t']

function PartState({ part }: { part: Part }) {
  const { t } = useTranslation()
  return (
    <span className="admin-panel-muted small">
      {part.status === 'working' ? (
        <>
          <OLSpinner size="sm" />{' '}
          {t('admin_stats_working', 'Working it out…')}
        </>
      ) : (
        t('admin_stats_unreadable', 'Can’t be read')
      )}
    </span>
  )
}

/** Whether a moment is still to come; renders again once it is there */
function useIsAhead(date: string | null) {
  const [, setPassed] = useState<string | null>(null)
  const remaining = date ? new Date(date).getTime() - Date.now() : 0
  useEffect(() => {
    if (remaining <= 0) return
    const timer = window.setTimeout(() => setPassed(date), remaining)
    return () => window.clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [date])
  return remaining > 0
}

/** The names of the sections, on their tabs and above their numbers */
export function sectionTitles(t: T): Record<string, string> {
  return {
    userCounts: t('admin_overview_user_counts', 'User counts'),
    users: t('admin_stats_users', 'Users'),
    projects: t('projects', 'Projects'),
    templates: t('templates', 'Templates'),
    compiles: t('admin_stats_compiles', 'Compiles'),
    storage: t('admin_stats_storage', 'Storage'),
    ai: t('admin_user_tab_ai', 'AI'),
    integrations: t('integrations', 'Integrations'),
    collaboration: t('collaboration', 'Collaboration'),
    features: t('admin_stats_other_features', 'Other features'),
    server: t('admin_stats_server', 'Server'),
  }
}

export function StatsSection({
  section,
  note,
  children,
}: {
  section: Section
  note?: string
  children: ReactNode
}) {
  const { t } = useTranslation()
  const { updatedAt, nextRefreshAt, failed, refresh } = section
  const updating = section.updating || section.refreshing
  const waiting = useIsAhead(nextRefreshAt)
  const id = `admin-stats-${section.key}`
  const status = [
    updatedAt &&
      t('admin_stats_updated', 'Last updated __time__.', {
        time: relativeTime(updatedAt),
      }),
    updating
      ? t('admin_stats_updating', 'Updating now.')
      : waiting &&
        new Date(nextRefreshAt!).getTime() - Date.now() >= 60000 &&
        t('admin_stats_refresh_wait', 'Can be refreshed again __time__.', {
          time: relativeTime(nextRefreshAt!),
        }),
    note,
  ]
  return (
    <AdminSection
      id={id}
      title={sectionTitles(t)[section.key]}
      description={status.filter(Boolean).join(' ')}
      actions={
        <OLButton
          variant="secondary"
          size="sm"
          leadingIcon="refresh"
          aria-describedby={id}
          isLoading={updating && !failed}
          loadingLabel={t('refreshing', 'Refreshing')}
          disabled={waiting}
          onClick={refresh}
        >
          {t('refresh', 'Refresh')}
        </OLButton>
      }
    >
      {failed ? <LoadError /> : null}
      <div className="d-flex flex-column gap-3">{children}</div>
    </AdminSection>
  )
}

export function LoadError({ onRetry }: { onRetry?: () => void }) {
  const { t } = useTranslation()
  return (
    <Notification
      type="error"
      className="mb-4"
      content={t(
        'admin_stats_section_failed',
        'These statistics could not be loaded.'
      )}
      action={
        onRetry ? (
          <OLButton variant="secondary" size="sm" onClick={onRetry}>
            {t('refresh', 'Refresh')}
          </OLButton>
        ) : undefined
      }
    />
  )
}

/** Holds cards */
export function StatGrid({ children }: { children: ReactNode }) {
  return <div className="row g-3">{children}</div>
}

export type Stat = [
  label: string,
  read: Read<any>,
  format?: Format,
  // the page that lists what is counted
  href?: string,
]

export function StatCards({
  part,
  stats,
}: {
  part: Part | undefined
  stats: Stat[]
}) {
  if (!part) return null
  return stats.map(([label, read, format = formatNumber, href]) => {
    const value = part.status === 'ready' ? read(part.value) : null
    const card = (
      <div className="border rounded p-3 h-100">
        <div className="text-muted small">{label}</div>
        {part.status === 'ready' ? (
          <div className="h3 mb-0">{value == null ? '—' : format(value)}</div>
        ) : (
          <PartState part={part} />
        )}
      </div>
    )
    return (
      <div className="col-6 col-md-4 col-lg-2" key={label}>
        {href ? (
          <a href={href} className="text-decoration-none">
            {card}
          </a>
        ) : (
          card
        )}
      </div>
    )
  })
}

export type Column = {
  label: string
  render: (row: any) => ReactNode
  // the field of the row to sort by, and the order of the first click
  sortBy?: string
  sortOrder?: SortOrder
  className?: string
}

/** A column that shows a number of the row */
export function numberColumn(
  label: string,
  key: string,
  format: Format = formatNumber
): Column {
  return {
    label,
    render: row => (row[key] == null ? '—' : format(row[key])),
    sortBy: key,
    sortOrder: 'desc',
    className: 'admin-panel-cell-nowrap',
  }
}

export function countColumn(t: T): Column {
  return numberColumn(t('admin_overview_count', 'Count'), 'count')
}

type ListTable = {
  part: Part | undefined
  // the field of the part that holds the rows, if it is not a list itself
  list?: string
  columns: Column[]
  // its name, if the first column does not say it
  title?: string
  search?: boolean
}

// A row for each provider, whose numbers are a part of their own
type ProvidersTable = {
  providers: Array<{ label: string; part: Part }>
  columns: Column[]
  title?: string
}

type Table = ListTable | ProvidersTable

function tableName({ title, columns }: Table) {
  return title ?? columns[0].label
}

/** The tables of a section: shows one, and a switch if there are more */
export function StatTables({ tables }: { tables: Table[] }) {
  const { t } = useTranslation()
  const id = useId()
  const [chosen, setChosen] = useState<string>()
  const shown = tables.filter(table =>
    'providers' in table ? table.providers.length > 0 : table.part
  )
  const table = shown.find(item => tableName(item) === chosen) ?? shown[0]
  if (!table) return null
  const name = tableName(table)
  return (
    <div>
      {shown.length > 1 ? (
        <div
          className="admin-panel-toolbar-actions mb-3"
          role="radiogroup"
          aria-label={t('table', 'Table')}
        >
          {shown.map(tableName).map((option, index) => (
            <OLToggleButton
              key={option}
              type="radio"
              variant="secondary"
              size="sm"
              id={`${id}-${index}`}
              name={id}
              value={option}
              checked={option === name}
              // the radio has the focus, not its label
              tabIndex={-1}
              onChange={() => setChosen(option)}
            >
              {option}
            </OLToggleButton>
          ))}
        </div>
      ) : table.title ? (
        <h3 className="h5 mb-2">{table.title}</h3>
      ) : null}
      {/* the key: each table starts on its first page */}
      {'providers' in table ? (
        <ProviderRows key={name} {...table} />
      ) : (
        <PagedTable key={name} {...table} part={table.part!} />
      )}
    </div>
  )
}

/** The one look of every table of statistics */
function StatTable({
  name,
  loading,
  head,
  children,
}: {
  name: string
  loading?: boolean
  head: ReactNode
  children: ReactNode
}) {
  return (
    <AdminTable label={name} loading={loading}>
      <thead>
        <tr>{head}</tr>
      </thead>
      <tbody>{children}</tbody>
    </AdminTable>
  )
}

function PlainHeader({ label }: Column) {
  return <th scope="col">{label}</th>
}

function Cells({ columns, row }: { columns: Column[]; row: any }) {
  return columns.map(({ label, render, className }, index) => (
    <td
      key={label}
      className={
        className ??
        classnames('admin-panel-cell-break', {
          'admin-panel-mobile-identity': index === 0,
        })
      }
    >
      {render(row)}
    </td>
  ))
}

function PagedTable({
  part,
  list,
  columns,
  title,
  search = false,
}: ListTable & { part: Part }) {
  const { t } = useTranslation()
  const { page, total, loading, failed, query, change } = useStatsTable(
    part,
    list
  )
  const searchInput = useDebouncedSearch('', value => change({ search: value }))
  const id = ['admin-stats', part.section, part.name, list]
    .filter(Boolean)
    .join('-')

  function sort({ sortBy, sortOrder = 'asc' }: Column) {
    const reverse = query.sortOrder === 'asc' ? 'desc' : 'asc'
    change({
      sortBy,
      sortOrder: query.sortBy === sortBy ? reverse : sortOrder,
    })
  }

  function header(column: Column) {
    if (!column.sortBy) return <PlainHeader key={column.label} {...column} />
    return (
      <SortHeader
        key={column.label}
        label={column.label}
        active={query.sortBy === column.sortBy}
        order={query.sortOrder}
        onSort={() => sort(column)}
      />
    )
  }

  function emptyText() {
    if (part.status !== 'ready') return <PartState part={part} />
    if (failed) {
      return t(
        'admin_stats_section_failed',
        'These statistics could not be loaded.'
      )
    }
    return query.search !== ''
      ? t('no_results_found', 'No results found')
      : t('admin_stats_nothing_yet', 'Nothing yet')
  }

  return (
    <div>
      {search && total > PAGE_SIZE ? (
        <ListToolbar
          search={
            <ListSearch
              value={searchInput.value}
              onChange={searchInput.onChange}
            />
          }
        />
      ) : null}
      <StatTable
        name={tableName({ part, columns, title })}
        loading={loading}
        head={columns.map(header)}
      >
        {page.rows.map((row, index) => (
          <tr key={index}>
            <Cells columns={columns} row={row} />
          </tr>
        ))}
        {page.rows.length === 0 ? (
          <EmptyRow colSpan={columns.length}>{emptyText()}</EmptyRow>
        ) : null}
      </StatTable>
      {total > PAGE_SIZE ? (
        <ListFooter
          id={id}
          total={page.total}
          page={page.page}
          totalPages={Math.ceil(page.total / query.limit)}
          onPageChange={next => change({ page: next })}
          pageSize={query.limit}
          disabled={loading}
          onPageSizeChange={limit => change({ limit })}
        />
      ) : null}
    </div>
  )
}

function ProviderRows({ providers, columns, title }: ProvidersTable) {
  const [provider, ...numbers] = columns
  return (
    <StatTable
      name={tableName({ providers, columns, title })}
      head={columns.map(column => (
        <PlainHeader key={column.label} {...column} />
      ))}
    >
      {providers.map(row => (
        <tr key={row.label}>
          <Cells columns={[provider]} row={row} />
          {row.part.status === 'ready' ? (
            <Cells columns={numbers} row={row.part.value} />
          ) : (
            <td colSpan={numbers.length}>
              <PartState part={row.part} />
            </td>
          )}
        </tr>
      ))}
    </StatTable>
  )
}

export function providerTable(
  t: T,
  { providers, columns }: ProvidersTable
): Table {
  return {
    providers,
    columns: [
      { label: t('provider', 'Provider'), render: row => row.label },
      ...columns,
    ],
  }
}

/** Rows of { key, count } */
export function countTable(
  t: T,
  {
    title,
    label,
    labelSort,
    ...table
  }: {
    part: Part | undefined
    list?: string
    title: string
    label: (row: any) => ReactNode
    // the field to sort the labels by, when it reads like the label
    labelSort?: string
  }
): Table {
  return {
    ...table,
    search: Boolean(labelSort),
    columns: [
      { label: title, render: label, sortBy: labelSort },
      countColumn(t),
    ],
  }
}

/** The last 30 days */
export function dayTable(
  t: T,
  { columns, ...table }: ListTable & { title: string }
): Table {
  return {
    ...table,
    columns: [
      {
        label: t('ai_assist_date_day', 'Day'),
        render: row => formatDay(row.day),
        sortBy: 'day',
        sortOrder: 'desc',
        className: 'admin-panel-cell-nowrap',
      },
      ...columns,
    ],
  }
}

export function UserLink({
  user,
}: {
  user: { userId: string; email?: string | null }
}) {
  const { t } = useTranslation()
  return user.email ? (
    <a href={`/admin/users/${user.userId}`}>{user.email}</a>
  ) : (
    <span className="admin-panel-muted">
      {t('deleted_user', 'Deleted user')}
    </span>
  )
}

/** The users with the highest numbers */
export function userTable({
  title,
  columns,
  ...table
}: ListTable & { title: string }): Table {
  return {
    ...table,
    search: true,
    columns: [
      {
        label: title,
        render: row => <UserLink user={row} />,
        sortBy: 'email',
      },
      ...columns,
    ],
  }
}
