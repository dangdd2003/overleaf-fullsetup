import { createElement, useMemo } from 'react'
import { expect } from 'chai'
import { cleanup, render, act } from '@testing-library/react'
import { EditorView } from '@codemirror/view'
import { ProjectContext } from '@/shared/context/project-context'
import { SYMBOLS } from '../../frontend/js/data/symbols'
import {
  createSymbolSearchIndex,
  searchSymbolIndex,
  useSymbolSearch,
} from '../../frontend/js/hooks/useSymbolSearch'
import {
  extractCustomMacros,
  useCustomProjectSymbols,
  extractDocumentMacros,
  resolveDocumentSymbolEntries,
  useProjectSymbols,
} from '../../frontend/js/hooks/useProjectSymbols'
import {
  MAX_RECENT_SYMBOLS,
  PINNED_STORAGE_KEY,
  RECENT_STORAGE_KEY,
  useSymbolPrefs,
} from '../../frontend/js/hooks/useSymbolPrefs'

describe('symbol palette hooks & search engine', function () {
  afterEach(function () {
    cleanup()
    window.localStorage.clear()
  })

  it('supports exact Unicode glyph, macro prefix, alias, and @package search with tier ranking', function () {
    const index = createSymbolSearchIndex(SYMBOLS)

    const forallHits = searchSymbolIndex(index, '∀')
    expect(forallHits[0]?.cmd).to.equal('\\forall')

    const otimesHits = searchSymbolIndex(index, '⊗')
    expect(otimesHits[0]?.cmd).to.equal('\\otimes')

    const subHits = searchSymbolIndex(index, 'sub')
    const subCmds = subHits.slice(0, 10).map(s => s.cmd)
    expect(subCmds).to.include('\\subset')
    expect(subCmds).to.include('\\subseteq')

    const impliesHits = searchSymbolIndex(index, 'implies')
    expect(impliesHits.slice(0, 5).map(s => s.cmd)).to.include('\\Rightarrow')

    const iffHits = searchSymbolIndex(index, 'iff')
    expect(iffHits.slice(0, 5).map(s => s.cmd)).to.include('\\Leftrightarrow')

    const contradictionHits = searchSymbolIndex(index, 'contradiction')
    expect(contradictionHits.slice(0, 5).map(s => s.cmd)).to.include('\\lightning')

    const pkgOnlyHits = searchSymbolIndex(index, '@stmaryrd')
    expect(pkgOnlyHits.length).to.be.greaterThan(0)
    expect(pkgOnlyHits.every(s => s.pkg === 'stmaryrd')).to.equal(true)

    const pkgAndText = searchSymbolIndex(index, '@amssymb empty')
    expect(pkgAndText.some(s => s.cmd === '\\varnothing')).to.equal(true)
    expect(pkgAndText.every(s => s.pkg === 'amssymb')).to.equal(true)
  })

  it('searches the full generated catalog in <10ms on average', function () {
    const index = createSymbolSearchIndex(SYMBOLS)
    const queries = [
      'alpha',
      'sub',
      'implies',
      '∀',
      '@amssymb',
      '@stmaryrd arrow',
      'double right arrow',
      'empty set',
    ]

    // Warm up JIT
    for (let w = 0; w < 5; w++) {
      for (const q of queries) {
        searchSymbolIndex(index, q)
      }
    }

    const iterations = 50
    const start = performance.now()
    for (let i = 0; i < iterations; i++) {
      for (const q of queries) {
        searchSymbolIndex(index, q)
      }
    }
    const elapsed = performance.now() - start
    const avgMs = elapsed / (iterations * queries.length)
    // eslint-disable-next-line no-console
    console.log(
      `    Search benchmark (${SYMBOLS.length} symbols): avg=${avgMs.toFixed(3)}ms per query`
    )
    expect(avgMs).to.be.lessThan(10)
  })

  it('extracts document macros while ignoring comments and refreshes via debounced hook', async function () {
    const macros = extractDocumentMacros(
      '% \\forbidden\n$\\alpha + \\beta + \\alpha + \\varnothing$\n\\% escaped'
    )
    expect(macros[0]).to.equal('\\alpha')
    expect(macros).to.include('\\beta')
    expect(macros).to.include('\\varnothing')
    expect(macros).not.to.include('\\forbidden')

    const view = new EditorView({ doc: '$\\alpha$' })
    let latest: string[] = []

    function Probe() {
      const items = useProjectSymbols(SYMBOLS, view, 20)
      latest = items.map(s => s.cmd)
      return null
    }

    render(createElement(Probe))
    expect(latest).to.deep.equal(['\\alpha'])

    act(() => {
      view.dispatch({ changes: { from: 7, to: 7, insert: ' + \\beta' } })
      window.dispatchEvent(new Event('editor:symbol-palette-doc-change'))
    })

    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 80))
    })
    expect(latest).to.include('\\alpha')
    expect(latest).to.include('\\beta')
    view.destroy()
  })

  it('persists pinned symbols and caps recent symbols at 32 in localStorage', function () {
    let api!: ReturnType<typeof useSymbolPrefs>

    function PrefsProbe() {
      api = useSymbolPrefs(SYMBOLS)
      return null
    }

    const { unmount } = render(createElement(PrefsProbe))

    act(() => {
      api.togglePin('latex:alpha')
      api.togglePin('amssymb:varnothing')
    })
    expect(api.isPinned('latex:alpha')).to.equal(true)
    expect(api.pinnedSymbols.map(s => s.id)).to.deep.equal([
      'amssymb:varnothing',
      'latex:alpha',
    ])

    act(() => {
      for (let i = 0; i < 40; i++) {
        api.recordRecent(SYMBOLS[i].id)
      }
      // Re-record an older one to move it to front without increasing count
      api.recordRecent(SYMBOLS[10].id)
    })

    expect(api.recentIds.length).to.equal(MAX_RECENT_SYMBOLS)
    expect(api.recentIds[0]).to.equal(SYMBOLS[10].id)

    unmount()
    const storedPinned = JSON.parse(
      window.localStorage.getItem(PINNED_STORAGE_KEY) || '[]'
    )
    const storedRecent = JSON.parse(
      window.localStorage.getItem(RECENT_STORAGE_KEY) || '[]'
    )
    expect(storedPinned).to.deep.equal(['amssymb:varnothing', 'latex:alpha'])
    expect(storedRecent).to.have.length(MAX_RECENT_SYMBOLS)

    render(createElement(PrefsProbe))
    expect(api.isPinned('latex:alpha')).to.equal(true)
    expect(api.recentIds[0]).to.equal(SYMBOLS[10].id)
  })

  it('reuses document symbols and the search index after prose edits', async function () {
    const catalog = [SYMBOLS.find(s => s.cmd === '\\alpha')!]
    const view = new EditorView({ doc: '\\newcommand{\\foo}{A} prose' })
    let docSymbols: ReturnType<typeof useProjectSymbols> = []
    let custom: ReturnType<typeof useCustomProjectSymbols> = []
    let indexedSymbols: typeof catalog = []
    function Probe() {
      docSymbols = useProjectSymbols(catalog, view, 10)
      custom = useCustomProjectSymbols(docSymbols)
      const searchCatalog = useMemo(() => [...custom, ...catalog], [custom])
      indexedSymbols = searchCatalog
      useSymbolSearch(searchCatalog, 'foo')
      return null
    }
    render(createElement(Probe))
    const originalDoc = docSymbols
    const originalCustom = custom
    const originalIndexInput = indexedSymbols
    const edit = async (insert: string) => {
      act(() => {
        view.dispatch({ changes: { from: view.state.doc.length, insert } })
        window.dispatchEvent(new Event('editor:symbol-palette-doc-change'))
      })
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 40)) })
    }
    await edit(' more prose')
    expect(docSymbols).to.equal(originalDoc)
    expect(custom).to.equal(originalCustom)
    expect(indexedSymbols).to.equal(originalIndexInput)
    await edit(' \\alpha')
    expect(docSymbols).not.to.equal(originalDoc)
    expect(custom).to.equal(originalCustom)
    expect(indexedSymbols).to.equal(originalIndexInput)
    await edit(' \\renewcommand{\\foo}{B}')
    expect(custom).not.to.equal(originalCustom)
    expect(custom[0].customMacro?.definition).to.equal('B')
    expect(indexedSymbols).not.to.equal(originalIndexInput)
    view.destroy()
  })

  it('isolates custom macro preferences by project while sharing catalog preferences', function () {
    const cmdMap = new Map(SYMBOLS.map(s => [s.cmd, s]))
    const macroA = resolveDocumentSymbolEntries('\\newcommand{\\foo}{A}', cmdMap)[0]
    const macroB = resolveDocumentSymbolEntries('\\newcommand{\\foo}{B}', cmdMap)[0]
    let api!: ReturnType<typeof useSymbolPrefs>
    function Probe({ macro }: { macro: typeof macroA }) {
      const symbols = useMemo(() => [macro, ...SYMBOLS], [macro])
      api = useSymbolPrefs(symbols)
      return null
    }
    const surface = (projectId: string, macro: typeof macroA) =>
      createElement(ProjectContext.Provider, {
        value: { projectId } as NonNullable<React.ContextType<typeof ProjectContext>>,
      }, createElement(Probe, { macro }))

    const { rerender } = render(surface('project-a', macroA))
    act(() => {
      api.togglePin(macroA.id)
      api.recordRecent(macroA.id)
      api.togglePin('latex:alpha')
    })
    expect(api.pinnedSymbols.map(s => s.id)).to.include(macroA.id)
    expect(api.recentSymbols[0].customMacro?.definition).to.equal('A')

    rerender(surface('project-b', macroB))
    expect(api.isPinned(macroB.id)).to.equal(false)
    expect(api.isPinned('latex:alpha')).to.equal(true)
    expect(api.recentSymbols).to.have.length(0)
    act(() => api.recordRecent(macroB.id))
    expect(api.recentSymbols[0].customMacro?.definition).to.equal('B')

    rerender(surface('project-a', macroA))
    expect(api.isPinned(macroA.id)).to.equal(true)
    expect(api.recentSymbols[0].customMacro?.definition).to.equal('A')
  })

  it('extracts custom macros from active and rootDoc sources and makes them searchable', function () {
    const rootTex = [
      '% \\newcommand{\\ignored}{comment}',
      '\\newcommand{\\R}{\\mathbb{R}}',
      '\\newcommand{\\norm}[1]{\\left\\| #1 \\right\\|}',
      '\\DeclareMathOperator*{\\argmin}{arg\\,min}',
    ].join('\n')
    const activeTex = [
      '\\renewcommand{\\norm}[1]{\\lVert #1 \\rVert}',
      '\\newcommand{\\inner}[2]{\\langle #1, #2 \\rangle}',
      '\\providecommand{\\optfn}[2][default]{#1 + #2}',
      'Use $\\alpha + \\R$',
    ].join('\n')

    const parsed = extractCustomMacros(activeTex)
    expect(parsed.map(d => d.cmd)).to.deep.equal([
      '\\norm',
      '\\inner',
      '\\optfn',
    ])
    expect(parsed[0].arity).to.equal(1)
    expect(parsed[1].arity).to.equal(2)
    expect(parsed[2].hasOptionalArg).to.equal(true)

    const cmdMap = new Map(SYMBOLS.map(s => [s.cmd, s]))
    const resolved = resolveDocumentSymbolEntries(activeTex, cmdMap, rootTex)
    const byCmd = new Map(resolved.map(s => [s.cmd, s]))

    const realR = byCmd.get('\\R')!
    expect(realR.customMacro?.definition).to.equal('\\mathbb{R}')
    expect(realR.name).to.equal('Macro: \\mathbb{R}')
    expect(realR.mode).to.equal('math')

    const norm = byCmd.get('\\norm')!
    // Active file \renewcommand overrides rootDoc definition
    expect(norm.customMacro?.definition).to.equal('\\lVert #1 \\rVert')
    expect(norm.customMacro?.arity).to.equal(1)
    expect(norm.snippet).to.equal('\\norm{$1}')
    expect(norm.name).to.include('1 arg')
    expect(norm.name).to.include('\\lVert #1 \\rVert')

    const inner = byCmd.get('\\inner')!
    expect(inner.snippet).to.equal('\\inner{$1}{$2}')

    const optfn = byCmd.get('\\optfn')!
    expect(optfn.snippet).to.equal('\\optfn[$1]{$2}')

    const argmin = byCmd.get('\\argmin')!
    expect(argmin.katexCmd).to.equal('\\operatorname*{arg\\,min}')

    // Catalog symbol used in activeTex is still included
    expect(byCmd.has('\\alpha')).to.equal(true)

    // Custom macros are searchable via searchSymbolIndex
    const idx = createSymbolSearchIndex(resolved)
    const hits = searchSymbolIndex(idx, 'argmin')
    expect(hits[0]?.cmd).to.equal('\\argmin')
  })
})
