import { ChangeEvent, FormEventHandler, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import OLFormGroup from '@/shared/components/ol/ol-form-group'
import OLFormLabel from '@/shared/components/ol/ol-form-label'
import OLForm from '@/shared/components/ol/ol-form'
import OLFormSelect from '@/shared/components/ol/ol-form-select'
import OLSpinner from '@/shared/components/ol/ol-spinner'
import FileTreeCreateNameInput from '@/features/file-tree/components/file-tree-create/file-tree-create-name-input'
import ErrorMessage from '@/features/file-tree/components/file-tree-create/error-message'
import { useFileTreeActionable } from '@/features/file-tree/contexts/file-tree-actionable'
import { useFileTreeCreateName } from '@/features/file-tree/contexts/file-tree-create-name'
import { useFileTreeCreateForm } from '@/features/file-tree/contexts/file-tree-create-form'
import * as eventTracking from '@/infrastructure/event-tracking'
import LibraryLoadError from './library-load-error'
import {
  providerLibraryKey,
  useProviderLibraries,
} from './use-provider-libraries'
import type { ReferencesProvider } from '../../../types'

export default function ProviderCreateFile({ provider }: { provider: ReferencesProvider }) {
  const { t } = useTranslation()
  const { name, validName } = useFileTreeCreateName()
  const { setValid } = useFileTreeCreateForm()
  const { finishCreatingLinkedFile, error, inFlight } = useFileTreeActionable()
  const libraries = useProviderLibraries(provider, true)

  const [libraryKey, setLibraryKey] = useState('')
  const [collectionId, setCollectionId] = useState('')
  const [format, setFormat] = useState<'bibtex' | 'biblatex'>('bibtex')

  const library = libraries.libraries.find(
    item => providerLibraryKey(item) === libraryKey
  )
  const hasLibrary = Boolean(library)

  useEffect(() => {
    setValid(validName && hasLibrary)
  }, [setValid, validName, hasLibrary])

  const handleSubmit: FormEventHandler = event => {
    event.preventDefault()
    if (!library) {
      return
    }
    eventTracking.sendMB('new-file-created', { method: provider, extension: 'bib' })
    const data: Record<string, string> = {}
    if (provider === 'zotero') {
      data.format = format
    }
    if (library.libraryType === 'group') {
      data.group_id = library.libraryId
    }
    if (collectionId) {
      data.collection_id = collectionId
    }
    finishCreatingLinkedFile({ name, provider, data })
  }

  if (libraries.loading) {
    return <OLSpinner size="sm" />
  }
  if (libraries.error) {
    return <LibraryLoadError provider={provider} error={libraries.error} />
  }

  return (
    <OLForm id="create-file" onSubmit={handleSubmit}>
      <OLFormGroup controlId="reference-library-select">
        <OLFormLabel>{t('library')}</OLFormLabel>
        <OLFormSelect
          value={libraryKey}
          onChange={(event: ChangeEvent<HTMLSelectElement>) => {
            setLibraryKey(event.target.value)
            setCollectionId('')
          }}
        >
          <option disabled value="">
            - {t('please_select')}
          </option>
          {libraries.libraries.map(item => (
            <option key={providerLibraryKey(item)} value={providerLibraryKey(item)}>
              {item.libraryType === 'user' ? t('personal_library') : item.name}
            </option>
          ))}
        </OLFormSelect>
      </OLFormGroup>

      {library && library.collections.length > 0 && (
        <OLFormGroup controlId="reference-collection-select">
          <OLFormLabel>{t('collection_or_folder')}</OLFormLabel>
          <OLFormSelect
            value={collectionId}
            onChange={(event: ChangeEvent<HTMLSelectElement>) =>
              setCollectionId(event.target.value)
            }
          >
            <option value="">{t('whole_library')}</option>
            {library.collections.map(collection => (
              <option key={collection.id} value={collection.id}>
                {collection.name}
              </option>
            ))}
          </OLFormSelect>
        </OLFormGroup>
      )}

      {provider === 'zotero' && (
        <OLFormGroup controlId="reference-format-select">
          <OLFormLabel>{t('format')}</OLFormLabel>
          <OLFormSelect
            value={format}
            onChange={(event: ChangeEvent<HTMLSelectElement>) =>
              setFormat(event.target.value as 'bibtex' | 'biblatex')
            }
          >
            <option value="bibtex">{t('bibtex')}</option>
            <option value="biblatex">{t('biblatex')}</option>
          </OLFormSelect>
        </OLFormGroup>
      )}

      <FileTreeCreateNameInput
        label={t('file_name')}
        placeholder="references.bib"
        error={error}
        inFlight={inFlight}
      />

      {error && <ErrorMessage error={error} />}
    </OLForm>
  )
}
