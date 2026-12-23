import { useCallback, useEffect, useRef, useState } from 'react'
import { getJSON, postJSON } from '@/infrastructure/fetch-json'

export const STATS_URL = '/admin/users/api/stats'
const POLL_MS = 3000

export type Part = {
  section: string
  name: string
  status: 'ready' | 'working' | 'error'
  // when the value was worked out
  at?: string
  value?: any
}

type SectionResponse = {
  updatedAt: string | null
  updating: boolean
  nextRefreshAt: string | null
  parts: Record<string, Omit<Part, 'section' | 'name'>>
}

export type Section = Omit<SectionResponse, 'parts'> & {
  key: string
  parts: Record<string, Part>
  // from the click until the server has answered
  refreshing: boolean
  // the last request failed; the numbers are older ones
  failed: boolean
  refresh: () => void
}

type Request = (signal: AbortSignal) => Promise<SectionResponse>

/** Loads a section, and loads it again while the server works on it */
export function useStatsSection(key: string) {
  const [data, setData] = useState<SectionResponse | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const [failed, setFailed] = useState(false)
  const timer = useRef<number>()
  const controller = useRef<AbortController>()

  const read: Request = useCallback(
    signal =>
      // the server section asks every service, and is not a stored one
      getJSON(
        key === 'server' ? `${STATS_URL}/live` : `${STATS_URL}?section=${key}`,
        { signal }
      ),
    [key]
  )

  const load = useCallback(
    async (request: Request) => {
      window.clearTimeout(timer.current)
      controller.current?.abort()
      const { signal } = (controller.current = new AbortController())
      try {
        const response = await request(signal)
        if (signal.aborted) return
        setData(response)
        setFailed(false)
        if (response.updating) {
          timer.current = window.setTimeout(() => load(read), POLL_MS)
        }
      } catch {
        if (!signal.aborted) setFailed(true)
      }
      if (!signal.aborted) setRefreshing(false)
    },
    [read]
  )

  const reload = useCallback(() => {
    setFailed(false)
    load(read)
  }, [load, read])

  const refresh = useCallback(() => {
    setRefreshing(true)
    load(signal => postJSON(`${STATS_URL}/${key}/refresh`, { signal }))
  }, [load, key])

  useEffect(() => {
    load(read)
    return () => {
      controller.current?.abort()
      window.clearTimeout(timer.current)
    }
  }, [load, read])

  const section: Section | null = data && {
    ...data,
    key,
    parts: Object.fromEntries(
      Object.entries(data.parts).map(([name, part]) => [
        name,
        { ...part, section: key, name },
      ])
    ),
    refreshing,
    failed,
    refresh,
  }
  return { section, failed, reload }
}
