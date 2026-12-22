import { useCallback, useEffect, useState } from 'react'
import getMeta from '@/utils/meta'
import { debugConsole } from '@/utils/debugging'
import type { SyncOverview } from '../../../types'
import { libraryApi, LibraryList } from './api'

const SYNC_POLL_MS = 3000

/**
 * The Library's entries and the state of its sync. Opening the page syncs when
 * the last sync is old enough, and the entries are read again when one ends.
 */
export function useLibrary(trashed: boolean) {
  const canSync = Boolean(
    getMeta('ol-ExposedSettings').references?.librarySync && !trashed
  )
  const [list, setList] = useState<LibraryList | null>(null)
  const [failed, setFailed] = useState(false)
  const [sync, setSync] = useState<SyncOverview | null>(null)
  // Goes up to watch a sync that was just started
  const [watch, setWatch] = useState(0)

  const reload = useCallback(async () => {
    try {
      setList(await libraryApi.list(trashed))
      setFailed(false)
    } catch (error) {
      debugConsole.error(error)
      setFailed(true)
    }
  }, [trashed])

  useEffect(() => {
    reload()
  }, [reload])

  useEffect(() => {
    if (!canSync) return
    let timer: number | undefined
    let stopped = false
    let wasRunning = false
    const poll = async () => {
      const overview = await libraryApi.syncOverview()
      if (stopped) return
      setSync(overview)
      if (overview.running) {
        wasRunning = true
        timer = window.setTimeout(
          () => poll().catch(debugConsole.error),
          SYNC_POLL_MS
        )
      } else if (wasRunning || watch > 0) {
        reload()
      }
    }
    const start: Promise<unknown> =
      watch === 0 ? libraryApi.startSync(false) : Promise.resolve()
    start.then(poll).catch(debugConsole.error)
    return () => {
      stopped = true
      window.clearTimeout(timer)
    }
  }, [canSync, reload, watch])

  const watchSync = useCallback(() => setWatch(count => count + 1), [])

  return { list, failed, sync, canSync, reload, watchSync }
}
