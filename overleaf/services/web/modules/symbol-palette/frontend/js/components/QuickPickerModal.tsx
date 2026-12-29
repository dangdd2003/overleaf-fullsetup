import {
  KeyboardEvent,
  WheelEvent,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { Nav, TabContainer, TabPane } from 'react-bootstrap'
import classNames from 'classnames'
import { useTranslation } from 'react-i18next'
import { EditorView } from '@codemirror/view'
import OLButton from '@/shared/components/ol/ol-button'
import OLFormControl from '@/shared/components/ol/ol-form-control'
import OLIconButton from '@/shared/components/ol/ol-icon-button'
import OLTooltip from '@/shared/components/ol/ol-tooltip'
import MaterialIcon from '@/shared/components/material-icon'
import { EditorContext } from '@/shared/context/editor-context'
import { ProjectContext } from '@/shared/context/project-context'
import type { SymbolCategory, SymbolEntry } from '../data/types'
import { getCachedSymbols, getCatalogCategories, loadSymbols } from '../data/loadSymbols'
import { toTypstSymbols } from '../data/typst'
import { EditorOpenDocContext } from '@/features/ide-react/context/editor-open-doc-context'
import { isTypstFile } from '@/shared/utils/typst'
import { isCompilerSupported } from '../editor/ensurePackage'
import { useSymbolSearch } from '../hooks/useSymbolSearch'
import { useCustomProjectSymbols, useProjectSymbols } from '../hooks/useProjectSymbols'
import { useSymbolPrefs } from '../hooks/useSymbolPrefs'
import { SymbolGrid, computeNextGridIndex } from './SymbolGrid'

export interface QuickPickerModalProps {
  editorView: EditorView | null
  onClose: () => void
  confirmation?: {
    symbol: string
    pkg: string
    onlyCompilers?: string
    conflictPkg?: string
    onAdd: () => void
  }
  onSelectSymbol?: (entry: SymbolEntry) => void
}

type FilterTab = 'all' | 'pinned' | 'recent' | 'in-doc' | SymbolCategory

const DEFAULT_COMPACT_COLUMNS = 8

export default function QuickPickerModal({
  editorView,
  onClose,
  onSelectSymbol,
  confirmation,
}: QuickPickerModalProps) {
  const { t } = useTranslation()
  const editorCtx = useContext(EditorContext)
  const projectCtx = useContext(ProjectContext)
  const activeCompiler = projectCtx?.project?.compiler ?? 'pdflatex'
  const containerRef = useRef<HTMLDivElement | null>(null)
  const searchRef = useRef<HTMLInputElement | null>(null)
  const tabListRef = useRef<HTMLDivElement | null>(null)
  const cancelBtnRef = useRef<HTMLButtonElement | null>(null)

  const [symbols, setSymbols] = useState<readonly SymbolEntry[]>(
    () => getCachedSymbols() ?? []
  )
  const openDocName = useContext(EditorOpenDocContext)?.openDocName
  const inTypstFile = Boolean(openDocName && isTypstFile(openDocName))
  const catalog = useMemo(
    () => (inTypstFile ? toTypstSymbols(symbols) : symbols),
    [inTypstFile, symbols]
  )
  const [isLoading, setIsLoading] = useState(() => getCachedSymbols() === null)
  const [query, setQuery] = useState('')
  const [activeTab, setActiveTab] = useState<FilterTab>('all')
  const [activeIndex, setActiveIndex] = useState(0)
  const [keyboardMode, setKeyboardMode] = useState(false)
  const [gridColumns, setGridColumns] = useState(DEFAULT_COMPACT_COLUMNS)
  const [previewEntry, setPreviewEntry] = useState<SymbolEntry | null>(null)

  useEffect(() => {
    let mounted = true
    if (getCachedSymbols() !== null) {
      setIsLoading(false)
    } else {
      loadSymbols()
        .then(list => {
          if (mounted) {
            setSymbols(list)
            setIsLoading(false)
          }
        })
        .catch(() => {
          if (mounted) setIsLoading(false)
        })
    }
    return () => {
      mounted = false
    }
  }, [])

  useEffect(() => {
    if (confirmation) {
      cancelBtnRef.current?.focus()
    } else {
      searchRef.current?.focus()
    }
  }, [confirmation])

  useEffect(() => {
    if (confirmation) {
      containerRef.current?.style.removeProperty('width')
      containerRef.current?.style.removeProperty('height')
    }
  }, [confirmation])

  useEffect(() => {
    const activeTabEl = tabListRef.current?.querySelector<HTMLElement>(
      '[role="tab"][aria-selected="true"]'
    )
    if (activeTabEl && typeof activeTabEl.scrollIntoView === 'function') {
      activeTabEl.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    }
  }, [activeTab])

  useEffect(() => {
    const handleMouseDown = (event: MouseEvent) => {
      const target = event.target as Node | null
      const targetEl =
        target instanceof Element ? target : target?.parentElement ?? null
      if (targetEl?.closest('[data-symbol-quick-picker-trigger="true"]')) {
        return
      }
      if (containerRef.current && !containerRef.current.contains(target)) {
        onClose()
        editorView?.focus()
      }
    }
    document.addEventListener('mousedown', handleMouseDown)
    return () => document.removeEventListener('mousedown', handleMouseDown)
  }, [onClose, editorView])

  const docSymbols = useProjectSymbols(catalog, editorView)
  const customDocMacros = useCustomProjectSymbols(docSymbols)

  const preferenceCatalog = useMemo(() => [...customDocMacros, ...catalog], [customDocMacros, catalog])
  const { pinnedSymbols, recentSymbols, isPinned, togglePin, recordRecent } =
    useSymbolPrefs(preferenceCatalog)

  const categories = useMemo(() => getCatalogCategories(catalog), [catalog])
  const selectedCategory: SymbolCategory | undefined = useMemo(
    () => categories.find(c => c.id === activeTab)?.id,
    [activeTab, categories]
  )

  const searchCatalog = useMemo(() => {
    if (!selectedCategory && customDocMacros.length > 0) {
      return preferenceCatalog
    }
    return catalog
  }, [catalog, customDocMacros, preferenceCatalog, selectedCategory])

  const allowedIds: ReadonlySet<string> | undefined = useMemo(() => {
    if (activeTab === 'pinned') return new Set(pinnedSymbols.map(s => s.id))
    if (activeTab === 'recent') return new Set(recentSymbols.map(s => s.id))
    if (activeTab === 'in-doc') return new Set(docSymbols.map(s => s.id))
    return undefined
  }, [activeTab, pinnedSymbols, recentSymbols, docSymbols])

  const searchMatches = useSymbolSearch(
    searchCatalog,
    query,
    selectedCategory,
    allowedIds
  )

  const displayedSymbols = useMemo(() => {
    if (query.trim()) return searchMatches
    if (activeTab === 'pinned') return pinnedSymbols
    if (activeTab === 'recent') return recentSymbols
    if (activeTab === 'in-doc') return docSymbols
    if (activeTab === 'all') return catalog
    return searchMatches
  }, [
    query,
    activeTab,
    searchMatches,
    pinnedSymbols,
    recentSymbols,
    docSymbols,
    catalog,
  ])

  const firstSymbolId = displayedSymbols[0]?.id ?? null
  useEffect(() => {
    setActiveIndex(0)
    setKeyboardMode(false)
    setPreviewEntry(displayedSymbols[0] ?? null)
  }, [activeTab, query, firstSymbolId, displayedSymbols.length])

  const commitSelect = (entry: SymbolEntry) => {
    recordRecent(entry.id)
    if (onSelectSymbol) {
      onSelectSymbol(entry)
    } else if (editorCtx?.insertSymbol) {
      editorCtx.insertSymbol(entry)
    } else {
      window.dispatchEvent(
        new CustomEvent('editor:insert-symbol', { detail: entry })
      )
    }
    onClose()
    editorView?.focus()
  }

  const handleTabListWheel = (event: WheelEvent<HTMLElement>) => {
    const el = tabListRef.current
    if (!el) return
    if (event.deltaY !== 0 && event.deltaX === 0) {
      el.scrollLeft += event.deltaY
    }
  }

  const handleTabsKeyDownCapture = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === 'ArrowDown' && displayedSymbols.length > 0) {
      event.preventDefault()
      event.stopPropagation()
      containerRef.current?.querySelector<HTMLElement>('[role="grid"]')?.focus()
    }
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      onClose()
      editorView?.focus()
      return
    }

    if (confirmation) return

    const targetEl = event.target as Element | null
    if (targetEl?.closest('[role="tablist"]')) {
      if (
        event.key.length === 1 &&
        event.key !== ' ' &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey
      ) {
        searchRef.current?.focus()
      }
      return
    }

    if (targetEl?.closest('[role="grid"]') || displayedSymbols.length === 0) {
      return
    }

    if (event.key === 'Enter') {
      event.preventDefault()
      event.stopPropagation()
      const idx = Math.max(
        0,
        Math.min(activeIndex, displayedSymbols.length - 1)
      )
      const target = displayedSymbols[idx]
      if (target) {
        commitSelect(target)
      }
      return
    }

    const next = computeNextGridIndex(
      activeIndex,
      event.key,
      displayedSymbols.length,
      gridColumns
    )
    if (next !== null) {
      event.preventDefault()
      event.stopPropagation()
      setActiveIndex(next)
      setKeyboardMode(true)
      setPreviewEntry(displayedSymbols[next] ?? null)
    }
  }


  const tabs: Array<{ id: FilterTab; label: string }> = [
    { id: 'all', label: t('all') },
    { id: 'pinned', label: t('symbol_palette_pinned') },
    { id: 'recent', label: t('recent') },
    { id: 'in-doc', label: t('symbol_palette_in_this_doc') },
    ...categories.map(({ id, translationKey }) => ({
      id,
      label: t(translationKey),
    })),
  ]

  const emptyMessage = useMemo(() => {
    if (isLoading) return t('symbol_palette_loading')
    if (!query.trim()) {
      if (activeTab === 'pinned') return t('symbol_palette_no_pinned')
      if (activeTab === 'recent') return t('symbol_palette_no_recent')
      if (activeTab === 'in-doc') return t('symbol_palette_no_in_doc')
    }
    return t('no_symbols_found')
  }, [isLoading, query, activeTab, t])

  const activeTabLabel =
    tabs.find(tab => tab.id === activeTab)?.label ??
    t('symbol_palette_quick_picker_title')

  return (
    <div
      ref={containerRef}
      className={classNames('symbol-quick-picker', {
        'symbol-quick-picker--confirm': confirmation,
      })}
      role="dialog"
      aria-label={t('symbol_palette_quick_picker_title')}
      onKeyDown={handleKeyDown}
    >
      {confirmation ? (
        <>
          <div className="symbol-quick-picker-header symbol-quick-picker-confirm-header">
            <span className="symbol-quick-picker-confirm-text">
              {t('symbol_palette_pkg_confirm', {
                symbol: confirmation.symbol,
                pkg: confirmation.pkg,
              })}
            </span>
            {confirmation.onlyCompilers && (
              <span className="symbol-quick-picker-confirm-warning">
                <MaterialIcon type="warning" />
                <span>
                  {t('symbol_palette_only_compilers', {
                    compilers: confirmation.onlyCompilers,
                  })}
                </span>
              </span>
            )}
            {confirmation.conflictPkg && (
              <span className="symbol-quick-picker-confirm-warning">
                <MaterialIcon type="warning" />
                <span>
                  {t('symbol_palette_pkg_conflict', {
                    pkg: confirmation.pkg,
                    conflictPkg: confirmation.conflictPkg,
                  })}
                </span>
              </span>
            )}
          </div>
          <div className="symbol-palette-footer">
            <OLButton
              ref={cancelBtnRef}
              size="sm"
              variant="secondary"
              onClick={() => {
                onClose()
                editorView?.focus()
              }}
            >
              {t('cancel')}
            </OLButton>
            <OLButton size="sm" variant="primary" onClick={confirmation.onAdd}>
              {t('add')}
            </OLButton>
          </div>
        </>
      ) : (
        <TabContainer
          id="symbol-quick-picker-category"
          activeKey={activeTab}
          onSelect={key => {
            if (key) {
              setActiveTab(key as FilterTab)
            }
          }}
          transition={false}
          mountOnEnter
        >
          <div className="symbol-quick-picker-header">
            <MaterialIcon
              type="search"
              className="symbol-quick-picker-search-icon"
            />
            <OLFormControl
              ref={searchRef}
              type="search"
              size="sm"
              className="symbol-quick-picker-search"
              aria-label={t('search')}
              placeholder={t('symbol_palette_search_placeholder')}
              spellCheck={false}
              autoComplete="off"
              value={query}
              onChange={event => setQuery(event.target.value)}
            />
            <OLIconButton
              className="symbol-palette-close-button"
              variant="ghost"
              icon="close"
              size="sm"
              accessibilityLabel={t('close')}
              onClick={() => {
                onClose()
                editorView?.focus()
              }}
            />
          </div>

          <div
            className="symbol-quick-picker-tabs"
            onKeyDownCapture={handleTabsKeyDownCapture}
          >
            <Nav
              ref={tabListRef}
              className="symbol-palette-tab-list"
              aria-label={t('categories')}
              onWheel={handleTabListWheel}
            >
              {tabs.map(item => (
                <Nav.Link
                  as="button"
                  key={item.id}
                  type="button"
                  className="symbol-palette-tab"
                  eventKey={item.id}
                >
                  {item.label}
                </Nav.Link>
              ))}
            </Nav>
          </div>

          <TabPane eventKey={activeTab} className="symbol-palette-body">
            <SymbolGrid
              symbols={displayedSymbols}
              activeIndex={activeIndex}
              onActiveIndexChange={setActiveIndex}
              onColumnsChange={setGridColumns}
              showActiveHighlight={keyboardMode}
              isPinned={isPinned}
              onSelect={commitSelect}
              onTogglePin={togglePin}
              onPreviewEntry={(entry, source) => {
                setKeyboardMode(source === 'keyboard')
                setPreviewEntry(entry)
              }}
              onPreviewEnd={() => {
                if (!keyboardMode) setPreviewEntry(null)
              }}
              compact
              scrollResetKey={`${activeTab}\0${query}`}
              emptyMessage={emptyMessage}
              ariaLabel={activeTabLabel}
            />
          </TabPane>

          <div className="symbol-palette-footer symbol-quick-picker-footer">
            {previewEntry ? (
              <>
                <code className="symbol-palette-footer-cmd">
                  {previewEntry.snippet ?? previewEntry.cmd}
                </code>
                <span className="symbol-palette-footer-name">
                  {previewEntry.name}
                </span>
                {previewEntry.pkg && (
                  <OLTooltip
                    id="symbol-quick-picker-footer-pkg"
                    description={`\\usepackage{${previewEntry.pkg}}`}
                    overlayProps={{ placement: 'top' }}
                  >
                    <span
                      className={
                        previewEntry.safeAutoImport &&
                        isCompilerSupported(previewEntry, activeCompiler)
                          ? 'symbol-palette-footer-pkg'
                          : 'symbol-palette-footer-pkg symbol-palette-footer-pkg--warn'
                      }
                    >
                      {previewEntry.pkg}
                    </span>
                  </OLTooltip>
                )}
              </>
            ) : (
              <span className="symbol-palette-footer-name">
                {t('symbol_palette_quick_picker_title')}
              </span>
            )}
          </div>
        </TabContainer>
      )}
    </div>
  )
}
