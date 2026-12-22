import '../../stylesheets/ai-assist.scss'
import { renderInReactLayout } from '@/react'
import '@/utils/meta'
import '@/utils/webpack-public-path'
import '@/infrastructure/error-reporter'
import '@/i18n'
import AiAdminPage from '../features/ai-assist/components/admin/ai-admin-page'

renderInReactLayout('ai-assist-admin-container', () => <AiAdminPage />)
