import { useTranslation } from 'react-i18next'
import {
  ListSearch,
  ListToolbar,
} from '@/shared/components/admin-panel'
import type { SyncFilter } from '../../api/types'

const SYNC_FILTERS: readonly SyncFilter[] = [
  'all',
  'ok',
  'syncing',
  'queued',
  'failed',
  'removed',
]

// Only a known filter value is accepted from the filter menu
export function parseSyncFilter(value: string): SyncFilter | undefined {
  return SYNC_FILTERS.find(option => option === value)
}

export { SYNC_FILTERS }

type ItemsToolbarProps = {
  search: string
  onSearchChange(value: string): void
}

// The sync filter sits in the Sync status column header of the table
export default function ItemsToolbar({
  search,
  onSearchChange,
}: ItemsToolbarProps) {
  const { t } = useTranslation()

  return (
    <ListToolbar
      search={
        <ListSearch
          value={search}
          onChange={onSearchChange}
          placeholder={t('template_gallery_admin_search_placeholder')}
        />
      }
    />
  )
}
