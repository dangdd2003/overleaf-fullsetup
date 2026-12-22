import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import MaterialIcon from '@/shared/components/material-icon'
import OLSpinner from '@/shared/components/ol/ol-spinner'
import {
  ActionIcon,
  AdminTable,
  EmptyRow,
  useCompactTable,
  FilterHeader,
  type FilterOption,
  RowActions,
} from '@/shared/components/admin-panel'
import { hydrateItem } from '../../api/client'
import { errorMessage, detailsRefetchFailureMessage } from '../../api/errors'
import type {
  ItemRow,
  SyncBlock,
  SyncDetailStatus,
  SyncFilter,
} from '../../api/types'
import { DETAIL_STATUS_KEYS, DetailStatusBadge } from '../shared/sync-status'
import type { Flash } from '../shared/flash'
import TimeAgo from '../shared/time-ago'
import { itemPageUrl } from './tab-urls'
import { parseSyncFilter, SYNC_FILTERS } from './items-toolbar'

const COLUMN_COUNT = 6

type ItemTableProps = {
  caption: string
  items: ItemRow[]
  sync: SyncFilter
  onSyncChange(value: SyncFilter): void
  isLoading: boolean
  emptyText: string
  onFlash(flash: Flash): void
  onSynced(id: string, sync: SyncBlock): void
}

// Renders only the table. The caller wraps it in a card, so the table has no
// container padding. Refetch refreshes the upstream details of one template.
export default function ItemTable({
  caption,
  items,
  sync,
  onSyncChange,
  isLoading,
  emptyText,
  onFlash,
  onSynced,
}: ItemTableProps) {
  const { t } = useTranslation()
  const compact = useCompactTable()
  const [busyId, setBusyId] = useState<string | null>(null)
  const dimmed = isLoading && items.length > 0

  const syncOptions: FilterOption[] = SYNC_FILTERS.map(option => ({
    value: option,
    label:
      option === 'all'
        ? t('template_gallery_admin_filter_all')
        : t(DETAIL_STATUS_KEYS[option as SyncDetailStatus]),
  }))

  function changeSync(value: string) {
    const next = parseSyncFilter(value)
    if (next !== undefined) onSyncChange(next)
  }

  async function refetch(item: ItemRow) {
    setBusyId(item.id)
    try {
      const result = await hydrateItem(item.id)
      onSynced(item.id, result.sync)
      if (result.status === 'ok') {
        onFlash({
          type: 'success',
          content: t('template_gallery_admin_details_refetched'),
        })
      } else {
        onFlash({
          type: 'error',
          content: detailsRefetchFailureMessage(t, result),
        })
      }
    } catch (err) {
      onFlash({ type: 'error', content: errorMessage(t, err) })
    } finally {
      setBusyId(null)
    }
  }

  function statusBadge(item: ItemRow) {
    return (
      <DetailStatusBadge
        status={item.sync.detailStatus}
        title={item.sync.detailStatus === 'failed' ? (item.sync.lastError ?? undefined) : undefined}
      />
    )
  }

  const statusFilter = (
    <FilterHeader
      inline={compact}
      id="template-gallery-items-sync-filter"
      title={t('template_gallery_admin_filter_sync')}
      options={syncOptions}
      value={sync}
      onChange={changeSync}
    />
  )

  return (
    <AdminTable label={caption} loading={dimmed}>
      <thead>
        <tr>
          <th scope="col">
            {t('template_gallery_admin_col_title')}
            {compact && <div>{statusFilter}</div>}
          </th>
          {!compact && statusFilter}
          <th scope="col" className="d-none d-lg-table-cell">
            {t('template_gallery_admin_col_last_synced')}
          </th>
          <th scope="col" className="d-none d-xl-table-cell">
            {t('template_gallery_admin_col_upstream')}
          </th>
          <th scope="col" className="d-none d-xl-table-cell">
            {t('template_gallery_admin_col_gallery')}
          </th>
          <th scope="col" className="admin-panel-cell-actions">
            {t('template_gallery_admin_col_actions')}
          </th>
        </tr>
      </thead>
      <tbody>
        {items.length === 0 ? (
          <EmptyRow colSpan={COLUMN_COUNT}>
            {isLoading ? (
              <>
                <OLSpinner />
                <span className="visually-hidden">{t('loading')}</span>
              </>
            ) : (
              emptyText
            )}
          </EmptyRow>
        ) : (
          items.map(item => (
            <tr key={item.id}>
              <td className="admin-panel-cell-user admin-panel-mobile-identity">
                <div className="admin-panel-primary admin-panel-cell-break">
                  <a href={itemPageUrl(item.id)}>{item.title || item.slug}</a>
                </div>
                {item.title ? (
                  <div className="admin-panel-secondary admin-panel-cell-break">
                    {item.slug}
                  </div>
                ) : null}
                <div className="admin-panel-secondary d-lg-none">
                  {t('template_gallery_admin_col_last_synced')}: <TimeAgo value={item.sync.hydratedAt} />
                </div>
                <div className="admin-panel-secondary d-xl-none">
                  <a href={item.upstreamUrl} target="_blank" rel="noopener noreferrer">overleaf.com</a>
                  {' · '}<a href={item.galleryUrl}>{t('view')}</a>
                </div>
                {compact && <div>{statusBadge(item)}</div>}
              </td>
              {!compact && <td>{statusBadge(item)}</td>}
              <td className="d-none d-lg-table-cell">
                <TimeAgo value={item.sync.hydratedAt} />
              </td>
              <td className="d-none d-xl-table-cell">
                <a
                  href={item.upstreamUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  overleaf.com
                  <MaterialIcon type="open_in_new" className="ms-1" />
                </a>
              </td>
              <td className="d-none d-xl-table-cell">
                <a href={item.galleryUrl}>{t('view')}</a>
              </td>
              <td className="admin-panel-cell-actions">
                <RowActions>
                  <ActionIcon
                    id={`template-gallery-item-refetch-${item.id}`}
                    icon="refresh"
                    label={t('template_gallery_admin_refetch')}
                    loading={busyId === item.id}
                    disabled={item.sync.detailStatus === 'syncing' || busyId !== null}
                    onClick={() => refetch(item)}
                  />
                </RowActions>
              </td>
            </tr>
          ))
        )}
      </tbody>
    </AdminTable>
  )
}
