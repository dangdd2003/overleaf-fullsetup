import { TFunction } from 'i18next'
import getMeta from '@/utils/meta'
import type { TrashPageTab } from '@/features/project-list/components/trash/trash-page-tabs'
import { libraryApi } from '../library/api'

export default function referencesTrashTab(t: TFunction): TrashPageTab | null {
  if (!getMeta('ol-ExposedSettings')?.references?.library) {
    return null
  }
  return {
    key: 'references',
    label: t('references'),
    href: '/library/trashed',
    getCount: libraryApi.trashedCount,
  }
}
