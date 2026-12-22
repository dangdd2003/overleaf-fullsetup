import {
  KeyboardEvent,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { Overlay, Tooltip } from 'react-bootstrap'
import { useVirtualizer } from '@tanstack/react-virtual'
import classNames from 'classnames'
import type { SymbolEntry } from '../data/types'
import { SymbolTile } from './SymbolTile'

const DEFAULT_COLUMNS = 8

// CSS wraps at the viewport limit, but a block normally keeps that full width
// even when every wrapped line is shorter. Size the one visible hint to its ink.
function SymbolHintText({ text }: { text: string }) {
  const ref = useRef<HTMLSpanElement>(null)
  useLayoutEffect(() => {
    const label = ref.current!
    const range = document.createRange()
    if (!range.getClientRects) return
    const fit = () => {
      label.style.removeProperty('inline-size')
      range.selectNodeContents(label)
      const lines = Array.from(range.getClientRects())
      if (lines.length > 1) {
        label.style.inlineSize = `${Math.ceil(Math.max(...lines.map(line => line.width)))}px`
      }
    }
    fit()
    window.addEventListener('resize', fit)
    return () => window.removeEventListener('resize', fit)
  }, [text])
  return <span ref={ref}>{text}</span>
}

export function computeNextGridIndex(
  current: number,
  key: string,
  total: number,
  columns: number
): number | null {
  if (total <= 0) return null
  const clamped = Math.max(0, Math.min(current, total - 1))
  const cols = Math.max(1, columns)

  switch (key) {
    case 'ArrowRight':
      return clamped + 1 < total ? clamped + 1 : clamped
    case 'ArrowLeft':
      return clamped > 0 ? clamped - 1 : 0
    case 'ArrowDown':
      return Math.min(total - 1, clamped + cols)
    case 'ArrowUp':
      return Math.max(0, clamped - cols)
    case 'Home':
      return 0
    case 'End':
      return total - 1
    default:
      return null
  }
}

export interface SymbolGridProps {
  symbols: readonly SymbolEntry[]
  activeIndex: number
  onActiveIndexChange: (index: number) => void
  isPinned: (id: string) => boolean
  onSelect: (entry: SymbolEntry) => void
  onTogglePin: (id: string) => void
  onPreviewEntry?: (entry: SymbolEntry, source?: 'hover' | 'keyboard') => void
  onPreviewEnd?: () => void
  onColumnsChange?: (columns: number) => void
  showActiveHighlight?: boolean
  compact?: boolean
  scrollResetKey?: string
  emptyMessage: string
  ariaLabel: string
}

export function SymbolGrid({
  symbols,
  activeIndex,
  onActiveIndexChange,
  isPinned,
  onSelect,
  onTogglePin,
  onPreviewEntry,
  onPreviewEnd,
  onColumnsChange,
  showActiveHighlight = true,
  compact = false,
  scrollResetKey,
  emptyMessage,
  ariaLabel,
}: SymbolGridProps) {
  const scrollParentRef = useRef<HTMLDivElement | null>(null)
  const [columns, setColumns] = useState<number>(DEFAULT_COLUMNS)
  const tooltipId = useId()
  const [tooltip, setTooltip] = useState<{
    target: HTMLElement
    text: string
  } | null>(null)
  const tooltipTimer = useRef<ReturnType<typeof setTimeout>>()

  const hideTooltip = () => {
    clearTimeout(tooltipTimer.current)
    setTooltip(null)
  }

  const showTooltip = (target: EventTarget | null) => {
    if (!(target instanceof Element)) return
    const button = target.closest<HTMLElement>('[data-tooltip]')
    if (!button || !scrollParentRef.current?.contains(button)) return
    clearTimeout(tooltipTimer.current)
    setTooltip(null)
    tooltipTimer.current = setTimeout(() => {
      if (button.isConnected) {
        setTooltip({ target: button, text: button.dataset.tooltip || '' })
      }
    }, 300)
  }

  useEffect(() => () => clearTimeout(tooltipTimer.current), [])
  useEffect(() => {
    hideTooltip()
  }, [symbols])
  useEffect(() => {
    if (!tooltip) return
    const handleEscape = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        hideTooltip()
        event.stopPropagation()
      }
    }
    document.addEventListener('keydown', handleEscape, true)
    return () => document.removeEventListener('keydown', handleEscape, true)
  }, [tooltip])

  const tileSize = compact ? 38 : 42
  const gap = compact ? 6 : 8
  const tileStride = tileSize + gap
  const fallbackHorizontalPadding = compact ? 12 : 24
  const rowHeight = tileStride

  useEffect(() => {
    const el = scrollParentRef.current
    if (!el) return

    const measureContentWidth = (
      target: HTMLElement,
      entry?: ResizeObserverEntry
    ): number => {
      if (entry && entry.contentRect.width > 0) {
        return entry.contentRect.width
      }
      const clientWidth = target.clientWidth
      if (clientWidth > 0) {
        const style = window.getComputedStyle(target)
        const padX =
          (parseFloat(style.paddingLeft) || 0) +
          (parseFloat(style.paddingRight) || 0)
        return Math.max(0, clientWidth - padX)
      }
      const rectWidth = target.getBoundingClientRect().width
      return Math.max(0, rectWidth - fallbackHorizontalPadding)
    }

    const updateColumns = (contentWidth: number) => {
      if (contentWidth <= 0) return
      const nextCols = Math.max(
        1,
        Math.floor((contentWidth + gap) / tileStride)
      )
      setColumns(nextCols)
    }

    updateColumns(measureContentWidth(el))

    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        updateColumns(measureContentWidth(el, entry))
      }
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [tileStride, fallbackHorizontalPadding, gap])

  useEffect(() => {
    onColumnsChange?.(columns)
  }, [columns, onColumnsChange])

  const rowCount = useMemo(
    () => Math.ceil(symbols.length / Math.max(1, columns)),
    [symbols.length, columns]
  )

  const rowVirtualizer = useVirtualizer({
    count: rowCount,
    getScrollElement: () => scrollParentRef.current,
    estimateSize: () => rowHeight,
    overscan: 3,
    initialRect: { width: 640, height: 320 },
    observeElementRect: (instance, cb) => {
      const el = instance.scrollElement
      if (!el) return
      const emit = () => {
        const rect = el.getBoundingClientRect()
        if (rect.width === 0 && rect.height === 0) {
          cb({ width: 640, height: 320 })
        } else {
          cb(rect)
        }
      }
      emit()
      if (typeof ResizeObserver === 'undefined') return
      const observer = new ResizeObserver(emit)
      observer.observe(el)
      return () => observer.disconnect()
    },
  })

  useLayoutEffect(() => {
    const el = scrollParentRef.current
    if (!el || scrollResetKey === undefined) return
    el.scrollTop = 0
    try {
      rowVirtualizer.scrollToOffset(0)
    } catch {
      // Ignore layout measurement errors in headless DOMs
    }
  }, [scrollResetKey, rowVirtualizer])

  useEffect(() => {
    if (!showActiveHighlight || symbols.length === 0) return
    const clamped = Math.max(0, Math.min(activeIndex, symbols.length - 1))
    const rowIdx = Math.floor(clamped / Math.max(1, columns))
    try {
      rowVirtualizer.scrollToIndex(rowIdx, { align: 'auto' })
    } catch {
      // Ignore layout measurement errors in headless DOMs
    }
  }, [
    activeIndex,
    columns,
    symbols.length,
    rowVirtualizer,
    showActiveHighlight,
  ])

  const handleGridKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (symbols.length === 0) return
    if (event.key === 'Enter') {
      const target =
        symbols[Math.max(0, Math.min(activeIndex, symbols.length - 1))]
      if (target) {
        event.preventDefault()
        event.stopPropagation()
        onSelect(target)
      }
      return
    }

    const nextIdx = computeNextGridIndex(
      activeIndex,
      event.key,
      symbols.length,
      columns
    )
    if (nextIdx !== null) {
      event.preventDefault()
      event.stopPropagation()
      onActiveIndexChange(nextIdx)
      const entry = symbols[nextIdx]
      if (entry) {
        onPreviewEntry?.(entry, 'keyboard')
      }
    }
  }

  const virtualRows = rowVirtualizer.getVirtualItems()

  return (
    <div
      ref={scrollParentRef}
      className={classNames('symbol-palette-grid-viewport', {
        'symbol-palette-grid-viewport--compact': compact,
      })}
      role="grid"
      aria-label={ariaLabel}
      tabIndex={0}
      onKeyDown={handleGridKeyDown}
      onMouseOver={(event) => {
        const from = event.relatedTarget
        const button = (event.target as Element).closest('[data-tooltip]')
        if (button && (!(from instanceof Node) || !button.contains(from))) {
          showTooltip(event.target)
        }
      }}
      onMouseOut={(event) => {
        const button = (event.target as Element).closest('[data-tooltip]')
        if (
          button &&
          (!(event.relatedTarget instanceof Node) ||
            !button.contains(event.relatedTarget))
        ) {
          hideTooltip()
        }
      }}
      onFocus={(event) => showTooltip(event.target)}
      onBlur={hideTooltip}
      onClickCapture={hideTooltip}
      onContextMenuCapture={hideTooltip}
      onScroll={hideTooltip}
    >
      {tooltip && (
        <Overlay target={tooltip.target} show placement="top">
          <Tooltip id={tooltipId} className="symbol-palette-tooltip">
            <SymbolHintText text={tooltip.text} />
          </Tooltip>
        </Overlay>
      )}
      {symbols.length === 0 ? (
        <div className="symbol-palette-empty">{emptyMessage}</div>
      ) : (
        <div
          className="symbol-palette-grid-inner"
          style={{
            height: `${rowCount > 0 ? Math.max(0, rowVirtualizer.getTotalSize() - gap) : 0}px`,
            position: 'relative',
            width: '100%',
          }}
        >
          {virtualRows.map((virtualRow) => {
            const startIdx = virtualRow.index * columns
            const rowItems = symbols.slice(startIdx, startIdx + columns)
            return (
              <div
                key={virtualRow.key}
                className="symbol-palette-grid-row"
                role="row"
                style={{
                  position: 'absolute',
                  top: 0,
                  left: 0,
                  width: '100%',
                  height: `${tileSize}px`,
                  transform: `translateY(${virtualRow.start}px)`,
                  gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
                }}
              >
                {rowItems.map((entry, offset) => {
                  const idx = startIdx + offset
                  return (
                    <SymbolTile
                      key={entry.id}
                      entry={entry}
                      active={showActiveHighlight && idx === activeIndex}
                      pinned={isPinned(entry.id)}
                      compact={compact}
                      onSelect={onSelect}
                      onTogglePin={onTogglePin}
                      onHoverEnd={onPreviewEnd}
                      onHover={(item) => {
                        onActiveIndexChange(idx)
                        onPreviewEntry?.(item, 'hover')
                      }}
                      onFocus={(item) => {
                        onActiveIndexChange(idx)
                        onPreviewEntry?.(item, 'keyboard')
                      }}
                    />
                  )
                })}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
