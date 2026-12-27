import { useCallback, useEffect, useRef, useState } from 'react'
import { getJSON } from '@/infrastructure/fetch-json'
import type {
  ProviderStatus,
  ReferencesProvider,
  SyncOverview,
} from '../../../types'
import { libraryApi } from '../library/api'
import { getReferencesAccess } from './references-access'

const POLL_MS = 3000

export type ProviderAccount = ReturnType<typeof useProviderStatus>

/** Whether only linking the account again helps. */
export const needsRelink = (status: ProviderStatus | null) =>
  status?.state === 'relink' || status?.state === 'no_library_access'

/**
 * How a linked account is doing, read each time its window opens. The server
 * keeps the provider's answer, so this seldom makes a request to the provider;
 * the Library sync is read from our own database.
 */
export function useProviderStatus(provider: ReferencesProvider, open: boolean) {
  const access = getReferencesAccess()
  const [linked, setLinked] = useState(() => Boolean(access?.linked[provider]))
  const [status, setStatus] = useState<ProviderStatus | null>(null)
  const [sync, setSync] = useState<SyncOverview | null>(null)
  const [loading, setLoading] = useState(false)
  const latest = useRef(0)
  const librarySync = Boolean(access?.librarySync)

  const readSync = useCallback(() => {
    if (librarySync) libraryApi.syncOverview().then(setSync, () => {})
  }, [librarySync])

  const read = useCallback(
    async (force = false) => {
      const request = ++latest.current
      setLoading(true)
      readSync()
      let result: ProviderStatus
      try {
        result = await getJSON<ProviderStatus>(
          `/references/${provider}/status${force ? '?force=true' : ''}`
        )
      } catch {
        result = { linked: true, state: 'provider_error' }
      }
      if (request !== latest.current) return
      setStatus(result)
      setLinked(result.linked)
      setLoading(false)
    },
    [provider, readSync]
  )

  useEffect(() => {
    if (open) read()
  }, [open, read])

  // Linking happens in another tab
  const settled = linked && status?.state === 'ok'
  useEffect(() => {
    if (!open || settled) return
    const onVisible = () => {
      if (document.visibilityState === 'visible') read()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => document.removeEventListener('visibilitychange', onVisible)
  }, [open, settled, read])

  const syncing = Boolean(sync?.running)
  useEffect(() => {
    if (!open || !syncing) return
    const timer = window.setInterval(readSync, POLL_MS)
    return () => window.clearInterval(timer)
  }, [open, syncing, readSync])

  return {
    linked,
    status,
    sync,
    loading,
    refresh: () => read(true),
    syncNow: () => libraryApi.startSync(true).then(readSync, readSync),
    setUnlinked: () => {
      latest.current++
      setLinked(false)
      setStatus(null)
    },
  }
}
