import { Trans, useTranslation } from 'react-i18next'
import type { GlobalToastGeneratorEntry } from '@/features/ide-react/components/global-toasts'
import type { ReferencesProvider } from '../../../types'
import { PROVIDER_NAMES } from '../library/providers'

type ToastParams = {
  filePath?: string
  provider?: ReferencesProvider
  count?: number
}

function AddedFromLibrary({ filePath }: ToastParams) {
  return (
    <Trans
      i18nKey="a_new_reference_was_added_to_file_from_library"
      values={{ filePath }}
      components={[<code key="path" />]}
    />
  )
}

function AddedFromProvider({ filePath, provider }: ToastParams) {
  return (
    <Trans
      i18nKey="a_new_reference_was_added_to_file_from_provider"
      values={{ filePath, provider: provider && PROVIDER_NAMES[provider] }}
      components={[<code key="path" />]}
    />
  )
}

function SeveralAdded({ filePath, count }: ToastParams) {
  return (
    <Trans
      i18nKey="references_were_added_to_file"
      values={{ filePath, count }}
      components={[<code key="path" />]}
    />
  )
}

function NotSaved() {
  const { t } = useTranslation()
  return <span>{t('could_not_save_reference_to_bib_file')}</span>
}

function NotSavedForbidden() {
  const { t } = useTranslation()
  return <span>{t('could_not_save_reference_to_bib_file_forbidden')}</span>
}

const toastGenerators: GlobalToastGeneratorEntry[] = [
  {
    key: 'reference-added-library',
    generator: (params: ToastParams) => ({
      content: <AddedFromLibrary {...params} />,
      type: 'success',
      autoHide: true,
      delay: 5000,
    }),
  },
  {
    key: 'reference-added-provider',
    generator: (params: ToastParams) => ({
      content: <AddedFromProvider {...params} />,
      type: 'success',
      autoHide: true,
      delay: 5000,
    }),
  },
  {
    key: 'references-added',
    generator: (params: ToastParams) => ({
      content: <SeveralAdded {...params} />,
      type: 'success',
      autoHide: true,
      delay: 5000,
    }),
  },
  {
    key: 'reference-not-saved',
    generator: () => ({ content: <NotSaved />, type: 'error', autoHide: true, delay: 8000 }),
  },
  {
    key: 'reference-not-saved-forbidden',
    generator: () => ({
      content: <NotSavedForbidden />,
      type: 'error',
      autoHide: true,
      delay: 8000,
    }),
  },
]

export default toastGenerators
