import { memo, MouseEvent } from 'react'
import classNames from 'classnames'
import katex from 'katex'
import 'katex/contrib/mhchem'
import 'katex/dist/katex.min.css'
import { useTranslation } from 'react-i18next'
import MaterialIcon from '@/shared/components/material-icon'
import type { SymbolEntry } from '../data/types'

/**
 * Module-level memoization cache for KaTeX fallback HTML strings so symbols
 * without a native Unicode glyph never re-parse or thrash DOM rendering.
 */
const katexHtmlCache = new Map<string, string>()

export function getMemoizedKatexHtml(entry: SymbolEntry): string | null {
  const expr =
    entry.katexCmd ??
    (entry.mode === 'text' ? `\\text{${entry.cmd}}` : entry.cmd)
  const cacheKey = entry.customMacro ? `strict:${expr}` : expr
  const cached = katexHtmlCache.get(cacheKey)
  if (cached !== undefined) {
    return cached || null
  }
  if (entry.customMacro) {
    try {
      const html = katex.renderToString(expr, {
        throwOnError: true,
        strict: 'ignore',
        output: 'html',
      })
      katexHtmlCache.set(cacheKey, html)
      return html
    } catch {
      katexHtmlCache.set(cacheKey, '')
      return null
    }
  }
  const html = katex.renderToString(expr, {
    throwOnError: false,
    strict: 'ignore',
    output: 'html',
  })
  katexHtmlCache.set(cacheKey, html)
  return html
}

export interface SymbolTileProps {
  entry: SymbolEntry
  active?: boolean
  pinned: boolean
  compact?: boolean
  onSelect: (entry: SymbolEntry) => void
  onTogglePin: (id: string) => void
  onHover?: (entry: SymbolEntry) => void
  onFocus?: (entry: SymbolEntry) => void
  onHoverEnd?: () => void
}

export const SymbolTile = memo(function SymbolTile({
  entry,
  active = false,
  pinned,
  compact = false,
  onSelect,
  onTogglePin,
  onHover,
  onFocus,
  onHoverEnd,
}: SymbolTileProps) {
  const { t } = useTranslation()

  const hint = entry.pkg
    ? `${entry.cmd} — ${entry.name}\n(\\usepackage{${entry.pkg}})`
    : `${entry.cmd} — ${entry.name}`

  const handleContextMenu = (event: MouseEvent<HTMLButtonElement>) => {
    event.preventDefault()
    onTogglePin(entry.id)
  }

  const useNativeGlyph = Boolean(entry.glyph && !entry.snippet)
  const katexHtml = !useNativeGlyph && entry.katex ? getMemoizedKatexHtml(entry) : null

  return (
    <div
      onMouseLeave={() => onHoverEnd?.()}
      className={classNames('symbol-palette-tile-wrap', {
        'symbol-palette-tile-wrap--compact': compact,
        'symbol-palette-tile-wrap--pinned': pinned,
      })}
    >
      <button
        type="button"
        className={classNames('symbol-palette-item', {
          'symbol-palette-item--active': active,
          'symbol-palette-item--compact': compact,
          'symbol-palette-item--template': entry.category === 'Templates',
          'symbol-palette-item--unsafe-pkg':
            Boolean(entry.pkg) && !entry.safeAutoImport,
        })}
        data-tooltip={hint}
        aria-label={hint.replace('\n', ' ')}
        data-active={active ? 'true' : undefined}
        data-symbol-id={entry.id}
        onClick={() => onSelect(entry)}
        onContextMenu={handleContextMenu}
        onMouseEnter={() => onHover?.(entry)}
        onFocus={() => onFocus?.(entry)}
      >
        {useNativeGlyph ? (
          <span className="symbol-palette-item-glyph" aria-hidden="true">
            {entry.glyph}
          </span>
        ) : katexHtml ? (
          <span
            className="symbol-palette-item-katex"
            aria-hidden="true"
            dangerouslySetInnerHTML={{ __html: katexHtml }}
          />
        ) : entry.glyph ? (
          <span className="symbol-palette-item-glyph" aria-hidden="true">
            {entry.glyph}
          </span>
        ) : (
          <span className="symbol-palette-item-label" aria-hidden="true">
            {entry.cmd}
          </span>
        )}
      </button>
      <button
        type="button"
        className={classNames('symbol-palette-pin-btn', {
          'symbol-palette-pin-btn--pinned': pinned,
        })}
        data-tooltip={
          pinned ? t('symbol_palette_unpin') : t('symbol_palette_pin')
        }
        aria-label={
          pinned
            ? `${t('symbol_palette_unpin')} ${entry.cmd}`
            : `${t('symbol_palette_pin')} ${entry.cmd}`
        }
        aria-pressed={pinned}
        tabIndex={-1}
        onClick={(event) => {
          event.stopPropagation()
          onTogglePin(entry.id)
        }}
      >
        <MaterialIcon type="star" unfilled={!pinned} />
      </button>
    </div>
  )
})
