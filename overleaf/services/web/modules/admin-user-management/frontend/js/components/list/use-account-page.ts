import { useEffect, useState } from 'react'

// Page just the rows, without reloading other sections of the account tab.
export default function useAccountPage<T>(
  initialSize: number,
  load: (page: number, limit: number, signal: AbortSignal) => Promise<{
    rows: T[]
    total: number
  }>,
  revision = 0
) {
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(initialSize)
  const [rows, setRows] = useState<T[]>([])
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(true)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    setLoading(true)
    setFailed(false)
    load(page, pageSize, signal)
      .then(result => {
        if (signal.aborted) return
        const last = Math.max(1, Math.ceil(result.total / pageSize))
        if (page > last) {
          setPage(last)
          return
        }
        setRows(result.rows)
        setTotal(result.total)
        setLoading(false)
      })
      .catch(() => {
        if (signal.aborted) return
        setRows([])
        setFailed(true)
        setLoading(false)
      })
    return () => controller.abort()
  }, [load, page, pageSize, revision])

  const totalPages = Math.max(1, Math.ceil(total / pageSize))
  return {
    rows, loading, failed,
    footer: {
      page, pageSize, totalPages, disabled: loading,
      total,
      onPageChange: setPage,
      onPageSizeChange(size: number) {
        setPageSize(size)
        setPage(1)
      },
    },
  }
}
