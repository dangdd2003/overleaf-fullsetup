import { useTranslation } from 'react-i18next'
import type { GlobalToastGeneratorEntry } from '@/features/ide-react/components/global-toasts'

function NotFound({ name }: { name: string }) {
  const { t } = useTranslation()
  return <span>{t('definition_not_found', { name })}</span>
}

function Failed() {
  const { t } = useTranslation()
  return <span>{t('generic_something_went_wrong')}</span>
}

const toastGenerators: GlobalToastGeneratorEntry[] = [
  {
    key: 'cross-references:not-found',
    generator: ({ name }) => ({
      content: <NotFound name={name} />,
      type: 'warning',
      autoHide: true,
      delay: 4000,
      isDismissible: true,
    }),
  },
  {
    key: 'cross-references:failed',
    generator: () => ({
      content: <Failed />,
      type: 'error',
      autoHide: true,
      delay: 4000,
      isDismissible: true,
    }),
  },
]

export default toastGenerators

export const showNotFound = (name: string) =>
  window.dispatchEvent(
    new CustomEvent('ide:show-toast', {
      detail: { key: 'cross-references:not-found', name },
    })
  )

export const showFailed = () =>
  window.dispatchEvent(
    new CustomEvent('ide:show-toast', {
      detail: { key: 'cross-references:failed' },
    })
  )
