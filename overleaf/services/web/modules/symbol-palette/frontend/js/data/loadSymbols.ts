import { SYMBOL_CATEGORIES, type SymbolEntry } from './types'

let catalog: readonly SymbolEntry[] | null = null
let inflightLoad: Promise<void> | null = null

export function getCachedSymbols(): readonly SymbolEntry[] | null {
  return catalog
}

export async function loadSymbols(): Promise<readonly SymbolEntry[]> {
  if (!inflightLoad) {
    inflightLoad = import(
      /* webpackChunkName: "symbol-palette-catalog" */ './symbols'
    )
      .then(({ SYMBOLS }) => {
        catalog = SYMBOLS
      })
      .catch(err => {
        inflightLoad = null
        throw err
      })
  }
  await inflightLoad
  return getCachedSymbols()!
}

export function getCatalogCategories(symbols: readonly SymbolEntry[]) {
  const available = new Set(symbols.map(entry => entry.category))
  return SYMBOL_CATEGORIES.filter(category => available.has(category.id))
}
