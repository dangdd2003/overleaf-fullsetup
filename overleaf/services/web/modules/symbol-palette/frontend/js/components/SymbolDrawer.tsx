import {
  KeyboardEvent,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { Nav, TabContainer, TabPane } from 'react-bootstrap'
import { useTranslation } from 'react-i18next'
import OLFormControl from '@/shared/components/ol/ol-form-control'
import OLIconButton from '@/shared/components/ol/ol-icon-button'
import OLTooltip from '@/shared/components/ol/ol-tooltip'
import { useEditorContext } from '@/shared/context/editor-context'
import { ProjectContext } from '@/shared/context/project-context'
import { useEditorPropertiesContext } from '@/features/ide-react/context/editor-properties-context'
import { EditorViewContext } from '@/features/ide-react/context/editor-view-context'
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

type SpecialTab = 'all' | 'pinned' | 'recent' | 'in-doc'
type ActiveTab = SpecialTab | SymbolCategory

export default function SymbolDrawer() {
  const { t } = useTranslation()
  const { insertSymbol } = useEditorContext()
  const { setShowSymbolPalette } = useEditorPropertiesContext()
  const editorView = useContext(EditorViewContext)?.view ?? null
  const projectCtx = useContext(ProjectContext)
  const activeCompiler = projectCtx?.project?.compiler ?? 'pdflatex'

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
  const [activeTab, setActiveTab] = useState<ActiveTab>('all')
  const [activeIndex, setActiveIndex] = useState(0)
  const [gridColumns, setGridColumns] = useState(8)
  const [keyboardMode, setKeyboardMode] = useState(false)
  const [previewEntry, setPreviewEntry] = useState<SymbolEntry | null>(null)
  const searchInputRef = useRef<HTMLInputElement | null>(null)
  const tabListRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    let mounted = true
    if (getCachedSymbols() !== null) {
      setIsLoading(false)
      return
    }
    loadSymbols()
      .then((list) => {
        if (mounted) {
          setSymbols(list)
          setIsLoading(false)
        }
      })
      .catch(() => {
        if (mounted) {
          setIsLoading(false)
        }
      })
    return () => {
      mounted = false
    }
  }, [])


  useEffect(() => {
    tabListRef.current
      ?.querySelector<HTMLElement>('[aria-selected="true"]')
      ?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [activeTab])

  const docSymbols = useProjectSymbols(catalog, editorView)
  const customDocMacros = useCustomProjectSymbols(docSymbols)

  const preferenceCatalog = useMemo(() => [...customDocMacros, ...catalog], [customDocMacros, catalog])
  const { pinnedSymbols, recentSymbols, isPinned, togglePin, recordRecent } =
    useSymbolPrefs(preferenceCatalog)

  const categories = useMemo(() => getCatalogCategories(catalog), [catalog])
  const selectedCategory: SymbolCategory | undefined = useMemo(
    () => categories.find((c) => c.id === activeTab)?.id,
    [activeTab, categories]
  )

  const searchCatalog = useMemo(() => {
    if (!selectedCategory && customDocMacros.length > 0) {
      return preferenceCatalog
    }
    return catalog
  }, [catalog, customDocMacros, preferenceCatalog, selectedCategory])

  const allowedIds: ReadonlySet<string> | undefined = useMemo(() => {
    if (activeTab === 'pinned') {
      return new Set(pinnedSymbols.map((s) => s.id))
    }
    if (activeTab === 'recent') {
      return new Set(recentSymbols.map((s) => s.id))
    }
    if (activeTab === 'in-doc') {
      return new Set(docSymbols.map((s) => s.id))
    }
    return undefined
  }, [activeTab, pinnedSymbols, recentSymbols, docSymbols])

  const searchMatches = useSymbolSearch(
    searchCatalog,
    query,
    selectedCategory,
    allowedIds
  )

  const displayedSymbols = useMemo(() => {
    if (query.trim()) {
      return searchMatches
    }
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

  useEffect(() => {
    setActiveIndex(0)
    setPreviewEntry(displayedSymbols[0] ?? null)
  }, [activeTab, query, displayedSymbols.length])

  const handleSelect = (entry: SymbolEntry) => {
    insertSymbol?.(entry)
    recordRecent(entry.id)
  }

  const handlePreviewEntry = (
    entry: SymbolEntry,
    source?: 'hover' | 'keyboard'
  ) => {
    setKeyboardMode(source === 'keyboard')
    setPreviewEntry(entry)
  }

  const handlePreviewEnd = () => {
    if (!keyboardMode) setPreviewEntry(null)
  }

  const handleSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault()
      if (query) {
        setQuery('')
      } else {
        setShowSymbolPalette(false)
        editorView?.focus()
      }
      return
    }
    if (displayedSymbols.length === 0) return

    if (event.key === 'Enter') {
      event.preventDefault()
      const target =
        displayedSymbols[
          Math.max(0, Math.min(activeIndex, displayedSymbols.length - 1))
        ]
      if (target) handleSelect(target)
      return
    }

    if (
      event.key === 'ArrowDown' ||
      event.key === 'ArrowRight' ||
      event.key === 'ArrowLeft' ||
      event.key === 'ArrowUp'
    ) {
      const next = computeNextGridIndex(
        activeIndex,
        event.key,
        displayedSymbols.length,
        gridColumns
      )
      if (next !== null) {
        event.preventDefault()
        setKeyboardMode(true)
        setActiveIndex(next)
        setPreviewEntry(displayedSymbols[next] ?? null)
      }
    }
  }

  const tabs: Array<{ id: ActiveTab; label: string }> = [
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
    tabs.find((tab) => tab.id === activeTab)?.label ?? t('symbol_palette')

  return (
    <TabContainer
      id="symbol-palette-category"
      activeKey={activeTab}
      onSelect={(key) => {
        if (key) {
          setKeyboardMode(false)
          setActiveTab(key as ActiveTab)
        }
      }}
      transition={false}
      mountOnEnter
    >
      <div className="symbol-palette-container">
        <div className="symbol-palette">
          <div className="symbol-palette-header-outer">
            <div className="symbol-palette-header">
              <Nav
                ref={tabListRef}
                className="symbol-palette-tab-list"
                aria-label={t('categories')}
                onWheel={event => {
                  const el = event.currentTarget
                  if (event.deltaY !== 0 && el.scrollWidth > el.clientWidth) {
                    el.scrollLeft += event.deltaY
                  }
                }}
              >
                {tabs.map((item) => (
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
              <div className="symbol-palette-header-group">
                <OLFormControl
                  ref={searchInputRef}
                  type="search"
                  size="sm"
                  className="symbol-palette-search"
                  aria-label={t('search')}
                  placeholder={t('symbol_palette_search_placeholder')}
                  spellCheck={false}
                  autoComplete="off"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  onKeyDown={handleSearchKeyDown}
                />
              </div>
            </div>
            <div className="symbol-palette-close-button-outer">
              <OLIconButton
                className="symbol-palette-close-button"
                variant="ghost"
                icon="close"
                accessibilityLabel={t('close')}
                size="sm"
                onClick={() => setShowSymbolPalette(false)}
              />
            </div>
          </div>

          <TabPane eventKey={activeTab} className="symbol-palette-body">
            <SymbolGrid
              symbols={displayedSymbols}
              activeIndex={activeIndex}
              onActiveIndexChange={setActiveIndex}
              onColumnsChange={setGridColumns}
              showActiveHighlight={keyboardMode}
              isPinned={isPinned}
              onSelect={handleSelect}
              onTogglePin={togglePin}
              onPreviewEntry={handlePreviewEntry}
              onPreviewEnd={handlePreviewEnd}
              scrollResetKey={`${activeTab}\0${query}`}
              emptyMessage={emptyMessage}
              ariaLabel={activeTabLabel}
            />
          </TabPane>

          <div className="symbol-palette-footer">
            {previewEntry ? (
              <>
                <code className="symbol-palette-footer-cmd">
                  {previewEntry.snippet ?? previewEntry.cmd}
                </code>
                <span className="symbol-palette-footer-name">
                  {previewEntry.name}
                </span>
                {previewEntry.pkg && (
                  <span
                    className={
                      previewEntry.safeAutoImport &&
                      isCompilerSupported(previewEntry, activeCompiler)
                        ? 'symbol-palette-footer-pkg'
                        : 'symbol-palette-footer-pkg symbol-palette-footer-pkg--warn'
                    }
                  >
                    \usepackage&#123;{previewEntry.pkg}&#125;
                  </span>
                )}
                {!isCompilerSupported(previewEntry, activeCompiler) && (
                  <span className="symbol-palette-footer-compiler">
                    XeLaTeX / LuaLaTeX
                  </span>
                )}
              </>
            ) : (
              <span className="symbol-palette-footer-name">
                {t('symbol_palette_explanation')}
              </span>
            )}
            <OLTooltip
              id="symbol-palette-quick-picker"
              description={t('symbol_palette_quick_picker_title')}
            >
              <button
                type="button"
                className="symbol-palette-footer-shortcut"
                data-symbol-quick-picker-trigger="true"
                aria-label={`${t('symbol_palette_quick_picker_title')} (Alt+S)`}
                onClick={() => {
                  window.dispatchEvent(
                    new CustomEvent('editor:open-symbol-quick-picker', {
                      detail: { toggle: true },
                    })
                  )
                }}
              >
                Alt+S
              </button>
            </OLTooltip>
          </div>
        </div>
      </div>
    </TabContainer>
  )
}
