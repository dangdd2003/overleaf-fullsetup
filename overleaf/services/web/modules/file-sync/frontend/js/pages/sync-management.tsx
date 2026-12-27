import { renderInReactLayout } from '@/react'
import '@/utils/meta'
import '@/utils/webpack-public-path'
import '@/infrastructure/error-reporter'
import '@/i18n'
import SyncManagementPage from '../components/manage/sync-management-page'

renderInReactLayout('sync-management-container', () => <SyncManagementPage />)
