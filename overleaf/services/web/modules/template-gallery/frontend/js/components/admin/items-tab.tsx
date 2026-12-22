import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import Notification from '@/shared/components/notification'
import OLButton from '@/shared/components/ol/ol-button'
import { ListFooter } from '@/shared/components/admin-panel'
import type { ItemRow, SyncBlock, SyncFilter } from '../../api/types'
import { useDebouncedValue } from '../../hooks/use-debounced-value'
import { useItems } from '../../hooks/use-items'
import { usePoll } from '../../hooks/use-poll'
import type { Flash } from '../shared/flash'
import ItemTable from './item-table'
import ItemsToolbar from './items-toolbar'

const SEARCH_DEBOUNCE_MS = 300

// While templates are waiting for or in the sync, the page is refreshed this often
const LIVE_POLL_MS = 5000

type ItemsTabProps = {
  initialSync?: SyncFilter
  onFlash(flash: Flash): void
}

export default function ItemsTab({
  initialSync = 'all',
  onFlash,
}: ItemsTabProps) {
  const { t } = useTranslation()
  const [pageSize, setPageSize] = useState(25)
  const [search, setSearch] = useState('')
  const [sync, setSync] = useState<SyncFilter>(initialSync)
  const query = useDebouncedValue(search.trim(), SEARCH_DEBOUNCE_MS)

  // The page is stored with the filters it belongs to, so a filter change
  // goes back to page 1 in the same render and sends a single request
  const filterKey = JSON.stringify([query, sync, pageSize])
  const [paging, setPaging] = useState({ key: filterKey, page: 1 })
  const page = paging.key === filterKey ? paging.page : 1
  const setPage = (next: number) => setPaging({ key: filterKey, page: next })

  const { data, error, isLoading, refresh, poll } = useItems({
    q: query || undefined,
    sync,
    page,
    pageSize,
  })

  // Sync blocks returned by a refetch replace the listed ones until the next
  // list response arrives
  const [synced, setSynced] = useState<Record<string, SyncBlock>>({})
  useEffect(() => {
    setSynced({})
  }, [data])

  const items: ItemRow[] = (data?.items ?? []).map(item =>
    synced[item.id] ? { ...item, sync: synced[item.id] } : item
  )

  const hasFilters = search !== '' || sync !== 'all'
  const live = items.some(
    item =>
      item.sync.detailStatus === 'syncing' ||
      item.sync.detailStatus === 'queued'
  )
  usePoll(poll, LIVE_POLL_MS, live || sync === 'syncing')

  function handleSynced(id: string, block: SyncBlock) {
    setSynced(current => ({ ...current, [id]: block }))
  }

  return (
    <>
      {error ? (
        <Notification
          type="error"
          className="mb-4"
          content={t('template_gallery_admin_load_failed')}
          action={
            <OLButton variant="secondary" size="sm" onClick={refresh}>
              {t('refresh')}
            </OLButton>
          }
        />
      ) : null}
      <ItemsToolbar search={search} onSearchChange={setSearch} />
      <ItemTable
        caption={t('template_gallery_admin_tab_templates')}
        items={items}
        sync={sync}
        onSyncChange={setSync}
        isLoading={isLoading}
        emptyText={
          hasFilters
            ? t('template_gallery_admin_empty_filtered')
            : t('template_gallery_admin_empty')
        }
        onFlash={onFlash}
        onSynced={handleSynced}
      />
      {data && data.total > 0 ? (
        <ListFooter
          id="template-gallery-items"
          disabled={isLoading}
          total={data.total}
          page={page}
          totalPages={data.totalPages}
          onPageChange={setPage}
          pageSize={pageSize}
          pageSizes={[10, 25, 50, 100]}
          onPageSizeChange={setPageSize}
        />
      ) : null}
    </>
  )
}
