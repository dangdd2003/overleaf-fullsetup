import { expect } from 'chai'
import { ReactNode, useState } from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import fetchMock from 'fetch-mock'
import { EditorSelection, EditorState, Extension } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import customLocalStorage from '@/infrastructure/local-storage'
import { writeSettings, clearSettings, writeFastSettings, clearFastSettings, WRITING_TOOLS_KEY } from '../../../../frontend/js/features/ai-assist/provider-store'
import {
  CodeMirrorStateContext,
  CodeMirrorViewContext,
} from '@/features/source-editor/components/codemirror-context'
import { CommandRegistryProvider } from '@/features/ide-react/context/command-registry-context'
import { EditorPropertiesContext } from '@/features/ide-react/context/editor-properties-context'
import { PermissionsContext } from '@/features/ide-react/context/permissions-context'
import { InsertMenu } from '@/features/ide-react/components/toolbar/insert-menu'
import { useToolbarMenuBarEditorCommands } from '@/features/source-editor/hooks/use-toolbar-menu-editor-commands'
import { LaTeXLanguage } from '@/features/source-editor/languages/latex/latex-language'
import { typst } from '@/features/source-editor/languages/typst'
import { MenuBar } from '@/shared/components/menu-bar/menu-bar'
import { EditorContext } from '@/shared/context/editor-context'
import { LayoutContext } from '@/shared/context/layout-context'
import { equationExtension, equationField } from '../../../../frontend/js/features/ai-assist/equation/session'
import { tableExtension, tableField } from '../../../../frontend/js/features/ai-assist/table/session'
import { openDocName } from '@/features/source-editor/extensions/doc-name'
import TexGptButtonEntry from '../../../../frontend/js/features/ai-assist/entry/component-texgpt-button'
import TexGptButton from '../../../../frontend/js/features/ai-assist/components/texgpt/texgpt-button'
import {
  texGptExtension,
  texGptField,
} from '../../../../frontend/js/features/ai-assist/texgpt/target'
import {
  writingSessionField,
  writingToolsExtension,
} from '../../../../frontend/js/features/ai-assist/writing-tools/extension'
import {
  clearSelectionHistory,
  saveTexGptHistory,
  saveWritingToolHistory,
} from '../../../../frontend/js/features/ai-assist/writing-tools/history-cache'

const CHAT = '/ai-assist/providers/editor'

function setMeta({ enabled = true } = {}) {
  window.metaAttributesCache?.clear()
  document.head.innerHTML = enabled
    ? '<meta name="ol-aiAssistEnabled" data-type="boolean" content=""><meta name="ol-showAiFeatures" data-type="boolean" content="">'
    : ''
}

function ndjson(...chunks: object[]) {
  return {
    body: [...chunks, { type: 'done' }]
      .map(c => JSON.stringify(c) + '\n')
      .join(''),
    headers: { 'Content-Type': 'application/x-ndjson' },
  }
}

function reply(text: string) {
  return ndjson({ type: 'text', text })
}

/** A real EditorView whose state reaches React the way the editor does it. */
function renderEditor(
  doc: string,
  selection: { from: number; to: number },
  ui: ReactNode,
  extensions: Extension = []
) {
  const parent = document.createElement('div')
  document.body.appendChild(parent)
  let publish: (state: EditorState) => void = () => {}
  const view: EditorView = new EditorView({
    state: EditorState.create({
      doc,
      selection: EditorSelection.single(selection.from, selection.to),
      extensions: [writingToolsExtension(), texGptExtension(), extensions],
    }),
    parent,
    dispatchTransactions: transactions => {
      view.update(transactions)
      publish(view.state)
    },
  })

  function Harness() {
    const [state, setState] = useState(view.state)
    publish = setState
    return (
      <CodeMirrorViewContext.Provider value={view}>
        <CodeMirrorStateContext.Provider value={state}>
          {ui}
        </CodeMirrorStateContext.Provider>
      </CodeMirrorViewContext.Provider>
    )
  }

  render(
    <CommandRegistryProvider>
      <LayoutContext.Provider value={{ view: 'editor' } as any}>
        <PermissionsContext.Provider value={{ write: true, trackedWrite: true } as any}>
          <Harness />
        </PermissionsContext.Provider>
      </LayoutContext.Provider>
    </CommandRegistryProvider>
  )
  return view
}

