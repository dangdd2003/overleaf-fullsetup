import { FC, useMemo } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import Notification from '@/shared/components/notification'
import OLFormCheckbox from '@/shared/components/ol/ol-form-checkbox'
import { formatTime, relativeDate } from '@/features/utils/format-date'
import type {
  ProviderLibrary,
  ReferencesProvider,
  SyncedLibrary,
  SyncError,
} from '../../../types'
import { PROVIDER_NAMES } from './providers'

/** Ticked collections; null is the whole library, undefined not synced. */
export type Ticked = Set<string> | null | undefined

export const SyncErrorNotice: FC<{
  provider: ReferencesProvider
  error: SyncError
}> = ({ provider, error }) => {
  const { t } = useTranslation()
  if (error === 'library_full') {
    return <Notification type="error" content={t('library_sync_select_fewer')} />
  }
  if (error === 'relink') {
    const link = [
      // eslint-disable-next-line jsx-a11y/anchor-has-content
      <a key="link" href={`/auth/${provider}/oauth`} />,
    ]
    return (
      <Notification
        type="error"
        content={
          provider === 'zotero' ? (
            <Trans i18nKey="zotero_sync_lost_access" components={link} />
          ) : (
            <Trans i18nKey="mendeley_sync_lost_access" components={link} />
          )
        }
      />
    )
  }
  return (
    <Notification
      type="error"
      content={t('library_sync_provider_error', {
        provider: PROVIDER_NAMES[provider],
      })}
    />
  )
}

/** One library of an account, with its collections as a tree to tick. */
export const LibraryPicker: FC<{
  provider: ReferencesProvider
  library: ProviderLibrary
  synced: SyncedLibrary | undefined
  ticked: Ticked
  onChange: (ticked: Ticked) => void
}> = ({ provider, library, synced, ticked, onChange }) => {
  const { t } = useTranslation()
  const whole = ticked === null
  const id = `library-sync-${provider}-${library.libraryId}`

  const byParent = useMemo(() => {
    const ids = new Set(library.collections.map(collection => collection.id))
    const result = new Map<string, ProviderLibrary['collections']>()
    for (const collection of library.collections) {
      const { parentId } = collection
      const parent = parentId && ids.has(parentId) ? parentId : ''
      result.set(parent, [...(result.get(parent) ?? []), collection])
    }
    return result
  }, [library])

  const toggle = (collectionId: string, checked: boolean) => {
    const next = new Set(ticked ?? [])
    if (checked) next.add(collectionId)
    else next.delete(collectionId)
    onChange(next)
  }

  const tree = (parent: string) => (
    <ul className="list-unstyled library-sync-collections">
      {(byParent.get(parent) ?? []).map(collection => (
        <li key={collection.id}>
          <OLFormCheckbox
            id={`${id}-${collection.id}`}
            label={collection.name}
            checked={whole || Boolean(ticked?.has(collection.id))}
            disabled={whole}
            onChange={event => toggle(collection.id, event.target.checked)}
          />
          {byParent.has(collection.id) && tree(collection.id)}
        </li>
      ))}
    </ul>
  )

  return (
    <fieldset className="library-sync-library">
      <legend className="h6">
        {library.libraryType === 'user' ? t('personal_library') : library.name}
      </legend>
      {synced?.error && (
        <SyncErrorNotice provider={provider} error={synced.error} />
      )}
      <OLFormCheckbox
        id={id}
        label={t('whole_library')}
        checked={whole}
        onChange={event => onChange(event.target.checked ? null : undefined)}
      />
      {tree('')}
      {synced?.lastSyncedAt && (
        <p className="small">
          {t('last_synced')} {formatTime(synced.lastSyncedAt)} (
          {relativeDate(synced.lastSyncedAt)})
        </p>
      )}
    </fieldset>
  )
}
