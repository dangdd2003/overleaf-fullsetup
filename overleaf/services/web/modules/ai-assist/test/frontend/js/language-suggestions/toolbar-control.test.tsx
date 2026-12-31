import { expect } from 'chai'
import { useState } from 'react'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import fetchMock from 'fetch-mock'
import customLocalStorage from '@/infrastructure/local-storage'
import {
  CodeMirrorStateContext,
  CodeMirrorViewContext,
} from '@/features/source-editor/components/codemirror-context'
import LanguageSuggestionsToolbarControl from '../../../../frontend/js/features/ai-assist/components/language-suggestions/toolbar-control'
import {
  _resetCachedSettings,
  initServerSettings,
} from '../../../../frontend/js/features/ai-assist/provider-store'
import { editsForRewrite } from '../../../../frontend/js/features/ai-assist/language-suggestions/edits'
import { forgetLanguageSuggestionsPreferences } from '../../../../frontend/js/features/ai-assist/language-suggestions/preferences'
import {
  languageSuggestionsField,
  setStatus,
  setUnitResults,
} from '../../../../frontend/js/features/ai-assist/language-suggestions/state'
import { buildUnits } from '../../../../frontend/js/features/ai-assist/language-suggestions/units'

const SENTENCE = 'The results shows that the accuracy improve today.'
const FIXED = 'The results show that the accuracy improves today.'

function setMeta() {
  window.metaAttributesCache?.clear()
  document.head.innerHTML = '<meta name="ol-aiAssistEnabled" data-type="boolean" content=""><meta name="ol-showAiFeatures" data-type="boolean" content="">'
}

function renderToolbar({ className = '', innerClassName = '' } = {}) {
  const parent = document.createElement('div')
  document.body.appendChild(parent)
  let publish: (state: EditorState) => void = () => {}
  const view: EditorView = new EditorView({
    state: EditorState.create({ doc: SENTENCE, extensions: [languageSuggestionsField] }),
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
          <div className={className}>
            <div className={innerClassName}>
              <LanguageSuggestionsToolbarControl />
            </div>
          </div>
        </CodeMirrorStateContext.Provider>
      </CodeMirrorViewContext.Provider>
    )
  }
  const result = render(<Harness />)
  const [unit] = buildUnits(SENTENCE)
  view.dispatch({
    effects: setUnitResults.of([
      {
        hash: unit.hash,
        from: unit.from,
        to: unit.to,
        masked: unit.masked,
        edits: editsForRewrite(unit.masked, FIXED) ?? [],
      },
    ]),
  })
  return { view, ...result }
}

