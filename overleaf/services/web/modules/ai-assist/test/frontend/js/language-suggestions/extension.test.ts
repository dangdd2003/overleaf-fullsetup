import { expect } from 'chai'
import fetchMock from 'fetch-mock'
import { waitFor } from '@testing-library/react'
import { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import customLocalStorage from '@/infrastructure/local-storage'
import {
  extension,
  languageSuggestionsExtension,
} from '../../../../frontend/js/features/ai-assist/language-suggestions/extension'
import { suggestionCache } from '../../../../frontend/js/features/ai-assist/language-suggestions/cache'
import { forgetLanguageSuggestionsPreferences } from '../../../../frontend/js/features/ai-assist/language-suggestions/preferences'
import {
  _resetCachedSettings,
  initServerSettings,
} from '../../../../frontend/js/features/ai-assist/provider-store'

const CHAT = '/ai-assist/providers/editor'

const FAST = {
  slot: 'fast',
  type: 'ollama',
  model: 'qwen3:4b',
}

function setMeta({ enabled = true } = {}) {
  window.metaAttributesCache?.clear()
  document.head.innerHTML = enabled
    ? '<meta name="ol-aiAssistEnabled" data-type="boolean" content="">'
    : ''
}

function ndjson(...chunks: object[]) {
  return {
    body: [...chunks, { type: 'done' }].map(c => JSON.stringify(c) + '\n').join(''),
    headers: { 'Content-Type': 'application/x-ndjson' },
  }
}

describe('language suggestions: editor extension', function () {
  beforeEach(async function () {
    setMeta()
    document.body.innerHTML = ''
    customLocalStorage.clear()
    forgetLanguageSuggestionsPreferences()
    suggestionCache.clear()
    _resetCachedSettings()
    fetchMock.removeRoutes().clearHistory()
    fetchMock.get('/ai-assist/settings', {
      provider: { type: 'anthropic', model: 'claude' },
      editorProvider: FAST,
    }, { name: 'settings' })
    fetchMock.get('/ai-assist/preferences', { preferences: null })
    fetchMock.put('/ai-assist/preferences', { preferences: null })
    await initServerSettings()
  })

  afterEach(function () {
    fetchMock.removeRoutes().clearHistory()
    customLocalStorage.clear()
    _resetCachedSettings()
    forgetLanguageSuggestionsPreferences()
    suggestionCache.clear()
  })

  it('adds nothing to the editor with AI off', function () {
    setMeta({ enabled: false })
    expect(extension()).to.deep.equal([])
  })

  it('underlines what the fast model suggests, end to end', async function () {
    customLocalStorage.setItem('ai-assist:consent', true)
    customLocalStorage.setItem('ai-assist:language-suggestions', { enabled: true })
    fetchMock.post(CHAT, ndjson({ type: 'text', text: '<s id="s1">The results show a gain.</s>' }))

    const parent = document.createElement('div')
    document.body.appendChild(parent)
    const view = new EditorView({
      state: EditorState.create({
        doc: 'The results shows a gain.',
        extensions: languageSuggestionsExtension(),
      }),
      parent,
    })
    // jsdom has no layout: the editor would count as hidden
    view.scrollDOM.getBoundingClientRect = () => ({ top: 0, bottom: 500, left: 0, right: 500 }) as DOMRect
    view.posAtCoords = (({ y }: { y: number }) => (y < 250 ? 0 : view.state.doc.length)) as any
    try {
      await waitFor(
        () => {
          expect(view.contentDOM.querySelector('.ol-language-suggestion')?.textContent).to.equal(
            'shows'
          )
        },
        { timeout: 3000 }
      )
      const [call] = fetchMock.callHistory.calls(CHAT)
      const body = JSON.parse(call.options.body as string)
      expect(body.providerSettings).to.include({ type: FAST.type, model: FAST.model })
    } finally {
      view.destroy()
    }
  })

  it('does not send a running check again when settings reload with the same model', async function () {
    customLocalStorage.setItem('ai-assist:consent', true)
    customLocalStorage.setItem('ai-assist:language-suggestions', { enabled: true })
    let answer: (value: object) => void = () => {}
    fetchMock.post(CHAT, new Promise<object>(resolve => { answer = resolve }))

    const parent = document.createElement('div')
    document.body.appendChild(parent)
    const view = new EditorView({
      state: EditorState.create({
        doc: 'The results shows a gain.',
        extensions: languageSuggestionsExtension(),
      }),
      parent,
    })
    view.scrollDOM.getBoundingClientRect = () => ({ top: 0, bottom: 500, left: 0, right: 500 }) as DOMRect
    view.posAtCoords = (({ y }: { y: number }) => (y < 250 ? 0 : view.state.doc.length)) as any
    const sent = () => fetchMock.callHistory.calls(CHAT).length
    try {
      await waitFor(() => expect(sent()).to.equal(1), { timeout: 3000 })
      // What switching the chat model does
      await initServerSettings({ refresh: true })
      await new Promise(resolve => setTimeout(resolve, 1000))
      expect(sent()).to.equal(1)

      // Another model is another check
      fetchMock.modifyRoute('settings', {
        response: {
          provider: { type: 'anthropic', model: 'claude' },
          editorProvider: { ...FAST, model: 'qwen3:8b' },
        },
      })
      await initServerSettings({ refresh: true })
      await waitFor(() => expect(sent()).to.equal(2), { timeout: 3000 })
    } finally {
      answer(ndjson({ type: 'text', text: '<s id="s1">The results show a gain.</s>' }))
      view.destroy()
    }
  })

  it('sends nothing until the user turns suggestions on', async function () {
    customLocalStorage.setItem('ai-assist:consent', true)
    const parent = document.createElement('div')
    document.body.appendChild(parent)
    const view = new EditorView({
      state: EditorState.create({
        doc: 'The results shows a gain.',
        extensions: languageSuggestionsExtension(),
      }),
      parent,
    })
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(fetchMock.callHistory.calls(CHAT)).to.have.length(0)
    view.destroy()
  })
})
