import { useCallback, useContext, useEffect, useMemo, useState } from 'react'
import { ProjectContext } from '@/shared/context/project-context'
import type { SymbolEntry } from '../data/types'

export const PINNED_STORAGE_KEY = 'ol.symbol-palette.pinned'
export const RECENT_STORAGE_KEY = 'ol.symbol-palette.recent'
export const LEGACY_RECENT_STORAGE_KEY = 'symbol-palette-recent'
export const MAX_RECENT_SYMBOLS = 32
const PREFS_CHANGED_EVENT = 'symbol-palette:prefs-changed'

function safeReadArray(key: string): string[] | null {
  try {
    const raw = window.localStorage.getItem(key)
    if (!raw) return null
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return null
    return parsed.filter((item): item is string => typeof item === 'string')
  } catch {
    return null
  }
}

function safeWriteArray(key: string, values: readonly string[]): void {
  try {
    window.localStorage.setItem(key, JSON.stringify(values))
  } catch {
    // Ignore storage quota or restricted-mode errors
  }
}

export function loadPinnedIds(): string[] {
  return safeReadArray(PINNED_STORAGE_KEY) ?? []
}

export function loadRecentIds(symbols?: readonly SymbolEntry[]): string[] {
  const direct = safeReadArray(RECENT_STORAGE_KEY)
  if (direct !== null) {
    return direct
  }

  // Seamless migration from starter `symbol-palette-recent` (which stored `\cmd` strings)
  const legacy = safeReadArray(LEGACY_RECENT_STORAGE_KEY)
  if (legacy && symbols && symbols.length > 0) {
    const cmdToId = new Map<string, string>()
    for (const s of symbols) {
      if (!cmdToId.has(s.cmd)) {
        cmdToId.set(s.cmd, s.id)
      }
    }
    return legacy
      .map(cmd => cmdToId.get(cmd))
      .filter((id): id is string => Boolean(id))
      .slice(0, MAX_RECENT_SYMBOLS)
  }

  return []
}

export function togglePinnedId(
  current: readonly string[],
  id: string
): string[] {
  const next = current.includes(id)
    ? current.filter(item => item !== id)
    : [id, ...current]
  safeWriteArray(PINNED_STORAGE_KEY, next)
  return next
}

export function recordRecentId(
  current: readonly string[],
  id: string
): string[] {
  const next = [id, ...current.filter(item => item !== id)].slice(
    0,
    MAX_RECENT_SYMBOLS
  )
  safeWriteArray(RECENT_STORAGE_KEY, next)
  return next
}

function resolveIds(
  ids: readonly string[],
  byId: ReadonlyMap<string, SymbolEntry>
): SymbolEntry[] {
  const result: SymbolEntry[] = []
  for (const id of ids) {
    const entry = byId.get(id)
    if (entry) result.push(entry)
  }
  return result
}

/**
 * Manages user `Pinned` and `Recent` (capped at 32) preferences in `localStorage`
 * and keeps multiple surfaces (drawer + quick picker) synchronized.
 */
export function useSymbolPrefs(symbols: readonly SymbolEntry[]) {
  const projectId = useContext(ProjectContext)?.projectId
  const encodeId = useCallback((id: string) => {
    if (!id.startsWith('custom:')) return id
    return projectId ? `project:${encodeURIComponent(projectId)}:${id}` : null
  }, [projectId])
  const visibleIds = useCallback((ids: readonly string[]) => {
    const prefix = projectId ? `project:${encodeURIComponent(projectId)}:` : null
    return ids.flatMap(id => {
      if (id.startsWith('project:')) {
        return prefix && id.startsWith(prefix) ? [id.slice(prefix.length)] : []
      }
      // Old unscoped custom IDs cannot safely be attributed to a project.
      return id.startsWith('custom:') ? [] : [id]
    })
  }, [projectId])
  const byId = useMemo(() => {
    const map = new Map<string, SymbolEntry>()
    for (const s of symbols) {
      map.set(s.id, s)
    }
    return map
  }, [symbols])

  const [pinnedIds, setPinnedIds] = useState<string[]>(() => loadPinnedIds())
  const [recentIds, setRecentIds] = useState<string[]>(() =>
    loadRecentIds(symbols)
  )

  // Re-sync legacy recent IDs once async catalog arrives
  useEffect(() => {
    if (symbols.length > 0) {
      setRecentIds(loadRecentIds(symbols))
      setPinnedIds(loadPinnedIds())
    }
  }, [symbols])

  useEffect(() => {
    const sync = () => {
      setPinnedIds(loadPinnedIds())
      setRecentIds(loadRecentIds(symbols))
    }
    window.addEventListener(PREFS_CHANGED_EVENT, sync)
    return () => window.removeEventListener(PREFS_CHANGED_EVENT, sync)
  }, [symbols])

  const visiblePinnedIds = useMemo(() => visibleIds(pinnedIds), [visibleIds, pinnedIds])
  const visibleRecentIds = useMemo(() => visibleIds(recentIds).slice(0, MAX_RECENT_SYMBOLS), [visibleIds, recentIds])
  const pinnedSet = useMemo(() => new Set(visiblePinnedIds), [visiblePinnedIds])

  const isPinned = useCallback(
    (id: string) => pinnedSet.has(id),
    [pinnedSet]
  )

  const togglePin = useCallback((id: string) => {
    const storedId = encodeId(id)
    if (!storedId) return
    const next = togglePinnedId(loadPinnedIds(), storedId)
    setPinnedIds(next)
    window.dispatchEvent(new Event(PREFS_CHANGED_EVENT))
  }, [encodeId])

  const recordRecent = useCallback(
    (id: string) => {
      const storedId = encodeId(id)
      if (!storedId) return
      const current = safeReadArray(RECENT_STORAGE_KEY) ?? loadRecentIds(symbols)
      const prefix = projectId ? `project:${encodeURIComponent(projectId)}:` : null
      const belongsToScope = (item: string) =>
        storedId.startsWith('project:')
          ? Boolean(prefix && item.startsWith(prefix))
          : !item.startsWith('project:')
      let count = 0
      const next = [storedId, ...current.filter(item => item !== storedId)].filter(item => {
        if (!belongsToScope(item)) return true
        return ++count <= MAX_RECENT_SYMBOLS
      })
      safeWriteArray(RECENT_STORAGE_KEY, next)
      setRecentIds(next)
      window.dispatchEvent(new Event(PREFS_CHANGED_EVENT))
    },
    [symbols, encodeId, projectId]
  )

  const clearRecent = useCallback(() => {
    const prefix = projectId ? `project:${encodeURIComponent(projectId)}:` : null
    const remaining = (safeReadArray(RECENT_STORAGE_KEY) ?? []).filter(
      id => id.startsWith('project:') && !(prefix && id.startsWith(prefix))
    )
    safeWriteArray(RECENT_STORAGE_KEY, remaining)
    setRecentIds(remaining)
    window.dispatchEvent(new Event(PREFS_CHANGED_EVENT))
  }, [projectId])

  const pinnedSymbols = useMemo(
    () => resolveIds(visiblePinnedIds, byId),
    [visiblePinnedIds, byId]
  )
  const recentSymbols = useMemo(
    () => resolveIds(visibleRecentIds, byId),
    [visibleRecentIds, byId]
  )

  return {
    pinnedIds: visiblePinnedIds,
    recentIds: visibleRecentIds,
    pinnedSymbols,
    recentSymbols,
    isPinned,
    togglePin,
    recordRecent,
    clearRecent,
  }
}
