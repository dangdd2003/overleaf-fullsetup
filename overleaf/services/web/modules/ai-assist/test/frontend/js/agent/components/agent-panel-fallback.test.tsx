import { expect } from 'chai'
import sinon from 'sinon'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import fetchMock from 'fetch-mock'
import customLocalStorage from '@/infrastructure/local-storage'
import { ProjectSnapshot } from '@/infrastructure/project-snapshot'
import { AgentPanel } from '../../../../../frontend/js/features/ai-assist/components/agent/agent-panel'
import * as providerStore from '../../../../../frontend/js/features/ai-assist/provider-store'
import { clearConversation } from '../../../../../frontend/js/features/ai-assist/agent/conversation-store'
import { LocalCompileContext } from '@/shared/context/local-compile-context'
import {
  EditorProviders,
  PROJECT_ID,
} from '../../../../../../../test/frontend/helpers/editor-providers'
import { resetMeta } from '../../../../../../../test/frontend/helpers/reset-meta'

const ADV_PROVIDER = {
  type: 'openai' as const,
  baseUrl: 'https://api.openai.com/v1',
  apiKey: 'sk-test',
  model: 'gpt-adv',
  contextWindow: 128000,
}

const FAST_PROVIDER = {
  type: 'openai' as const,
  baseUrl: 'https://api.openai.com/v1',
  apiKey: 'sk-test',
  model: 'gpt-fast',
  contextWindow: 32000,
}

const RUNS = /\/ai-assist\/projects\/[^/]+\/runs$/
const CHATS = /\/ai-assist\/projects\/[^/]+\/chats\/[^/]+$/
const STOP = /\/ai-assist\/runs\/[^/]+\/stop$/

class FakeEventSource {
  static instances: FakeEventSource[] = []
  onmessage: ((message: { data: string }) => void) | null = null
  onerror: ((err: unknown) => void) | null = null
  seq = 0
  constructor(public url: string) {
    FakeEventSource.instances.push(this)
  }
  close() {}
  addEventListener() {}
  emit(event: Record<string, unknown>) {
    act(() => {
      this.onmessage?.({ data: JSON.stringify({ seq: ++this.seq, event }) })
    })
  }
}

const MockLocalCompileProvider: React.FC<React.PropsWithChildren> = ({
  children,
}) => (
  <LocalCompileContext.Provider
    value={{
      autoCompile: false,
      compiling: false,
      startCompile: async () => {},
      logEntries: { all: [], errors: [], warnings: [], typesetting: [] },
      rawLog: '',
    } as any}
  >
    {children}
  </LocalCompileContext.Provider>
)

function renderPanel() {
  return render(
    <EditorProviders
      mockCompileOnLoad
      providers={{ LocalCompileProvider: MockLocalCompileProvider }}
    >
      <AgentPanel />
    </EditorProviders>
  )
}

function composer() {
  return screen.getByPlaceholderText(/what would you like to do/i) as HTMLTextAreaElement
}

function send(text = 'fix main.tex') {
  fireEvent.change(composer(), { target: { value: text } })
  fireEvent.keyDown(composer(), { key: 'Enter' })
}