describe('language suggestions: toolbar control', function () {
  beforeEach(async function () {
    setMeta()
    document.body.innerHTML = ''
    customLocalStorage.clear()
    _resetCachedSettings()
    forgetLanguageSuggestionsPreferences()
    fetchMock.get('/ai-assist/settings', {
      status: 200,
      body: {
        provider: null,
        editorProvider: { slot: 'fast', type: 'openai', model: 'gpt-mini' },
      },
    })
    await initServerSettings()
    customLocalStorage.setItem('ai-assist:consent', true)
    customLocalStorage.setItem('ai-assist:language-suggestions', { enabled: true })
  })

  afterEach(function () {
    customLocalStorage.clear()
    fetchMock.removeRoutes().clearHistory()
    _resetCachedSettings()
    forgetLanguageSuggestionsPreferences()
  })

  it('is hidden while suggestions are turned off', function () {
    customLocalStorage.setItem('ai-assist:language-suggestions', { enabled: false })
    forgetLanguageSuggestionsPreferences()
    const { container, view } = renderToolbar()
    expect(container.textContent).to.equal('')
    view.destroy()
  })

  it('counts the suggestions and steps through them, opening each card', async function () {
    const { view } = renderToolbar()
    fireEvent.click(await screen.findByRole('button', { name: '2 language suggestions' }))
    expect(view.state.selection.main.head).to.equal(SENTENCE.indexOf('shows'))
    expect(view.state.field(languageSuggestionsField).card?.edit).to.equal(0)

    fireEvent.click(screen.getByRole('button', { name: 'Next suggestion' }))
    expect(view.state.selection.main.head).to.equal(SENTENCE.indexOf('improve'))
    expect(view.state.field(languageSuggestionsField).card?.edit).to.equal(1)

    fireEvent.click(screen.getByRole('button', { name: 'Previous suggestion' }))
    expect(view.state.field(languageSuggestionsField).card?.edit).to.equal(0)
    view.destroy()
  })

  it('shows no tooltip over the card a button opened', async function () {
    const { view } = renderToolbar()
    const button = await screen.findByRole('button', {
      name: '2 language suggestions',
    })
    // Clicked before the tooltip's delay ran out
    fireEvent.mouseOver(button)
    fireEvent.click(button)
    await new Promise(resolve => window.setTimeout(resolve, 400))
    expect(screen.queryByRole('tooltip')).to.equal(null)
    view.destroy()
  })

  it('leaves a toolbar that is too narrow, and comes back', async function () {
    const original = globalThis.ResizeObserver
    let resized: () => void = () => {}
    globalThis.ResizeObserver = class {
      constructor(callback: () => void) {
        resized = callback
      }

      observe() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver
    const setWidth = (element: Element, name: string, get: () => number) =>
      Object.defineProperty(element, name, { configurable: true, get })
    const { container, view } = renderToolbar({
      className: 'ol-cm-toolbar',
      innerClassName: 'ol-toolbar-layout-right',
    })
    try {
      await screen.findByRole('button', { name: '2 language suggestions' })
      const toolbar = container.querySelector('.ol-cm-toolbar')!
      const right = container.querySelector('.ol-toolbar-layout-right')!
      const group = container.querySelector('.ai-language-suggestions-toolbar')!
      let toolbarWidth = 300
      const groupWidth = () => (group.childElementCount > 0 ? 80 : 0)
      setWidth(toolbar, 'clientWidth', () => toolbarWidth)
      setWidth(group, 'offsetWidth', groupWidth)
      setWidth(right, 'offsetWidth', () => 150 + groupWidth())

      act(() => resized())
      expect(group.childElementCount).to.be.greaterThan(0)
      toolbarWidth = 260
      act(() => resized())
      expect(group.childElementCount).to.equal(0)
      act(() => resized())
      expect(group.childElementCount).to.equal(0)
      toolbarWidth = 270
      act(() => resized())
      expect(group.childElementCount).to.be.greaterThan(0)
    } finally {
      globalThis.ResizeObserver = original
      view.destroy()
    }
  })

  it('shows waiting text, not the tick, while text is still unchecked', async function () {
    const { view } = renderToolbar()
    view.dispatch({ effects: setUnitResults.of([]) })
    view.dispatch({ effects: setStatus.of({ kind: 'waiting' }) })
    expect(await screen.findByRole('button', { name: 'Pending' })).to.exist
    expect(screen.queryByRole('button', { name: 'No language suggestions' })).to.equal(null)
    view.dispatch({ effects: setStatus.of({ kind: 'idle' }) })
    expect(await screen.findByRole('button', { name: 'No language suggestions' })).to.exist
    view.destroy()
  })

  it('shows that a check is running', async function () {
    const { view } = renderToolbar()
    view.dispatch({ effects: setStatus.of({ kind: 'checking' }) })
    expect(await screen.findByRole('button', { name: /Checking…/ })).to.exist
    view.destroy()
  })

  it('says the AI credits are used up, with a request button', async function () {
    const { view } = renderToolbar()
    view.dispatch({
      effects: setStatus.of({ kind: 'stopped', message: 'No credits left.', credits: true }),
    })
    expect(await screen.findByRole('button', { name: 'AI credits exhausted' })).to.exist
    expect(screen.getByRole('button', { name: 'Request more credits' })).to.exist
    view.destroy()
  })

  it('shows a failure and opens the settings at the toggle', async function () {
    const { view } = renderToolbar()
    view.dispatch({
      effects: setStatus.of({ kind: 'error', message: 'Upstream down. Retrying in 5 s.' }),
    })
    const events: string[] = []
    const onToggle = (event: Event) => events.push(`toggle:${(event as CustomEvent).detail}`)
    const onFocus = (event: Event) => events.push(`focus:${(event as CustomEvent).detail}`)
    window.addEventListener('ui.toggle-settings', onToggle)
    window.addEventListener('ui.focus-setting', onFocus)
    try {
      fireEvent.click(await screen.findByRole('button', { name: 'Upstream down. Retrying in 5 s.' }))
    } finally {
      window.removeEventListener('ui.toggle-settings', onToggle)
      window.removeEventListener('ui.focus-setting', onFocus)
    }
    expect(events).to.deep.equal(['toggle:true', 'focus:aiLanguageSuggestions'])
    view.destroy()
  })
})
