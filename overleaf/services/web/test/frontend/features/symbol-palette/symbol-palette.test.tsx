import { expect } from 'chai'
import sinon from 'sinon'
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react'
import { getTooltip } from '@codemirror/view'
import { pickerTooltip } from '@modules/symbol-palette/frontend/js/editor/quickPickerTooltip'
import { extension as symbolPalette } from '@modules/symbol-palette/frontend/js/entry/extension-symbol-palette'
import { EditorView, keymap } from '@codemirror/view'
import { EditorState, StateEffect } from '@codemirror/state'
import SymbolPalette from '@/features/ide-react/components/editor/symbol-palette-pane'
import * as EditorContext from '@/shared/context/editor-context'
import * as EditorProperties from '@/features/ide-react/context/editor-properties-context'
import { EditorViewContext } from '@/features/ide-react/context/editor-view-context'
import { CodeMirrorViewContext } from '@/features/source-editor/components/codemirror-context'
import { EditorOpenDocContext } from '@/features/ide-react/context/editor-open-doc-context'
import { PermissionsContext } from '@/features/ide-react/context/permissions-context'
import { ProjectContext } from '@/shared/context/project-context'
import { defaultSettings, UserSettingsContext } from '@/shared/context/user-settings-context'
import SymbolQuickPickerHost from '@modules/symbol-palette/frontend/js/entry/component-symbol-quick-picker'
import QuickPickerModal from '@modules/symbol-palette/frontend/js/components/QuickPickerModal'
import { SymbolEntry } from '@modules/symbol-palette/frontend/js/data/types'
import { SymbolGrid } from '@modules/symbol-palette/frontend/js/components/SymbolGrid'
import { SYMBOLS } from '@modules/symbol-palette/frontend/js/data/symbols'
import type { DocId } from '@ol-types/project-settings'

function WithPackageAutoImport({ children }: React.PropsWithChildren) {
  return (
    <UserSettingsContext.Provider value={{
      userSettings: { ...defaultSettings, symbolPaletteAutoImport: true },
      setUserSettings: sinon.stub(),
    }}>
      {children}
    </UserSettingsContext.Provider>
  )
}