describe('AgentPanel fallback and request UX', function () {
  let originalEventSource: any

  beforeEach(async function () {
    resetMeta()
    window.metaAttributesCache.set('ol-aiAssistEnabled', true)
    window.metaAttributesCache.set('ol-showAiFeatures', true)
    clearConversation(PROJECT_ID)
    fetchMock.removeRoutes().clearHistory()
    customLocalStorage.clear()
    providerStore._resetCachedSettings()
    fetchMock.get('/ai-assist/settings', {
      provider: ADV_PROVIDER,
      fastProvider: FAST_PROVIDER,
      editorProvider: { ...FAST_PROVIDER, slot: 'fast' },
    })
    await providerStore.initServerSettings()
    customLocalStorage.setItem('ai-assist:consent', true)

    sinon.stub(ProjectSnapshot.prototype, 'refresh').resolves()
    sinon.stub(ProjectSnapshot.prototype, 'getDocPaths').returns(['main.tex'])
    sinon.stub(ProjectSnapshot.prototype, 'getDocContents').callsFake(() => 'hi')
    sinon.stub(ProjectSnapshot.prototype, 'getBinaryFilePathsWithHash').returns([])

    originalEventSource = globalThis.EventSource
    FakeEventSource.instances = []
    globalThis.EventSource = FakeEventSource as any

    let runs = 0
    fetchMock.post(RUNS, () => ({ runId: `run-${++runs}` }))
    fetchMock.put(CHATS, { ok: true })
    fetchMock.post(STOP, { ok: true })
  })

  afterEach(function () {
    globalThis.EventSource = originalEventSource
    sinon.restore()
    fetchMock.removeRoutes().clearHistory()
    customLocalStorage.clear()
    providerStore._resetCachedSettings()
    resetMeta()
  })

  it('shows "Retrying in …" with Cancel while retrying, and offers Try with Fast + Retry Advanced on failure', async function () {
    renderPanel()
    send('fix it')
    await waitFor(() => expect(FakeEventSource.instances).to.have.length(1))
    const stream = FakeEventSource.instances[0]

    stream.emit({
      type: 'retrying',
      attempt: 1,
      maxRetries: 10,
      retryInMs: 8000,
      retryAt: Date.now() + 8000,
      message: 'Rate limited (429)',
      status: 429,
    })

    expect(await screen.findByText(/Retrying in 8s…/)).to.exist
    expect(screen.queryByText(/Rate limited/)).to.be.null
    expect(screen.getByRole('button', { name: 'Cancel' })).to.exist

    stream.emit({
      type: 'error',
      code: 'providerError',
      message: 'Upstream OpenAI 502 raw error',
      modelRole: 'advanced',
      fastSupportsRequest: true,
    })

    const alert = await screen.findByRole('alert')
    expect(alert.textContent).to.include('Couldn’t finish this request.')
    expect(alert.textContent).to.not.include('OpenAI')
    expect(alert.textContent).to.not.include('502')
    expect(screen.getByRole('button', { name: 'Try with Fast' })).to.exist
    expect(screen.getByRole('button', { name: 'Retry Advanced' })).to.exist
  })

  it('applies Try with Fast to this request only without changing chat preference, and resumes from recorded tool results', async function () {
    const { container } = renderPanel()
    send('edit main.tex')
    await waitFor(() => expect(FakeEventSource.instances).to.have.length(1))
    const stream1 = FakeEventSource.instances[0]

    stream1.emit({ type: 'text', text: 'Making the edit.' })
    stream1.emit({
      type: 'toolCallStarted',
      id: 'c1',
      name: 'read_file',
      args: { path: 'main.tex' },
      step: 1,
    })
    stream1.emit({
      type: 'toolCallFinished',
      id: 'c1',
      name: 'read_file',
      result: { content: 'hi' },
      isError: false,
    })
    stream1.emit({ type: 'text', text: 'Crash mid-step' })
    stream1.emit({
      type: 'error',
      code: 'providerError',
      message: 'Upstream failed',
      modelRole: 'advanced',
      fastSupportsRequest: true,
    })

    const tryFastBtn = await screen.findByRole('button', { name: 'Try with Fast' })
    fireEvent.click(tryFastBtn)

    await waitFor(() => expect(fetchMock.callHistory.calls(RUNS)).to.have.length(2))
    const secondRunBody = JSON.parse(String(fetchMock.callHistory.calls(RUNS)[1].options?.body ?? '{}'))
    expect(secondRunBody.modelOverride).to.equal('fast')

    // Preserved recorded tool call in transcript, trimmed crashed post-tool text
    const assistantEntry = secondRunBody.transcript.find((e: any) => e.role === 'assistant')
    expect(assistantEntry.toolCalls).to.have.length(1)
    expect(assistantEntry.toolCalls[0].result).to.deep.equal({ content: 'hi' })
    expect(assistantEntry.text).to.equal('Making the edit.')

    const stream2 = FakeEventSource.instances[1]
    stream2.emit({ type: 'text', text: 'Finished on Fast.' })
    stream2.emit({ type: 'turnFinished', reason: 'stop' })

    await waitFor(() =>
      expect(container.querySelector('.ai-assist-using-fast-badge')?.textContent).to.equal('Using Fast')
    )
  })

  it('offers Retry only when a Fast request fails', async function () {
    renderPanel()
    // Simulate a Fast failure
    send('fast request')
    await waitFor(() => expect(FakeEventSource.instances).to.have.length(1))
    const stream = FakeEventSource.instances[0]
    stream.emit({
      type: 'error',
      code: 'providerError',
      message: 'Failed',
      modelRole: 'fast',
    })

    await screen.findByRole('alert')
    expect(screen.getByRole('button', { name: 'Retry' })).to.exist
    expect(screen.queryByRole('button', { name: 'Try with Fast' })).to.be.null
    expect(screen.queryByRole('button', { name: 'Retry Advanced' })).to.be.null

    // Retrying the failed Fast request must not inherit the Advanced chat preference.
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(FakeEventSource.instances).to.have.length(2))
    const retryBody = JSON.parse(String(fetchMock.callHistory.calls(RUNS)[1].options?.body))
    expect(retryBody.modelOverride).to.equal('fast')
  })

  it('hides the model switch and Retry when the credits are exhausted', async function () {
    renderPanel()
    send('fast request')
    await waitFor(() => expect(FakeEventSource.instances).to.have.length(1))
    FakeEventSource.instances[0].emit({
      type: 'error',
      code: 'providerError',
      message: 'Failed',
      modelRole: 'fast',
    })
    await screen.findByRole('alert')
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(FakeEventSource.instances).to.have.length(2))
    FakeEventSource.instances[1].emit({
      type: 'error',
      code: 'aiCreditsExhausted',
      message: 'Out of credits',
      modelRole: 'advanced',
      fastSupportsRequest: false,
    })

    await screen.findByText('AI credits exhausted')
    expect(screen.queryByRole('button', { name: 'Try with Fast' })).to.be.null
    expect(screen.queryByRole('button', { name: 'Retry' })).to.be.null
  })

  it('runs a chat set to Fast on Fast, and a failure there is a Fast failure', async function () {
    renderPanel()
    fireEvent.click(document.getElementById('ai-assist-model-toggle')!)
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Fast' }))
    send('fast chat')
    await waitFor(() => expect(FakeEventSource.instances).to.have.length(1))
    const body = JSON.parse(String(fetchMock.callHistory.calls(RUNS)[0].options?.body))
    expect(body).to.include({ chatModel: 'fast' })
    expect(body.providerSettings).to.include({ model: 'gpt-fast' })
    expect(screen.queryByRole('button', { name: 'Try with Fast' })).to.be.null
  })

  it('shows a plain notice when a run reaches its step ceiling', async function () {
    renderPanel()
    send('long job')
    await waitFor(() => expect(FakeEventSource.instances).to.have.length(1))
    FakeEventSource.instances[0].emit({
      type: 'error',
      code: 'runStepCeiling',
      message: 'stopped',
      limit: 200,
      modelRole: 'advanced',
      fastSupportsRequest: true,
    })

    const alert = await screen.findByRole('alert')
    expect(alert.textContent).to.include('safety limit of 200 model requests')
    expect(screen.queryByRole('button', { name: 'Try with Fast' })).to.be.null
  })
})
