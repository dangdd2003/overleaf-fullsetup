import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { FetchError } from '@/infrastructure/fetch-json'
import Notification from '@/shared/components/notification'
import OLButton from '@/shared/components/ol/ol-button'
import OLSpinner from '@/shared/components/ol/ol-spinner'
import {
  OLModal,
  OLModalBody,
  OLModalFooter,
  OLModalHeader,
  OLModalTitle,
} from '@/shared/components/ol/ol-modal'
import getMeta from '@/utils/meta'
import type {
  ProviderLibrary,
  ReferencesProvider,
  SyncedLibrary,
} from '../../../types'
import { libraryApi } from './api'
import { libraryErrorMessage } from './errors'
import { PROVIDERS } from './providers'
import { LibraryPicker, SyncErrorNotice, Ticked } from './sync-library-picker'

const libraryKey = ({
  libraryType,
  libraryId,
}: Pick<ProviderLibrary, 'libraryType' | 'libraryId'>) =>
  `${libraryType}:${libraryId}`

type ProviderState = {
  libraries: ProviderLibrary[]
  synced: Map<string, SyncedLibrary>
  ticked: Record<string, Ticked>
}

/** What saveProviderSync takes: only libraries with something ticked. */
function selectionOf({ libraries, ticked }: ProviderState) {
  return libraries.flatMap(library => {
    const ids = ticked[libraryKey(library)]
    if (ids === undefined || ids?.size === 0) return []
    return [
      {
        libraryType: library.libraryType,
        libraryId: library.libraryId,
        // Empty for the whole library
        collections: library.collections
          .filter(({ id }) => ids?.has(id))
          .map(({ id, name }) => ({ id, name })),
      },
    ]
  })
}

async function loadProvider(
  provider: ReferencesProvider
): Promise<ProviderState> {
  const [overview, { libraries }] = await Promise.all([
    libraryApi.syncOverview(),
    libraryApi.providerLibraries(provider),
  ])
  const synced = new Map<string, SyncedLibrary>()
  const ticked: Record<string, Ticked> = {}
  for (const library of overview.providers[provider]?.libraries ?? []) {
    const { collections } = library
    synced.set(libraryKey(library), library)
    ticked[libraryKey(library)] = collections.length
      ? new Set(collections.map(({ id }) => id))
      : null
  }
  return { libraries, synced, ticked }
}

export default function SyncSettingsModal({
  onHide,
  onStarted,
}: {
  onHide: () => void
  onStarted: () => void
}) {
  const { t } = useTranslation()
  const references = getMeta('ol-ExposedSettings').references
  const [states, setStates] = useState<
    Partial<Record<ReferencesProvider, ProviderState | 'relink' | 'failed'>>
  >({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let current = true
    for (const provider of PROVIDERS) {
      if (!references?.linked[provider] || !references.providers[provider]) {
        continue
      }
      loadProvider(provider)
        .catch(err =>
          err instanceof FetchError && err.data?.error === 'relink'
            ? ('relink' as const)
            : ('failed' as const)
        )
        .then(state => {
          if (current) {
            setStates(previous => ({ ...previous, [provider]: state }))
          }
        })
    }
    return () => {
      current = false
    }
  }, [references])

  const save = async () => {
    setBusy(true)
    setError(null)
    try {
      for (const provider of PROVIDERS) {
        const state = states[provider]
        if (typeof state !== 'object') continue
        // Saving a selection queues a sync of it
        await libraryApi.saveProviderSync(provider, selectionOf(state))
      }
      onStarted()
    } catch (err) {
      setError(libraryErrorMessage(err, t))
      setBusy(false)
    }
  }

  const contentOf = (provider: ReferencesProvider) => {
    const state = states[provider]
    if (!references?.linked[provider] || state === 'relink') {
      return (
        <>
          {state === 'relink' && (
            <SyncErrorNotice provider={provider} error="relink" />
          )}
          <OLButton variant="secondary" href={`/auth/${provider}/oauth`}>
            {provider === 'zotero'
              ? t('link_to_zotero')
              : t('link_to_mendeley')}
          </OLButton>
        </>
      )
    }
    if (state === 'failed') {
      return <SyncErrorNotice provider={provider} error="provider_error" />
    }
    if (!state) return <OLSpinner size="sm" />
    return (
      <>
        <p>{t('library_sync_choose_collections')}</p>
        {state.libraries.map(library => {
          const key = libraryKey(library)
          return (
            <LibraryPicker
              key={key}
              provider={provider}
              library={library}
              synced={state.synced.get(key)}
              ticked={state.ticked[key]}
              onChange={ticked =>
                setStates(previous => ({
                  ...previous,
                  [provider]: {
                    ...state,
                    ticked: { ...state.ticked, [key]: ticked },
                  },
                }))
              }
            />
          )
        })}
      </>
    )
  }

  const loaded = Object.values(states).some(state => typeof state === 'object')

  return (
    <OLModal themed show onHide={onHide} size="lg">
      <OLModalHeader>
        <OLModalTitle>{t('sync_settings')}</OLModalTitle>
      </OLModalHeader>
      <OLModalBody>
        {error && <Notification type="error" content={error} />}
        {PROVIDERS.filter(provider => references?.providers[provider]).map(
          provider => (
            <section key={provider} className="library-sync-provider">
              <h3 className="h5">
                {provider === 'zotero' ? t('zotero_sync') : t('mendeley_sync')}
              </h3>
              {contentOf(provider)}
            </section>
          )
        )}
      </OLModalBody>
      <OLModalFooter>
        <OLButton variant="secondary" onClick={onHide}>
          {t('cancel')}
        </OLButton>
        <OLButton
          variant="primary"
          onClick={save}
          disabled={busy || !loaded}
          isLoading={busy}
        >
          {t('sync_now')}
        </OLButton>
      </OLModalFooter>
    </OLModal>
  )
}
