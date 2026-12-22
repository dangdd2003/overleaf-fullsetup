import { useMemo } from 'react'
import type { SymbolCategory, SymbolEntry } from '../data/types'

export interface SymbolSearchIndex {
  readonly symbols: readonly SymbolEntry[]
  readonly cmdBareLower: readonly string[]
  readonly nameLower: readonly string[]
  readonly aliasesLower: readonly (readonly string[])[]
  readonly pkgLower: readonly string[]
  readonly haystack: readonly string[]
  readonly glyphMap: ReadonlyMap<string, readonly number[]>
}

export interface SearchOptions {
  category?: SymbolCategory
  allowedIds?: ReadonlySet<string>
}

/**
 * Builds a pre-indexed lookup structure over `symbols` for sub-5ms multi-modal
 * search (exact Unicode glyph, macro prefix, English description/aliases, `@package`).
 */
export function createSymbolSearchIndex(
  symbols: readonly SymbolEntry[]
): SymbolSearchIndex {
  const len = symbols.length
  const cmdBareLower = new Array<string>(len)
  const nameLower = new Array<string>(len)
  const aliasesLower = new Array<string[]>(len)
  const pkgLower = new Array<string>(len)
  const haystack = new Array<string>(len)
  const glyphMap = new Map<string, number[]>()

  for (let i = 0; i < len; i++) {
    const entry = symbols[i]
    const cmdBare = entry.cmd.startsWith('\\')
      ? entry.cmd.slice(1).toLowerCase()
      : entry.cmd.toLowerCase()
    const name = entry.name.toLowerCase()
    const aliases = entry.aliases.map(a => a.toLowerCase())
    const pkg = entry.pkg ? entry.pkg.toLowerCase() : ''

    cmdBareLower[i] = cmdBare
    nameLower[i] = name
    aliasesLower[i] = aliases
    pkgLower[i] = pkg
    haystack[i] = `${cmdBare} ${name} ${aliases.join(' ')} ${
      entry.domains ? entry.domains.join(' ').toLowerCase() : ''
    } ${pkg}`

    if (entry.glyph) {
      let bucket = glyphMap.get(entry.glyph)
      if (!bucket) {
        bucket = []
        glyphMap.set(entry.glyph, bucket)
      }
      bucket.push(i)
    }
  }

  return {
    symbols,
    cmdBareLower,
    nameLower,
    aliasesLower,
    pkgLower,
    haystack,
    glyphMap,
  }
}

function parseQuery(rawQuery: string): {
  pkgFilters: string[]
  textTokens: string[]
  rawText: string
} {
  const trimmed = rawQuery.trim()
  if (!trimmed) {
    return { pkgFilters: [], textTokens: [], rawText: '' }
  }

  const pkgFilters: string[] = []
  const textParts: string[] = []
  for (const part of trimmed.split(/\s+/)) {
    if (part.startsWith('@') && part.length > 1) {
      pkgFilters.push(part.slice(1).toLowerCase())
    } else {
      textParts.push(part)
    }
  }

  const rawText = textParts.join(' ')
  const textTokens = textParts.map(p => p.replace(/^\\/, '').toLowerCase()).filter(Boolean)
  return { pkgFilters, textTokens, rawText }
}

function passesFilters(
  index: SymbolSearchIndex,
  idx: number,
  pkgFilters: readonly string[],
  category?: SymbolCategory,
  allowedIds?: ReadonlySet<string>
): boolean {
  const entry = index.symbols[idx]
  if (category && entry.category !== category) return false
  if (allowedIds && !allowedIds.has(entry.id)) return false
  if (pkgFilters.length > 0) {
    const pkg = index.pkgLower[idx]
    if (!pkg) return false
    for (let p = 0; p < pkgFilters.length; p++) {
      if (!pkg.startsWith(pkgFilters[p])) return false
    }
  }
  return true
}

type ScoredCandidate = {
  entry: SymbolEntry
  score: number
  isExact: boolean
}