function EditorMenu() {
  useToolbarMenuBarEditorCommands()
  return (
    <MenuBar id="test-toolbar">
      <InsertMenu />
    </MenuBar>
  )
}

function renderInsertMenu(language: Extension = LaTeXLanguage) {
  window.metaAttributesCache.set('ol-ExposedSettings', {})
  return renderEditor(
    'Paper body.',
    { from: 0, to: 5 },
    <EditorContext.Provider value={{ writefullInstance: null } as any}>
      <EditorPropertiesContext.Provider value={{} as any}>
        <EditorMenu />
        <TexGptButtonEntry />
      </EditorPropertiesContext.Provider>
    </EditorContext.Provider>,
    [language, equationExtension(), tableExtension()]
  )
}

function openInsert() {
  const menu = within(screen.getByRole('menubar'))
  fireEvent.click(menu.getByRole('button', { name: 'Insert' }))
}

function openPopup() {
  fireEvent.click(screen.getByRole('button', { name: 'TeXGPT' }))
}

function send(text: string) {
  const input = screen.getByPlaceholderText(/^Ask/)
  fireEvent.change(input, { target: { value: text } })
  fireEvent.keyDown(input, { key: 'Enter' })
}

async function enabled(name: string | RegExp) {
  const button = (await screen.findByRole('button', { name })) as HTMLButtonElement
  await waitFor(() => expect(button.disabled).to.equal(false))
  return button
}

function requestBody(call = 0) {
  return JSON.parse(String(fetchMock.callHistory.calls(CHAT)[call].options.body))
}

