import { useTranslation } from 'react-i18next'
import FileTreeModalCreateFileMode from '@/features/file-tree/components/file-tree-create/file-tree-modal-create-file-mode'
import FileTreeCreateNameProvider from '@/features/file-tree/contexts/file-tree-create-name'
import { useFileTreeActionable } from '@/features/file-tree/contexts/file-tree-actionable'
import { getReferencesAccess } from '../providers/references-access'
import ProviderCreateFile from '../providers/create-file-pane'
import type { ReferencesAccess, ReferencesProvider } from '../../../types'

// Shown once the account is linked; linking is done in Account Settings
function canImport(
  access: ReferencesAccess | undefined,
  provider: ReferencesProvider
) {
  return Boolean(
    access?.linkedBibFiles && access.providers[provider] && access.linked[provider]
  )
}

export function CreateFileMode() {
  const { t } = useTranslation()
  const access = getReferencesAccess()

  return (
    <>
      {canImport(access, 'zotero') && (
        <FileTreeModalCreateFileMode
          mode="zotero"
          icon="book_5"
          label={t('from_provider', { provider: 'Zotero' })}
        />
      )}
      {canImport(access, 'mendeley') && (
        <FileTreeModalCreateFileMode
          mode="mendeley"
          icon="book_5"
          label={t('from_provider', { provider: 'Mendeley' })}
        />
      )}
    </>
  )
}

export function CreateFilePane() {
  const { newFileCreateMode } = useFileTreeActionable()
  const access = getReferencesAccess()

  const provider: ReferencesProvider | undefined =
    newFileCreateMode === 'zotero' || newFileCreateMode === 'mendeley'
      ? newFileCreateMode
      : undefined

  if (!provider || !canImport(access, provider)) {
    return null
  }

  return (
    <FileTreeCreateNameProvider initialName="references.bib">
      <ProviderCreateFile provider={provider} />
    </FileTreeCreateNameProvider>
  )
}
