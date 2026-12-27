import { expect } from 'chai'
import sinon from 'sinon'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import fetchMock from 'fetch-mock'
import customLocalStorage from '@/infrastructure/local-storage'
import { ProjectSnapshot } from '@/infrastructure/project-snapshot'
import { AgentPanel } from '../../../../../frontend/js/features/ai-assist/components/agent/agent-panel'
import * as providerStore from '../../../../../frontend/js/features/ai-assist/provider-store'
import {
  clearConversation,
  saveConversation,
} from '../../../../../frontend/js/features/ai-assist/agent/conversation-store'
import { setActiveChatId } from '../../../../../frontend/js/features/ai-assist/agent/chat-history-client'
import { LocalCompileContext } from '@/shared/context/local-compile-context'
import {
  EditorProviders,
  PROJECT_ID,
} from '../../../../../../../test/frontend/helpers/editor-providers'
import { resetMeta } from '../../../../../../../test/frontend/helpers/reset-meta'

const PROMPT = 'add a section about consent'

const MockLocalCompileProvider: React.FC<React.PropsWithChildren> = ({
  children,
}) => {
  const value: any = {
    autoCompile: false,
    compiling: false,
    startCompile: async () => {},
    logEntries: { all: [], errors: [], warnings: [], typesetting: [] },
    rawLog: '',
  }
  return (
    <LocalCompileContext.Provider value={value}>
      {children}
    </LocalCompileContext.Provider>
  )
}

function sentBodies() {
  return fetchMock.callHistory
    .calls()
    .filter(
      call => call.url.includes('/runs') || call.url.includes('chat/completions')
    )
    .map(call => JSON.parse(String(call.options?.body ?? '{}')))
}

describe('AgentPanel first prompt before consent is given', function () {
  beforeEach(async function () {
    resetMeta()
    window.metaAttributesCache.set('ol-aiAssistEnabled', true)
    window.metaAttributesCache.set('ol-showAiFeatures', true)
    clearConversation(PROJECT_ID)
    fetchMock.removeRoutes().clearHistory()
    customLocalStorage.clear()
    providerStore._resetCachedSettings()
    fetchMock.get('/ai-assist/settings', {
      provider: {
        type: 'openai',
        baseUrl: 'https://api.openai.com/v1',
        apiKey: 'sk-test',
        model: 'gpt-4o-mini',
      },
    })
    await providerStore.initServerSettings()

    sinon.stub(ProjectSnapshot.prototype, 'refresh').resolves()
    sinon.stub(ProjectSnapshot.prototype, 'getDocPaths').returns(['main.tex'])
    sinon.stub(ProjectSnapshot.prototype, 'getDocContents').callsFake(() => 'hi')
    sinon
      .stub(ProjectSnapshot.prototype, 'getBinaryFilePathsWithHash')
      .returns([])

    fetchMock.post('/ai-assist/providers/chat', {
      body: 'data: {"choices":[{"delta":{"content":"Done."}}]}\n\ndata: [DONE]\n\n',
      headers: { 'Content-Type': 'text/event-stream' },
    })
    fetchMock.post(new RegExp('/ai-assist/projects/.*/runs'), {
      runId: 'run-1',
    })
  })

  afterEach(function () {
    providerStore._resetCachedSettings()
    sinon.restore()
    clearConversation(PROJECT_ID)
    fetchMock.removeRoutes().clearHistory()
    customLocalStorage.clear()
  })

  it('shows the prompt once, and sends it once, after consent is accepted', async function () {
    render(
      <EditorProviders
        mockCompileOnLoad
        providers={{ LocalCompileProvider: MockLocalCompileProvider }}
      >
        <AgentPanel />
      </EditorProviders>
    )

    const input = screen.getByPlaceholderText(/what would you like to do/i)
    fireEvent.change(input, { target: { value: PROMPT } })
    fireEvent.keyDown(input, { key: 'Enter' })

    // Blocked on consent: nothing goes to the provider yet.
    const allow = await screen.findByRole('button', {
      name: /accept and continue/i,
    })
    expect(sentBodies()).to.have.length(0)

    fireEvent.click(allow)

    await waitFor(() => {
      expect(sentBodies()).to.have.length.greaterThan(0)
    })

    expect(screen.getAllByText(PROMPT)).to.have.length(1)
    const occurrences = JSON.stringify(sentBodies()[0]).split(PROMPT).length - 1
    expect(occurrences).to.equal(1)
  })

  function reopenUnanswered() {
    setActiveChatId(PROJECT_ID, 'chat-1')
    saveConversation(PROJECT_ID, 'chat-1', [
      { id: 'u1', role: 'user', text: PROMPT },
    ])
    render(
      <EditorProviders
        mockCompileOnLoad
        providers={{ LocalCompileProvider: MockLocalCompileProvider }}
      >
        <AgentPanel />
      </EditorProviders>
    )
  }

  it('asks for consent again after a reload, and never accepts it itself', async function () {
    reopenUnanswered()

    const allow = await screen.findByRole('button', {
      name: /accept and continue/i,
    })
    expect(providerStore.hasConsented()).to.equal(false)
    expect(sentBodies()).to.have.length(0)

    fireEvent.click(allow)
    await waitFor(() => {
      expect(sentBodies()).to.have.length.greaterThan(0)
    })
    expect(screen.getAllByText(PROMPT)).to.have.length(1)
  })

  function scrollUp() {
    const transcript = document.querySelector('.ai-assist-transcript')!
    Object.defineProperty(transcript, 'scrollHeight', { value: 500 })
    fireEvent.scroll(transcript)
  }

  it('shows no jump button over the consent request', async function () {
    reopenUnanswered()
    await screen.findByRole('button', { name: /accept and continue/i })

    scrollUp()

    expect(screen.queryByRole('button', { name: 'Jump to latest' })).to.be.null
  })

  it('offers a retry after a reload when consent was already given', async function () {
    providerStore.recordConsent()
    reopenUnanswered()

    const retry = await screen.findByRole('button', { name: /^retry/i })
    expect(screen.queryByRole('button', { name: /accept and continue/i })).to.be
      .null
    expect(sentBodies()).to.have.length(0)

    scrollUp()
    screen.getByRole('button', { name: 'Jump to latest' })

    fireEvent.click(retry)
    await waitFor(() => {
      expect(sentBodies()).to.have.length.greaterThan(0)
    })
  })
})