describe('texgpt: components', function () {
  beforeEach(function () {
    clearSelectionHistory()
    clearFastSettings()
    setMeta()
    document.body.innerHTML = ''
    customLocalStorage.clear()
    fetchMock.removeRoutes().clearHistory()
    fetchMock.put('/ai-assist/settings', {})
    fetchMock.put('/ai-assist/preferences', { preferences: null })
    writeSettings({
      type: 'anthropic',
      baseUrl: 'https://api.anthropic.com',
      apiKey: 'k',
      model: 'claude',
    })
    customLocalStorage.setItem('ai-assist:consent', true)
  })

  afterEach(function () {
    clearSelectionHistory()
    fetchMock.removeRoutes().clearHistory()
    customLocalStorage.clear()
  })

  it('does not register Insert generators for non-LaTeX files', function () {
    renderInsertMenu([])
    expect(screen.queryByRole('button', { name: 'Insert' })).to.equal(null)
  })

  it('registers Insert generators for Typst files', async function () {
    renderInsertMenu(typst())
    openInsert()
    expect(await screen.findByText('Abstract')).to.exist
    expect(screen.getByText('Keywords')).to.exist
    expect(screen.getByText('Title')).to.exist
  })

  it('does not offer generators while the editor is read-only', function () {
    renderInsertMenu([LaTeXLanguage, EditorState.readOnly.of(true)])
    openInsert()
    expect(screen.queryByText('Keywords')).to.equal(null)
    fireEvent.mouseEnter(screen.getByText('Math'))
    expect(screen.queryByText('From text or image')).to.equal(null)
  })

  it('starts a document generator directly from Insert without replacing the selection', async function () {
    fetchMock.post(CHAT, reply('<latex>New abstract.</latex>'))
    const view = renderInsertMenu()
    openInsert()
    const abstract = await screen.findByText('Abstract')
    const labels = screen.getAllByRole('menuitem').map(item => item.textContent)
    expect(labels.slice(-4)).to.deep.equal(['Comment', 'Abstract', 'Keywords', 'Title'])
    fireEvent.click(abstract)
    const dialog = within(await screen.findByRole('dialog'))
    const insert = await dialog.findByRole('button', { name: 'Insert' })
    await waitFor(() => expect(insert.hasAttribute('disabled')).to.equal(false))
    expect(view.state.doc.toString()).to.equal('Paper body.')
    expect(fetchMock.callHistory.calls(CHAT)).to.have.length(1)
    fireEvent.click(insert)
    expect(view.state.doc.toString()).to.include('\\begin{abstract}')
    expect(view.state.doc.toString()).to.include('Paper')
  })

  it('switches from Keywords to Title without applying the previous result', async function () {
    fetchMock.postOnce(CHAT, reply('<keywords><k>first</k><k>second</k></keywords>'))
    fetchMock.post(CHAT, reply('<titles><t>New title</t><t>Alternative</t></titles>'))
    const view = renderInsertMenu()
    openInsert()
    fireEvent.click(await screen.findByText('Keywords'))
    await screen.findByText('Keywords Generator')
    await waitFor(() => expect(fetchMock.callHistory.calls(CHAT)).to.have.length(1))
    openInsert()
    fireEvent.click(screen.getByText('Title'))
    await screen.findByRole('radio', { name: 'New title' })
    expect(fetchMock.callHistory.calls(CHAT)).to.have.length(2)
    expect(view.state.doc.toString()).to.equal('Paper body.')
  })

  it('keeps the manual 3×3 table action next to the generator', function () {
    const view = renderInsertMenu()
    openInsert()
    fireEvent.mouseEnter(screen.getByText('Table'))
    fireEvent.click(screen.getByText('Insert 3×3 table'))
    expect(view.state.doc.toString()).to.include('\\begin{tabular}{ccc}')
  })

  for (const [name, field] of [
    ['Math', equationField],
    ['Table', tableField],
  ] as const) {
    it(`opens Insert > ${name} > From text or image on the selection`, async function () {
      const view = renderInsertMenu()
      openInsert()
      fireEvent.mouseEnter(screen.getByText(name))
      fireEvent.click(await screen.findByText('From text or image'))
      await waitFor(() => {
        expect(view.state.field(field)?.anchor).to.deep.equal({ from: 0, to: 5 })
      })
    })
  }

  for (const [flag, value] of [
    ['ol-aiAssistEnabled', false],
    ['ol-showAiFeatures', false],
    ['ol-showAiFeaturesDisabled', true],
    ['ol-cannot-use-ai', true],
  ] as const) {
    it(`keeps the plain CE Insert menu with ${flag}=${value}`, function () {
      window.metaAttributesCache.set(flag, value)
      const view = renderInsertMenu()
      openInsert()
      expect(screen.queryByText('Abstract')).to.equal(null)
      fireEvent.mouseEnter(screen.getByText('Math'))
      expect(screen.getByText('Inline math')).to.exist
      expect(screen.queryByText('From text or image')).to.equal(null)
      fireEvent.click(screen.getByText('Table'))
      expect(view.state.doc.toString()).to.include('\\begin{tabular}{ccc}')
    })
  }

  it('shows no button when AI is off', function () {
    setMeta({ enabled: false })
    renderEditor('Text', { from: 0, to: 0 }, <TexGptButton />)
    expect(screen.queryByRole('button', { name: 'TeXGPT' })).to.equal(null)
  })

  it('shows no button in a file that is neither LaTeX nor Typst', function () {
    renderEditor('Text', { from: 0, to: 0 }, <TexGptButton />, [
      openDocName.of('notes.md'),
    ])
    expect(screen.queryByRole('button', { name: 'TeXGPT' })).to.equal(null)
  })

  it('renders the smart_toy icon and updated tooltip for TeXGPT', async function () {
    renderEditor('Text', { from: 0, to: 0 }, <TexGptButton />)
    const button = screen.getByRole('button', { name: 'TeXGPT' })
    expect(button).to.exist
    const icon = button.querySelector('.material-symbols')
    expect(icon?.textContent).to.equal('smart_toy')
    fireEvent.mouseEnter(button)
    await waitFor(() => {
      expect(screen.getByText('AI writing assistant for LaTeX and Typst')).to.exist
    })
  })

  it('offers the generators under the prompt bar when nothing is selected', function () {
    const view = renderEditor('Text', { from: 2, to: 2 }, <TexGptButton />)
    openPopup()
    expect(screen.getByPlaceholderText('Ask TeXGPT for help with anything')).to.exist
    expect(
      screen
        .getAllByRole('menuitem')
        .map(item => item.querySelector('.ai-texgpt-menu-item-label')?.textContent)
    ).to.deep.equal([
      'Title Generator',
      'Abstract Generator',
      'Keywords Generator',
      'Custom prompt',
    ])
    expect(view.state.field(texGptField)!.target).to.deep.equal({
      mode: 'insert',
      pos: 2,
    })
  })

  it('offers the writing tools when text is selected and hands over to their card', function () {
    const view = renderEditor('We saw a quick result.', { from: 9, to: 14 }, <TexGptButton />)
    openPopup()
    expect(screen.getByPlaceholderText('Ask TeXGPT to edit the selection…')).to.exist
    expect(
      screen
        .getAllByRole('menuitem')
        .map(item => item.querySelector('.ai-texgpt-menu-item-label')?.textContent)
    ).to.deep.equal(['Synonyms', 'Translate', 'Custom prompt'])
    fireEvent.click(screen.getByRole('menuitem', { name: 'Synonyms' }))
    expect(screen.getByRole('dialog', { name: 'Synonyms' })).to.exist
  })

  it('generates code from a prompt and inserts it on its own lines', async function () {
    fetchMock.post(CHAT, reply('<latex>\\begin{itemize}\n\\item A\n\\end{itemize}</latex>'))
    const view = renderEditor('Intro text.\n\nEnd.', { from: 12, to: 12 }, <TexGptButton />)
    openPopup()
    send('Make a list')
    const insert = await enabled(/^Insert/)
    const content = requestBody().request.messages[0].content
    expect(content).to.include('<where region="body" line="empty" />')
    expect(content).to.include('<context>\nIntro text.\n<cursor/>\nEnd.\n</context>')
    expect(content).to.include('<request>\nMake a list\n</request>')
    expect(requestBody().providerSettings.thinking).to.equal(false)
    expect(requestBody().providerSettings.model).to.equal('claude')
    expect(requestBody().editorFeature).to.equal('texgpt')
    fireEvent.click(insert)
    expect(view.state.doc.toString()).to.equal(
      'Intro text.\n\\begin{itemize}\n\\item A\n\\end{itemize}\nEnd.'
    )
    expect(view.state.field(texGptField)).to.equal(null)
  })

  it('transforms a selection: Replace, or Insert below', async function () {
    fetchMock.post(CHAT, reply('<latex>the result</latex>'))
    const view = renderEditor('See teh result here.', { from: 4, to: 14 }, <TexGptButton />)
    openPopup()
    send('Fix the typo')
    const replace = await enabled(/^Replace/)
    expect(screen.getByRole('button', { name: 'Insert below' })).to.exist
    expect(requestBody().request.messages[0].content).to.include(
      '<context>\nSee <selection>teh result</selection> here.\n</context>'
    )
    fireEvent.click(replace)
    expect(view.state.doc.toString()).to.equal('See the result here.')
  })

  it('keeps the whitespace around a selection outside the markers', async function () {
    fetchMock.post(CHAT, reply('<latex>the result</latex>'))
    const view = renderEditor('See teh result here.', { from: 4, to: 15 }, <TexGptButton />)
    openPopup()
    send('Fix the typo')
    const replace = await enabled(/^Replace/)
    expect(requestBody().request.messages[0].content).to.include(
      '<context>\nSee <selection>teh result</selection> here.\n</context>'
    )
    fireEvent.click(replace)
    expect(view.state.doc.toString()).to.equal('See the result here.')
  })

  it('shows an answer without offering to insert it', async function () {
    fetchMock.post(CHAT, reply('<answer>Use the **twocolumn** option.</answer>'))
    renderEditor('Text', { from: 0, to: 0 }, <TexGptButton />)
    openPopup()
    send('How do I make two columns?')
    await screen.findByText('twocolumn')
    // Insert exists (disabled) while streaming; the finished answer has none
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: /^Insert/ })).to.equal(null)
    )
    expect(screen.getByRole('button', { name: /Copy/ })).to.exist
  })

  for (const { existing, showDiff } of [
    { existing: true, showDiff: true },
    { existing: true, showDiff: false },
    { existing: false, showDiff: true },
  ]) {
    it(`gates the finished abstract reveal (existing=${existing}, showDiff=${showDiff})`, async function () {
      customLocalStorage.setItem(WRITING_TOOLS_KEY, { showDiff })
      fetchMock.post(CHAT, reply('<latex>New abstract.</latex>'))
      const doc = existing ? '\\begin{abstract}Old abstract.\\end{abstract}' : 'Paper body.'
      renderEditor(doc, { from: 0, to: 0 }, <TexGptButton />)
      openPopup()
      fireEvent.click(screen.getByRole('menuitem', { name: 'Abstract Generator' }))
      await enabled(existing ? 'Replace abstract' : 'Insert')
      const result = screen.getByRole('dialog').querySelector('.ai-reveal-box')!
      expect(result.classList.contains('ai-assist-reveal')).to.equal(existing && showDiff)
      expect(Boolean(result.querySelector('.ai-texgpt-diff'))).to.equal(existing && showDiff)
    })
  }

  it('suggests titles and replaces the existing one with the chosen title', async function () {
    fetchMock.post(CHAT, reply('<titles><t>First Title</t><t>Second Title</t></titles>'))
    const doc =
      '\\documentclass{article}\n\\title{Old}\n\\begin{document}\nBody text.\n\\end{document}'
    const view = renderEditor(doc, { from: doc.length, to: doc.length }, <TexGptButton />)
    openPopup()
    fireEvent.click(screen.getByRole('menuitem', { name: 'Title Generator' }))
    const replace = await enabled('Replace title')
    expect(requestBody().request.messages[0].content).to.include('<paper>')
    expect(requestBody().request.messages[0].content).to.include('Body text.')
    fireEvent.click(screen.getByRole('radio', { name: 'Second Title' }))
    fireEvent.click(replace)
    expect(view.state.doc.toString()).to.equal(
      doc.replace('\\title{Old}', '\\title{Second Title}')
    )
  })

  it('offers numbered titles in an answer and replaces the whole existing title', async function () {
    fetchMock.post(CHAT, reply(
      '<answer>Here are some suggested titles for your paper:\n\n1. Graph Learning for Traffic Forecasting\n2. Reliable Forecasting with Graph Networks\n3. Traffic Prediction at Scale</answer>'
    ))
    const oldTitle = 'A Very Long Existing Title with {Nested Details} That Must Be Replaced Entirely'
    const doc = `\\documentclass{article}\n\\title{${oldTitle}}\n\\begin{document}\nWe forecast traffic using graph networks.\n\\end{document}`
    const view = renderEditor(doc, { from: doc.length, to: doc.length }, <TexGptButton />)
    openPopup()
    fireEvent.click(screen.getByRole('menuitem', { name: 'Title Generator' }))
    const replace = await enabled('Replace title')
    const content = requestBody().request.messages[0].content
    expect(content).to.include('<paper>')
    expect(content).to.include('We forecast traffic using graph networks.')
    expect(screen.getAllByRole('radio')).to.have.length(3)
    fireEvent.click(screen.getByRole('radio', { name: 'Reliable Forecasting with Graph Networks' }))
    fireEvent.click(replace)
    expect(view.state.doc.toString()).to.equal(
      doc.replace(oldTitle, 'Reliable Forecasting with Graph Networks')
    )
  })

  for (const [docClass, block] of [
    ['article', '\\noindent\\textbf{Keywords:} học máy, dự báo giao thông, mạng nơ-ron'],
    ['IEEEtran', '\\begin{IEEEkeywords}\nhọc máy, dự báo giao thông, mạng nơ-ron\n\\end{IEEEkeywords}'],
  ]) {
    it(`inserts answer-wrapped Vietnamese keywords for ${docClass}`, async function () {
      fetchMock.post(CHAT, reply('<answer>Keywords: học máy, dự báo giao thông, mạng nơ-ron</answer>'))
      const doc = `\\documentclass{${docClass}}\n\\begin{document}\nNghiên cứu dự báo giao thông bằng học máy.\n\n\\end{document}`
      const pos = doc.indexOf('\n\n') + 1
      const view = renderEditor(doc, { from: pos, to: pos }, <TexGptButton />)
      openPopup()
      fireEvent.click(screen.getByRole('menuitem', { name: 'Keywords Generator' }))
      const insert = await enabled(/^Insert/)
      expect(requestBody().request.messages[0].content).to.include('Nghiên cứu dự báo giao thông bằng học máy.')
      expect(screen.queryByText(/^Answered/)).to.equal(null)
      expect(view.state.doc.toString()).to.equal(doc)
      fireEvent.click(insert)
      expect(view.state.doc.toString()).to.equal(doc.replace('\n\n\\end{document}', `\n${block}\n\\end{document}`))
    })
  }

  it('runs the ↵ button on Enter and closes on Escape once a result opens', async function () {
    fetchMock.post(CHAT, reply('<latex>New abstract.</latex>'))
    for (const key of ['Enter', 'Escape']) {
      const view = renderEditor('Paper body.', { from: 0, to: 0 }, <TexGptButton />)
      openPopup()
      fireEvent.click(screen.getByText('Abstract Generator'))
      await enabled('Insert')
      const popup = screen.getByRole('dialog')
      expect(document.activeElement).to.equal(popup)
      fireEvent.keyDown(popup, { key })
      expect(view.state.field(texGptField)).to.equal(null)
      expect(view.state.doc.toString().includes('New abstract.')).to.equal(key === 'Enter')
      cleanup()
      view.destroy()
      document.body.innerHTML = ''
    }
  })

  it('hides the toolbar tooltip while the popup is open', async function () {
    renderEditor('Text', { from: 0, to: 0 }, <TexGptButton />)
    const button = screen.getByRole('button', { name: 'TeXGPT' })
    fireEvent.mouseOver(button)
    await screen.findByRole('tooltip')
    fireEvent.mouseDown(button)
    fireEvent.click(button)
    fireEvent.mouseOver(button)
    await new Promise(resolve => setTimeout(resolve, 400))
    expect(document.querySelector<HTMLElement>('#toolbar-texgpt-tooltip')?.style.display ?? 'none').to.equal('none')
  })

  it('refines the result with a follow-up', async function () {
    fetchMock.post(CHAT, reply('<latex>\\textbf{A}</latex>'))
    renderEditor('Text', { from: 0, to: 0 }, <TexGptButton />)
    openPopup()
    send('Bold A')
    await enabled(/^Insert/)

    fetchMock.removeRoutes().clearHistory()
    fetchMock.post(CHAT, reply('<latex>\\textit{A}</latex>'))
    fetchMock.put('/ai-assist/preferences', { preferences: null })
    expect(screen.getByPlaceholderText('Ask for changes, e.g. add a caption')).to.exist
    send('italic instead')
    await screen.findByText('2/2')
    expect(
      requestBody().request.messages.map((message: any) => message.role)
    ).to.deep.equal(['user', 'assistant', 'user'])
    expect(requestBody().request.messages[2].content).to.include('italic instead')
  })

  it('warns about a missing package and adds it to the preamble on Insert', async function () {
    fetchMock.post(CHAT, reply('<latex>\\toprule</latex>'))
    const doc = '\\documentclass{article}\n\\begin{document}\n\n\\end{document}'
    const pos = doc.indexOf('\n\n') + 1
    const view = renderEditor(doc, { from: pos, to: pos }, <TexGptButton />)
    openPopup()
    send('rule')
    await screen.findByText('Uses booktabs, which this project does not load')
    expect((screen.getByRole('checkbox') as HTMLInputElement).checked).to.equal(true)
    fireEvent.click(await enabled(/^Insert/))
    expect(view.state.doc.toString()).to.equal(
      '\\documentclass{article}\n\\usepackage{booktabs}\n\\begin{document}\n\\toprule\n\\end{document}'
    )
  })

  it('asks for a provider before sending anything', async function () {
    clearSettings()
    renderEditor('Text', { from: 0, to: 0 }, <TexGptButton />)
    openPopup()
    send('x')
    await screen.findByText('AI is currently unavailable. Please contact your administrator.')
    expect(fetchMock.callHistory.calls(CHAT)).to.have.length(0)
  })

  it('runs with Fast metadata when Advanced is not configured', async function () {
    clearSettings()
    writeFastSettings({ type: 'openai', model: 'fast-model', baseUrl: '', apiKey: '' })
    fetchMock.post(CHAT, reply('<latex>x</latex>'))
    renderEditor('Text', { from: 0, to: 0 }, <TexGptButton />)
    openPopup()
    send('x')
    await waitFor(() => expect(fetchMock.callHistory.calls(CHAT)).to.have.length(1))
    expect(requestBody().providerSettings.model).to.equal('fast-model')
  })

  it('asks for consent first when it was never given', async function () {
    customLocalStorage.removeItem('ai-assist:consent')
    fetchMock.post(CHAT, reply('<latex>x</latex>'))
    renderEditor('Text', { from: 0, to: 0 }, <TexGptButton />)
    openPopup()
    send('x')
    fireEvent.click(await screen.findByRole('button', { name: 'OK' }))
    await waitFor(() =>
      expect(fetchMock.callHistory.calls(CHAT)).to.have.length(1)
    )
  })

  it('closes on Escape from the menu', function () {
    const view = renderEditor('Text', { from: 0, to: 0 }, <TexGptButton />)
    openPopup()
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
    expect(view.state.field(texGptField)).to.equal(null)
  })

  it('opens tone settings outside the TeXGPT scroll container', async function () {
    const doc = 'Our results show that the treatment works.'
    fetchMock.post(CHAT, reply('<rewrite>The treatment is effective.</rewrite>'))
    renderEditor(doc, { from: 0, to: doc.length }, <TexGptButton />)
    openPopup()
    fireEvent.click(screen.getByRole('menuitem', { name: 'Rephrase' }))
    await enabled(/^Replace/)
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
    const chip = await screen.findByRole('button', { name: 'scientific' })
    expect(chip.closest('.ai-texgpt-popup')).to.equal(null)
    fireEvent.mouseDown(chip)
    fireEvent.click(chip)
    expect(screen.getByRole('button', { name: 'Settings' })).to.exist
    expect(fetchMock.callHistory.calls(CHAT)).to.have.length(1)
  })

  it('directly shows previous Writing Tools generation when opened on cached text', async function () {
    const doc = 'The results show positive trends.'
    const from = 4
    const to = 11
    saveWritingToolHistory({
      kind: 'writing-tool',
      originalText: 'results',
      action: 'synonyms',
      history: { versions: [], index: 0 },
      synonyms: ['findings', 'outcomes'],
      durationMs: 150,
      timestamp: Date.now(),
    })

    renderEditor(doc, { from, to }, <TexGptButton />)
    openPopup()
    expect(await screen.findByText('findings')).to.exist
    expect(fetchMock.callHistory.calls(CHAT)).to.have.length(0)
  })

  it('directly shows previous TeXGPT generation when opened on cached text', async function () {
    const doc = 'Important conclusions.'
    const from = 0
    const to = doc.length
    saveTexGptHistory({
      kind: 'texgpt',
      originalText: doc,
      run: {
        title: 'make bold',
        prompt: 'make bold',
        generator: null,
      },
      versions: [
        {
          kind: 'latex',
          text: '\\textbf{Important conclusions.}',
          packages: [],
          warnings: [],
          raw: '\\textbf{Important conclusions.}',
          messages: [],
        },
      ],
      index: 0,
      choice: 0,
      durationMs: 23000,
      showDiff: true,
      addPackages: false,
      timestamp: Date.now(),
    })

    renderEditor(doc, { from, to }, <TexGptButton />)
    openPopup()
    expect(await screen.findByText(/make bold/)).to.exist
    expect(screen.getByText('Written for 23s')).to.exist
    expect(fetchMock.callHistory.calls(CHAT)).to.have.length(0)
  })
})