describe('<SymbolPalette />', function () {
  const insertSymbol = sinon.stub()
  const setShowSymbolPalette = sinon.stub()

  beforeEach(function () {
    window.localStorage.clear()
    insertSymbol.resetHistory()
    setShowSymbolPalette.resetHistory()
    sinon
      .stub(EditorContext, 'useEditorContext')
      .returns({ insertSymbol } as never)
    sinon.stub(EditorProperties, 'useEditorPropertiesContext').returns({
      setShowSymbolPalette,
    } as never)
  })

  afterEach(function () {
    cleanup()
    sinon.restore()
    window.localStorage.clear()
  })

  it('uses one shared tooltip for symbol and pin hover without changing focus or actions', async function () {
    const onSelect = sinon.stub()
    const onTogglePin = sinon.stub()
    const onPreviewEntry = sinon.stub()
    const entry = SYMBOLS.find((symbol) => symbol.cmd === '\\alpha')!
    render(
      <SymbolGrid
        symbols={[entry]}
        activeIndex={0}
        onActiveIndexChange={sinon.stub()}
        isPinned={() => false}
        onSelect={onSelect}
        onTogglePin={onTogglePin}
        onPreviewEntry={onPreviewEntry}
        emptyMessage="Empty"
        ariaLabel="Symbols"
      />
    )
    const symbol = screen.getByRole('button', { name: /\\alpha —/ })
    const pin = screen.getByRole('button', { name: /Pin.*\\alpha/i })
    expect(symbol.hasAttribute('title')).to.equal(false)
    expect(pin.hasAttribute('title')).to.equal(false)
    fireEvent.mouseOver(symbol)
    expect((await screen.findByRole('tooltip')).textContent).to.contain(
      '\\alpha'
    )
    expect(onPreviewEntry).to.have.been.calledWith(entry, 'hover')
    fireEvent.mouseOut(symbol, { relatedTarget: pin })
    fireEvent.mouseOver(pin, { relatedTarget: symbol })
    await waitFor(() =>
      expect(screen.getByRole('tooltip').textContent).to.match(/pin/i)
    )
    fireEvent.click(pin)
    expect(onTogglePin).to.have.been.calledWith(entry.id)
    await waitFor(() => expect(screen.queryByRole('tooltip')).to.equal(null))
    symbol.focus()
    expect((await screen.findByRole('tooltip')).textContent).to.contain(
      '\\alpha'
    )
    expect(document.activeElement).to.equal(symbol)
    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('tooltip')).to.equal(null))
    expect(document.activeElement).to.equal(symbol)
    fireEvent.click(symbol)
    expect(onSelect).to.have.been.calledWith(entry)
  })

  it('fits a multi-line package hint to the longest line and remeasures on resize', async function () {
    // JSDOM has no layout engine. Supply line boxes to check the width policy.
    const range = document.createRange()
    let widths = [145.2, 159.1]
    Object.defineProperty(range, 'getClientRects', {
      value: () => widths.map(width => ({ width })),
    })
    sinon.stub(document, 'createRange').returns(range)
    const entry = { ...SYMBOLS[0], cmd: '\\checkmark', name: 'Check mark', pkg: 'amssymb' }
    render(
      <SymbolGrid
        symbols={[entry]}
        activeIndex={0}
        onActiveIndexChange={sinon.stub()}
        isPinned={() => false}
        onSelect={sinon.stub()}
        onTogglePin={sinon.stub()}
        emptyMessage="Empty"
        ariaLabel="Symbols"
      />
    )
    fireEvent.mouseOver(screen.getByRole('button', { name: /\\checkmark —/ }))
    const hint = await screen.findByRole('tooltip')
    expect(hint.textContent).to.equal('\\checkmark — Check mark\n(\\usepackage{amssymb})')
    const text = hint.querySelector<HTMLElement>('.tooltip-inner > span')!
    expect(text.style.inlineSize).to.equal('160px')
    widths = [84, 92, 87]
    fireEvent(window, new Event('resize'))
    expect(text.style.inlineSize).to.equal('92px')
  })

  it('filters by category and query and inserts a symbol', async function () {
    render(<SymbolPalette />)

    const recent = await screen.findByRole('tab', { name: 'Recent' })
    fireEvent.click(recent)
    recent.focus()
    fireEvent.keyDown(recent, { key: 'ArrowRight' })
    screen.getByRole('tab', { name: 'In This Doc', selected: true })
    fireEvent.keyDown(screen.getByRole('tab', { name: 'In This Doc' }), {
      key: 'ArrowRight',
    })
    screen.getByRole('tab', { name: 'Greek', selected: true })
    screen.getByRole('tabpanel', { name: 'Greek' })

    fireEvent.change(screen.getByRole('searchbox'), {
      target: { value: 'alpha' },
    })
    const alphaBtn = await screen.findByRole('button', {
      name: /^\\alpha — Greek small letter alpha$/,
    })
    fireEvent.click(alphaBtn)
    expect(insertSymbol).to.have.been.calledOnce
    expect((insertSymbol.firstCall.args[0] as SymbolEntry).cmd).to.equal(
      '\\alpha'
    )

    fireEvent.click(screen.getByRole('tab', { name: 'Arrows' }))
    screen.getByText('No symbols found')
  })

  it('keeps recently used symbols when reopened and closes the drawer', async function () {
    const { unmount } = render(<SymbolPalette />)
    await screen.findByRole('searchbox')

    fireEvent.change(screen.getByRole('searchbox'), {
      target: { value: 'alpha' },
    })
    fireEvent.click(
      await screen.findByRole('button', {
        name: /^\\alpha — Greek small letter alpha$/,
      })
    )
    unmount()

    render(<SymbolPalette />)
    fireEvent.click(await screen.findByRole('tab', { name: 'Recent' }))
    await screen.findByRole('button', {
      name: /^\\alpha — Greek small letter alpha$/,
    })
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(setShowSymbolPalette).to.have.been.calledWith(false)
  })

  it('pins via right-click, scans active EditorView for In This Doc, and filters by @amssymb', async function () {
    const view = new EditorView({ doc: '$\\varnothing + \\alpha$' })
    try {
      render(
        <EditorViewContext.Provider value={{ view, setView: sinon.stub() }}>
          <SymbolPalette />
        </EditorViewContext.Provider>
      )

      const search = await screen.findByRole('searchbox')
      fireEvent.change(search, { target: { value: '@amssymb empty' } })
      const varnothingBtn = await screen.findByRole('button', {
        name: /\\varnothing.*\\usepackage\{amssymb\}/,
      })
      fireEvent.contextMenu(varnothingBtn)

      fireEvent.change(search, { target: { value: '' } })
      fireEvent.click(screen.getByRole('tab', { name: 'Pinned' }))
      await screen.findByRole('button', {
        name: /\\varnothing.*\\usepackage\{amssymb\}/,
      })

      fireEvent.click(screen.getByRole('tab', { name: 'In This Doc' }))
      await screen.findByRole('button', {
        name: /^\\alpha — Greek small letter alpha$/,
      })
      await screen.findByRole('button', {
        name: /\\varnothing.*\\usepackage\{amssymb\}/,
      })
    } finally {
      view.destroy()
    }
  })

  it('clears hover previews on leave but keeps keyboard previews in QuickPickerModal', async function () {
    render(<QuickPickerModal editorView={null} onClose={sinon.stub()} />)
    const search = await screen.findByRole('searchbox')
    fireEvent.change(search, { target: { value: 'alpha' } })
    const symbol = await screen.findByRole('button', {
      name: /^\\alpha — Greek small letter alpha$/,
    })
    const footer = document.querySelector('.symbol-quick-picker-footer')!
    fireEvent.mouseOver(symbol)
    expect(footer.textContent).to.contain('Greek small letter alpha')
    fireEvent.mouseLeave(symbol.closest('.symbol-palette-tile-wrap')!)
    expect(footer.textContent).to.not.contain('Greek small letter alpha')
    const outlinedTile = () => document.querySelector('.symbol-palette-item--active')
    expect(outlinedTile()).to.equal(null)

    fireEvent.mouseOver(symbol)
    fireEvent.keyDown(search, { key: 'ArrowRight' })
    expect(outlinedTile()).not.to.equal(null)
    const keyboardPreview = footer.textContent
    fireEvent.mouseLeave(symbol.closest('.symbol-palette-tile-wrap')!)
    expect(footer.textContent).to.equal(keyboardPreview)
    fireEvent.mouseOver(symbol)
    fireEvent.mouseLeave(symbol.closest('.symbol-palette-tile-wrap')!)
    expect(outlinedTile()).to.equal(null)
  })

  it('supports keyboard navigation, Enter insertion, and Escape dismissal in QuickPickerModal', async function () {
    const onClose = sinon.stub()
    const onSelectSymbol = sinon.stub()
    const view = new EditorView({ doc: 'test' })

    try {
      render(
        <QuickPickerModal
          editorView={view}
          onClose={onClose}
          onSelectSymbol={onSelectSymbol}
        />
      )

      const search = await screen.findByRole('searchbox')
      fireEvent.change(search, { target: { value: 'alpha' } })
      await screen.findByRole('button', {
        name: /^\\alpha — Greek small letter alpha$/,
      })

      fireEvent.keyDown(search, { key: 'ArrowRight' })
      await waitFor(() => {
        const active = document.querySelector('[data-active="true"]')
        expect(active).to.not.equal(null)
      })
      fireEvent.keyDown(search, { key: 'Enter' })
      expect(onSelectSymbol).to.have.been.calledOnce
      expect(onClose).to.have.been.calledOnce

      onClose.resetHistory()
      fireEvent.keyDown(search, { key: 'Escape' })
      expect(onClose).to.have.been.calledOnce
    } finally {
      view.destroy()
    }
  })

  it('uses symbol-palette tabs in QuickPickerModal, resets scroll on category switch, and handles tab keyboard navigation', async function () {
    const onClose = sinon.stub()
    const onSelectSymbol = sinon.stub()
    const view = new EditorView({ doc: 'test' })

    try {
      render(
        <QuickPickerModal
          editorView={view}
          onClose={onClose}
          onSelectSymbol={onSelectSymbol}
        />
      )

      await screen.findByRole('searchbox')
      expect(document.querySelector('.symbol-quick-picker-tabs .symbol-palette-tab-list')).to.not.equal(null)

      const viewport = document.querySelector('.symbol-palette-grid-viewport') as HTMLElement
      viewport.scrollTop = 240
      expect(viewport.scrollTop).to.equal(240)

      const greekTab = screen.getByRole('tab', { name: 'Greek' })
      fireEvent.click(greekTab)
      expect(greekTab.getAttribute('aria-selected')).to.equal('true')
      expect(screen.getByRole('tabpanel', { name: 'Greek' })).to.not.equal(null)
      expect(viewport.scrollTop).to.equal(0)

      // Tab keyboard navigation must switch tabs without moving grid selection
      greekTab.focus()
      fireEvent.keyDown(greekTab, { key: 'ArrowRight' })
      const arrowsTab = screen.getByRole('tab', { name: 'Arrows' })
      expect(arrowsTab.getAttribute('aria-selected')).to.equal('true')

      // Category-specific empty states when clicking Pinned / Recent / In This Doc
      fireEvent.click(screen.getByRole('tab', { name: 'Pinned' }))
      screen.getByText('Right-click or star any symbol to pin it here')

      fireEvent.click(screen.getByRole('tab', { name: 'Recent' }))
      screen.getByText('Recently inserted symbols will appear here')

      fireEvent.click(screen.getByRole('tab', { name: 'In This Doc' }))
      screen.getByText('No catalog symbols detected in this document yet')

      // ArrowDown from a tab focuses the grid and Enter inserts once (no bubbling double-insert)
      fireEvent.click(greekTab)
      greekTab.focus()
      fireEvent.keyDown(greekTab, { key: 'ArrowDown' })
      expect(document.activeElement).to.equal(viewport)
      fireEvent.keyDown(viewport, { key: 'Enter' })
      expect(onSelectSymbol).to.have.been.calledOnce
      expect(onClose).to.have.been.calledOnce
    } finally {
      view.destroy()
    }
  })

  it('shows active tile highlight in drawer only on keyboard navigation and measures full grid width', async function () {
    const originalClientWidth = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      'clientWidth'
    )
    const originalResizeObserver = globalThis.ResizeObserver
    const resizeCallbacks: ResizeObserverCallback[] = []

    class MockResizeObserver {
      constructor(cb: ResizeObserverCallback) {
        resizeCallbacks.push(cb)
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    }

    Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
      configurable: true,
      get() {
        if (
          this instanceof HTMLElement &&
          this.classList.contains('symbol-palette-grid-viewport')
        ) {
          return 960
        }
        return 0
      },
    })
    globalThis.ResizeObserver =
      MockResizeObserver as unknown as typeof ResizeObserver

    try {
      render(<SymbolPalette />)
      const search = await screen.findByRole('searchbox')

      // Upstream header wrappers and all 11 tabs are rendered in full
      expect(
        document.querySelector('.symbol-palette-header-group')
      ).to.not.equal(null)
      expect(
        document.querySelector('.symbol-palette-close-button-outer')
      ).to.not.equal(null)

      const tabList = document.querySelector('.symbol-palette-tab-list')
      expect(tabList).to.not.equal(null)
      const tabNames = Array.from(
        tabList?.querySelectorAll('[role="tab"]') ?? []
      ).map((el) => el.textContent)
      expect(tabNames).to.deep.equal([
        'All',
        'Pinned',
        'Recent',
        'In This Doc',
        'Greek',
        'Arrows',
        'Operators',
        'Relations',
        'Logic & Sets',
        'Delimiters & Accents',
        'Templates',
        'Dingbats & Teaching',
        'Phonetics / IPA',
        'Text & Misc',
      ])

      // Mouse browsing: no glued active border on initial load
      expect(document.querySelector('[data-active="true"]')).to.equal(null)

      // Wide viewport (960px): rows use CSS grid repeat(19, minmax(0, 1fr))
      const firstRow = document.querySelector(
        '.symbol-palette-grid-row'
      ) as HTMLElement | null
      expect(firstRow).to.not.equal(null)
      expect(firstRow?.children.length).to.equal(19)
      expect(firstRow?.style.gridTemplateColumns).to.equal(
        'repeat(19, minmax(0, 1fr))'
      )

      // ResizeObserver contentRect.width is already content-box (must NOT double-subtract padding):
      // contentWidth=500 -> floor((500 + 8) / 50) = 10 columns
      expect(resizeCallbacks.length).to.be.greaterThan(0)
      const viewport = document.querySelector(
        '.symbol-palette-grid-viewport'
      ) as Element
      for (const cb of resizeCallbacks) {
        cb(
          [
            {
              target: viewport,
              contentRect: { width: 500, height: 220 } as DOMRectReadOnly,
            } as ResizeObserverEntry,
          ],
          {} as ResizeObserver
        )
      }
      await waitFor(() => {
        const updatedRow = document.querySelector(
          '.symbol-palette-grid-row'
        ) as HTMLElement | null
        expect(updatedRow?.style.gridTemplateColumns).to.equal(
          'repeat(10, minmax(0, 1fr))'
        )
        expect(updatedRow?.children.length).to.equal(10)
      })

      // Arrow navigation activates keyboard highlight
      fireEvent.keyDown(search, { key: 'ArrowRight' })
      await waitFor(() => {
        expect(document.querySelector('[data-active="true"]')).to.not.equal(
          null
        )
      })
    } finally {
      globalThis.ResizeObserver = originalResizeObserver
      if (originalClientWidth) {
        Object.defineProperty(
          HTMLElement.prototype,
          'clientWidth',
          originalClientWidth
        )
      } else {
        delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth
      }
    }
  })

  it('inserts a symbol without adding a package or math delimiters by default', function () {
    const doc = '\\documentclass{article}\n\\begin{document}\n'
    const view = new EditorView({ doc, selection: { anchor: doc.length }, extensions: [symbolPalette()] })
    const entry = SYMBOLS.find(symbol => symbol.cmd === '\\varnothing' && symbol.pkg === 'amssymb')!
    try {
      render(<CodeMirrorViewContext.Provider value={view}><SymbolQuickPickerHost /></CodeMirrorViewContext.Provider>)
      fireEvent(window, new CustomEvent('editor:insert-symbol', { detail: entry }))
      expect(view.state.doc.toString()).to.equal(doc + '\\varnothing')
    } finally {
      cleanup()
      view.destroy()
    }
  })

  it('asks to add unicode-math for the selected command and shows compiler hint only when active compiler does not support it', async function () {
    const key = 'ol-symbolPaletteAvailable'
    const previous = window.metaAttributesCache.get(key)
    window.metaAttributesCache.set(key, true)
    const view = new EditorView({
      doc: '\\documentclass{article}\n\\begin{document}\n',
      parent: document.body,
      extensions: [symbolPalette()],
    })
    const entry = SYMBOLS.find(symbol => symbol.cmd === '\\mupChi')!
    const insert = () =>
      fireEvent(
        window,
        new CustomEvent('symbol-palette:after-insert', { detail: { entry } })
      )

    const makeProjectCtx = (compiler: 'pdflatex' | 'xelatex') =>
      ({
        projectId: 'p1',
        project: { _id: 'p1', compiler } as never,
        joinProject: sinon.stub(),
        updateProject: sinon.stub(),
        joinedOnce: true,
        projectSnapshot: {} as never,
        tags: [],
        features: {} as never,
        name: 'Test',
      }) as never

    try {
      const { rerender } = render(
        <ProjectContext.Provider value={makeProjectCtx('pdflatex')}>
          <CodeMirrorViewContext.Provider value={view}>
            <SymbolQuickPickerHost />
          </CodeMirrorViewContext.Provider>
        </ProjectContext.Provider>,
        { wrapper: WithPackageAutoImport }
      )
      insert()
      expect(
        await screen.findByText(
          '\\mupChi needs the unicode-math package. Add \\usepackage{unicode-math}?'
        )
      ).to.exist
      expect(
        screen.getByText('Only supports XeLaTeX, LuaLaTeX compiler.')
      ).to.exist

      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))

      rerender(
        <ProjectContext.Provider value={makeProjectCtx('xelatex')}>
          <CodeMirrorViewContext.Provider value={view}>
            <SymbolQuickPickerHost />
          </CodeMirrorViewContext.Provider>
        </ProjectContext.Provider>
      )
      insert()
      expect(
        await screen.findByText(
          '\\mupChi needs the unicode-math package. Add \\usepackage{unicode-math}?'
        )
      ).to.exist
      expect(
        screen.queryByText('Only supports XeLaTeX, LuaLaTeX compiler.')
      ).to.equal(null)
    } finally {
      cleanup()
      view.destroy()
      if (previous === undefined) window.metaAttributesCache.delete(key)
      else window.metaAttributesCache.set(key, previous)
    }
  })

  it('asks before adding a font package even without the drawer or toast host', async function () {
    const key = 'ol-symbolPaletteAvailable'
    const previous = window.metaAttributesCache.get(key)
    window.metaAttributesCache.set(key, true)
    const original = '\\documentclass{article}\n\\begin{document}\n'
    const view = new EditorView({ doc: original, parent: document.body, extensions: [symbolPalette()] })
    const entry = SYMBOLS.find(symbol => symbol.id === 'MnSymbol:filledmedtriangleup')!
    const insert = () => fireEvent(window, new CustomEvent('symbol-palette:after-insert', { detail: { entry } }))
    try {
      render(<CodeMirrorViewContext.Provider value={view}><SymbolQuickPickerHost /></CodeMirrorViewContext.Provider>, { wrapper: WithPackageAutoImport })
      insert()
      const cancel = await screen.findByRole('button', { name: 'Cancel' })
      expect(screen.getByText('\\filledmedtriangleup needs the MnSymbol package. Add \\usepackage{MnSymbol}?')).to.exist
      expect(cancel.closest('.symbol-quick-picker')).not.to.equal(null)
      expect(document.querySelector('.modal-backdrop')).to.equal(null)
      fireEvent.click(cancel)
      expect(view.state.doc.toString()).to.equal(original)
      insert()
      fireEvent.click(await screen.findByRole('button', { name: 'Add' }))
      await waitFor(() => expect(view.state.doc.toString()).to.contain('\\usepackage{MnSymbol}\n\\begin{document}'))
    } finally {
      cleanup()
      view.destroy()
      if (previous === undefined) window.metaAttributesCache.delete(key)
      else window.metaAttributesCache.set(key, previous)
    }
  })

  it('leaves Alt+S to other bindings unless the picker accepts it', function () {
    const fallback = sinon.stub().returns(true)
    const listener = sinon.stub()
    const view = new EditorView({
      parent: document.body,
      extensions: [symbolPalette(), keymap.of([{ key: 'Alt-s', run: fallback }])],
    })
    window.addEventListener('editor:open-symbol-quick-picker', listener)
    try {
      fireEvent.keyDown(view.contentDOM, { key: 's', code: 'KeyS', altKey: true })
      expect(fallback).to.have.been.calledOnce
      expect(listener).to.have.been.calledOnce

      listener.callsFake((event: Event) => event.preventDefault())
      fireEvent.keyDown(view.contentDOM, { key: 's', code: 'KeyS', altKey: true })
      expect(fallback).to.have.been.calledOnce

      view.dispatch({ effects: StateEffect.appendConfig.of(EditorState.readOnly.of(true)) })
      fireEvent.keyDown(view.contentDOM, { key: 's', code: 'KeyS', altKey: true })
      expect(fallback).to.have.been.calledTwice
      expect(listener).to.have.been.calledTwice
    } finally {
      window.removeEventListener('editor:open-symbol-quick-picker', listener)
      view.destroy()
    }
  })

  it('opens and toggles QuickPickerModal in an editor tooltip via Alt+S variants and footer button', async function () {
    window.metaAttributesCache?.delete('ol-symbolPaletteAvailable')
    const meta = document.createElement('meta')
    meta.name = 'ol-symbolPaletteAvailable'
    meta.dataset.type = 'boolean'
    meta.setAttribute('content', '')
    document.head.appendChild(meta)

    const view = new EditorView({ doc: 'hello', parent: document.body, extensions: [symbolPalette()] })

    try {
      render(
        <PermissionsContext.Provider
          value={{
            read: true,
            write: true,
            admin: false,
            comment: true,
            resolveOwnComments: false,
            resolveAllComments: false,
            trackedWrite: true,
            labelVersion: true,
          }}
        >
          <EditorOpenDocContext.Provider
            value={{
              currentDocumentId: 'doc-1' as DocId,
              openDocName: 'main.tex',
              currentDocument: null,
              setCurrentDocumentId: sinon.stub(),
              setOpenDocName: sinon.stub(),
              setCurrentDocument: sinon.stub(),
            }}
          >
            <EditorViewContext.Provider value={{ view, setView: sinon.stub() }}>
              <CodeMirrorViewContext.Provider value={view}>
                <div data-testid="editor-wrapper">
                  <SymbolQuickPickerHost />
                </div>
                <SymbolPalette />
              </CodeMirrorViewContext.Provider>
            </EditorViewContext.Provider>
          </EditorOpenDocContext.Provider>
        </PermissionsContext.Provider>
      )

      // Wait for drawer mount
      const shortcutBtn = await screen.findByRole('button', {
        name: /Quick symbol picker.*Alt\+S/i,
      })

      expect(shortcutBtn.hasAttribute('title')).to.equal(false)
      fireEvent.mouseOver(shortcutBtn)
      expect((await screen.findByRole('tooltip')).textContent).to.match(
        /Quick symbol picker/i
      )
      fireEvent.mouseOut(shortcutBtn)

      // A shortcut outside the editor must not open a picker.
      fireEvent.keyDown(document.body, { altKey: true, code: 'KeyS', key: 's' })
      expect(screen.queryByRole('dialog')).to.equal(null)
      fireEvent.keyDown(view.contentDOM, { altKey: true, code: 'KeyS', key: 's' })
      const dialog1 = await screen.findByRole('dialog')
      expect(dialog1.parentElement?.classList.contains('symbol-picker-tooltip')).to.equal(true)

      // CodeMirror re-reads the anchor and pane on scroll and split-pane resize.
      const tooltip = view.state.field(pickerTooltip)!
      const card = getTooltip(view, tooltip)!
      const rect = (x: number, y: number, w: number, h: number) =>
        new window.DOMRect(x, y, w, h)
      const cursor = sinon.stub(view, 'coordsAtPos').returns(rect(450, 200, 1, 18))
      const pane = sinon.stub(view.scrollDOM, 'getBoundingClientRect').returns(rect(32, 40, 440, 500))
      const space = rect(0, 40, 1000, 500)
      expect(card.getCoords!(tooltip.pos).top).to.equal(200)
      // The picker may extend over neighbouring panes, so it measures the window
      card.positioned!(space)
      expect(card.dom.style.getPropertyValue('--ai-floating-max-width')).to.equal('968px')
      expect(card.dom.style.getPropertyValue('--ai-floating-pane-max')).to.equal('534px')
      cursor.returns(rect(450, 120, 1, 18))
      pane.returns(rect(32, 40, 340, 500))
      expect(card.getCoords!(tooltip.pos).top).to.equal(120)
      card.positioned!(rect(0, 40, 800, 500))
      expect(card.dom.style.getPropertyValue('--ai-floating-max-width')).to.equal('768px')

      // Pressing Alt+S again toggles closed
      fireEvent.keyDown(dialog1, {
        altKey: true,
        shiftKey: true,
        code: 'KeyS',
        key: 'S',
      })
      await waitFor(() => {
        expect(screen.queryByRole('dialog')).to.equal(null)
      })

      // 2. Alt+Shift+S opens it back up
      fireEvent.keyDown(view.contentDOM, {
        altKey: true,
        shiftKey: true,
        code: 'KeyS',
        key: 'S',
      })
      expect(await screen.findByRole('dialog')).to.not.equal(null)

      // Toggle closed via macOS Option+S (key: 'ß', code: 'KeyS')
      fireEvent.keyDown(screen.getByRole('dialog'), { altKey: true, code: 'KeyS', key: 'ß' })
      await waitFor(() => {
        expect(screen.queryByRole('dialog')).to.equal(null)
      })

      // Open from the editor again.
      fireEvent.keyDown(view.contentDOM, { altKey: true, code: 'KeyS', key: 's' })
      expect(await screen.findByRole('dialog')).to.not.equal(null)

      // Toggle closed cleanly by clicking the Alt+S footer button
      fireEvent.mouseDown(shortcutBtn)
      fireEvent.click(shortcutBtn)
      await waitFor(() => {
        expect(screen.queryByRole('dialog')).to.equal(null)
      })

      // Clicking Alt+S footer button opens QuickPickerModal
      fireEvent.mouseDown(shortcutBtn)
      fireEvent.click(shortcutBtn)
      expect(await screen.findByRole('dialog')).to.not.equal(null)
    } finally {
      view.destroy()
      meta.remove()
      window.metaAttributesCache?.delete('ol-symbolPaletteAvailable')
    }
  })

  it('shows amssymb conflict warning in QuickPickerModal when loading stix with amssymb present', async function () {
    const key = 'ol-symbolPaletteAvailable'
    const previous = window.metaAttributesCache.get(key)
    window.metaAttributesCache.set(key, true)
    const view = new EditorView({
      doc: '\\documentclass{article}\n\\usepackage{amssymb}\n\\begin{document}\n',
      parent: document.body,
      extensions: [symbolPalette()],
    })
    const stixEntry = SYMBOLS.find(symbol => symbol.pkg === 'stix')!

    try {
      render(
        <CodeMirrorViewContext.Provider value={view}>
          <SymbolQuickPickerHost />
        </CodeMirrorViewContext.Provider>,
        { wrapper: WithPackageAutoImport }
      )
      fireEvent(
        window,
        new CustomEvent('symbol-palette:after-insert', { detail: { entry: stixEntry } })
      )
      expect(
        await screen.findByText(
          `${stixEntry.cmd} needs the stix package. Add \\usepackage{stix}?`
        )
      ).to.exist
      expect(
        screen.getByText('Loading stix may conflict with amssymb.')
      ).to.exist
    } finally {
      cleanup()
      view.destroy()
      if (previous === undefined) window.metaAttributesCache.delete(key)
      else window.metaAttributesCache.set(key, previous)
    }
  })

  it('displays custom \\newcommand and \\DeclareMathOperator macros in In This Doc and search', async function () {
    const view = new EditorView({
      doc: [
        '\\newcommand{\\R}{\\mathbb{R}}',
        '\\newcommand{\\norm}[1]{\\left\\| #1 \\right\\|}',
        '\\DeclareMathOperator*{\\argmin}{arg\\,min}',
      ].join('\n'),
    })
    try {
      render(
        <EditorViewContext.Provider value={{ view, setView: sinon.stub() }}>
          <SymbolPalette />
        </EditorViewContext.Provider>
      )

      const search = await screen.findByRole('searchbox')
      fireEvent.click(screen.getByRole('tab', { name: 'In This Doc' }))

      const normBtn = await screen.findByRole('button', {
        name: /\\norm — Macro \(1 arg\): \\left\\\| #1 \\right\\\|/,
      })
      expect(normBtn).to.exist
      expect(
        screen.getByRole('button', { name: /\\R — Macro: \\mathbb\{R\}/ })
      ).to.exist
      expect(
        screen.getByRole('button', { name: /\\argmin — Operator: arg\\,min/ })
      ).to.exist

      fireEvent.click(normBtn)
      expect(insertSymbol).to.have.been.calledOnce
      expect((insertSymbol.firstCall.args[0] as SymbolEntry).snippet).to.equal(
        '\\norm{$1}'
      )

      // Searchable from All tab too
      fireEvent.click(screen.getByRole('tab', { name: 'All' }))
      fireEvent.change(search, { target: { value: 'argmin' } })
      await screen.findByRole('button', {
        name: /\\argmin — Operator: arg\\,min/,
      })
    } finally {
      view.destroy()
    }
  })
})