function scoreEntry(
  index: SymbolSearchIndex,
  idx: number,
  needle: string,
  textTokens: readonly string[],
  exactGlyphSet: ReadonlySet<number> | null
): { score: number; isExact: boolean } | null {
  if (exactGlyphSet && exactGlyphSet.has(idx)) {
    return { score: 1000, isExact: true }
  }

  const cmdBare = index.cmdBareLower[idx]
  if (cmdBare === needle) {
    return { score: 950, isExact: true }
  }

  const aliases = index.aliasesLower[idx]
  for (let a = 0; a < aliases.length; a++) {
    if (aliases[a] === needle) {
      return { score: 900, isExact: false }
    }
  }

  if (cmdBare.startsWith(needle)) {
    return {
      score: 800 - Math.min(80, cmdBare.length - needle.length),
      isExact: false,
    }
  }

  for (let a = 0; a < aliases.length; a++) {
    if (aliases[a].startsWith(needle)) {
      return { score: 700, isExact: false }
    }
  }

  const name = index.nameLower[idx]
  if (name.startsWith(needle) || name.includes(` ${needle}`)) {
    return { score: 620, isExact: false }
  }

  for (let a = 0; a < aliases.length; a++) {
    if (aliases[a].includes(` ${needle}`)) {
      return { score: 600, isExact: false }
    }
  }

  if (cmdBare.includes(needle)) {
    return { score: 500 - Math.min(50, cmdBare.length), isExact: false }
  }

  for (let a = 0; a < aliases.length; a++) {
    if (aliases[a].includes(needle)) {
      return { score: 420, isExact: false }
    }
  }

  if (name.includes(needle)) {
    return { score: 400, isExact: false }
  }

  if (textTokens.length > 1) {
    const hay = index.haystack[idx]
    let allMatch = true
    for (let t = 0; t < textTokens.length; t++) {
      if (!hay.includes(textTokens[t])) {
        allMatch = false
        break
      }
    }
    if (allMatch) {
      return { score: 350, isExact: false }
    }
  }

  return null
}

function compareScoredCandidates(a: ScoredCandidate, b: ScoredCandidate): number {
  if (a.isExact !== b.isExact) return a.isExact ? -1 : 1
  if (a.entry.tier !== b.entry.tier) return a.entry.tier - b.entry.tier
  if (a.score !== b.score) return b.score - a.score
  if (a.entry.cmd.length !== b.entry.cmd.length) {
    return a.entry.cmd.length - b.entry.cmd.length
  }
  return a.entry.id < b.entry.id ? -1 : a.entry.id > b.entry.id ? 1 : 0
}

/**
 * Executes a deterministic multi-modal search against `index`.
 */
export function searchSymbolIndex(
  index: SymbolSearchIndex,
  query: string,
  options: SearchOptions = {}
): SymbolEntry[] {
  const { category, allowedIds } = options
  const { pkgFilters, textTokens, rawText } = parseQuery(query)
  const total = index.symbols.length

  if (!rawText) {
    if (!category && !allowedIds && pkgFilters.length === 0) {
      return index.symbols.slice()
    }
    const filtered: SymbolEntry[] = []
    for (let i = 0; i < total; i++) {
      if (passesFilters(index, i, pkgFilters, category, allowedIds)) {
        filtered.push(index.symbols[i])
      }
    }
    return filtered
  }

  const glyphIndices = index.glyphMap.get(rawText)
  const exactGlyphSet = glyphIndices ? new Set<number>(glyphIndices) : null
  const needle = rawText.replace(/^\\/, '').toLowerCase()

  const scored: ScoredCandidate[] = []
  for (let i = 0; i < total; i++) {
    if (!passesFilters(index, i, pkgFilters, category, allowedIds)) continue
    const hit = scoreEntry(index, i, needle, textTokens, exactGlyphSet)
    if (hit) {
      scored.push({
        entry: index.symbols[i],
        score: hit.score,
        isExact: hit.isExact,
      })
    }
  }

  scored.sort(compareScoredCandidates)
  return scored.map(item => item.entry)
}

/**
 * React hook memoizing the pre-computed search index and query results.
 */
export function useSymbolSearch(
  symbols: readonly SymbolEntry[],
  query: string,
  category?: SymbolCategory,
  allowedIds?: ReadonlySet<string>
): SymbolEntry[] {
  // Browsing a category needs no command, alias or glyph index.
  const searching = Boolean(query.trim())
  const index = useMemo(
    () => (searching ? createSymbolSearchIndex(symbols) : null),
    [symbols, searching]
  )
  return useMemo(() => {
    if (index) return searchSymbolIndex(index, query, { category, allowedIds })
    if (!category && !allowedIds) return symbols.slice()
    return symbols.filter(
      entry =>
        (!category || entry.category === category) &&
        (!allowedIds || allowedIds.has(entry.id))
    )
  }, [index, symbols, query, category, allowedIds])
}
