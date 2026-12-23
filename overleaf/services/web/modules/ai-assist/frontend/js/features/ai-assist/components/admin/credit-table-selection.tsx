import { useCallback, useEffect, useRef, useState } from 'react'

// As in user management, the header checkbox only affects this page. The
// action bar operates on the full selection, including rows on earlier pages.
export function useCreditTableSelection<T>(visible: T[], getId: (row: T) => string) {
  const [selected, setSelected] = useState(() => new Map<string, T>())
  const headerRef = useRef<HTMLInputElement>(null)
  const selectedOnPage = visible.filter(row => selected.has(getId(row))).length
  const allVisible = visible.length > 0 && selectedOnPage === visible.length
  useEffect(() => {
    if (headerRef.current) {
      headerRef.current.indeterminate = selectedOnPage > 0 && !allVisible
    }
  })

  function toggle(row: T) {
    setSelected(previous => {
      const next = new Map(previous)
      const id = getId(row)
      if (next.has(id)) next.delete(id)
      else next.set(id, row)
      return next
    })
  }

  function togglePage() {
    setSelected(previous => {
      const next = new Map(previous)
      const deselect = visible.every(row => previous.has(getId(row)))
      for (const row of visible) {
        if (deselect) next.delete(getId(row))
        else next.set(getId(row), row)
      }
      return next
    })
  }

  const clear = useCallback(() => setSelected(previous => previous.size ? new Map() : previous), [])
  const remove = useCallback((ids: string[]) => {
    setSelected(previous => {
      const next = new Map(previous)
      for (const id of ids) next.delete(id)
      return next
    })
  }, [])

  return { selected, toggle, togglePage, allVisible, headerRef, clear, remove }
}
