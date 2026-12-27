import { renderInReactLayout } from '@/react'
import '@/utils/meta'
import '@/utils/webpack-public-path'
import '@/infrastructure/error-reporter'
import '@/i18n'
import TemplateManagementPage from '../components/manage/template-management-page'

renderInReactLayout('template-management-container', () => (
  <TemplateManagementPage />
))
