import { useEffect, useState } from 'react'
import { getJSON } from '@/infrastructure/fetch-json'
import type { SortOrder } from '@/shared/components/admin-panel'
import { type Part, STATS_URL } from './use-admin-stats'

// The rows of each list that come with their section
export const PAGE_SIZE = 10

type Page = {
  rows: any[]
  total: number
  page: number
}

type Query = {
  search: string
  sortBy?: string
  sortOrder: SortOrder
  page: number
  limit: number
}

const NO_ROWS: Page = { rows: [], total: 0, page: 1 }
const FIRST_PAGE: Query = {
  search: '',
  sortBy: undefined,
  sortOrder: 'desc',
  page: 1,
  limit: PAGE_SIZE,
}

/** A list of a section; the server searches, sorts and pages it */
export function useStatsTable(part: Part, list?: string) {
  const [query, setQuery] = useState(FIRST_PAGE)
  const [result, setResult] = useState<Page | null>(null)
  const [loading, setLoading] = useState(false)
  const [failed, setFailed] = useState(false)

  const ready = part.status === 'ready'
  const first: Page = ready ? (list ? part.value[list] : part.value) : NO_ROWS
  const params = new URLSearchParams(
    Object.entries({ list, ...query }).flatMap(([key, value]) =>
      value === undefined ? [] : [[key, String(value)]]
    )
  ).toString()
  // The first page is there already
  const url =
    !ready || (Object.keys(query) as Array<keyof Query>).every(
      key => query[key] === FIRST_PAGE[key]
    )
      ? null
      : `${STATS_URL}/${part.section}/table/${part.name}?${params}`

  // part.at: new numbers need the page to be read again
  useEffect(() => {
    setFailed(false)
    if (!url) {
      setResult(null)
      setLoading(false)
      return
    }
    const controller = new AbortController()
    setLoading(true)
    getJSON<Page>(url, { signal: controller.signal })
      .then(setResult)
      .catch(() => {
        if (controller.signal.aborted) return
        setResult(NO_ROWS)
        setFailed(true)
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
    return () => controller.abort()
  }, [url, part.at])

  return {
    page: (url && result) || first,
    // of the whole list, whatever is searched for
    total: first.total,
    loading,
    failed,
    query,
    /** Any change but a turn of the page goes back to the first page */
    change: (changes: Partial<Query>) =>
      setQuery(previous => ({ ...previous, page: 1, ...changes })),
  }
}
