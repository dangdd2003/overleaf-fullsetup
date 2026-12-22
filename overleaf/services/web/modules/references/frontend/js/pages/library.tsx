import '@/utils/meta'
import '@/utils/webpack-public-path'
import '@/infrastructure/error-reporter'
import '@/i18n'
import { createRoot } from 'react-dom/client'
import getMeta from '@/utils/meta'
import LibraryRoot from '../library/library-root'

const element = document.getElementById('library-root')
if (element) {
  const trashed = getMeta('ol-libraryView') === 'trashed'
  createRoot(element).render(<LibraryRoot trashed={trashed} />)
}
