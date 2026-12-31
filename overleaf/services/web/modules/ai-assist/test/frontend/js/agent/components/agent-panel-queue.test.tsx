import { expect } from 'chai'
import sinon from 'sinon'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import fetchMock from 'fetch-mock'
import customLocalStorage from '@/infrastructure/local-storage'
import { ProjectSnapshot } from '@/infrastructure/project-snapshot'
import { AgentPanel } from '../../../../../frontend/js/features/ai-assist/components/agent/agent-panel'
import * as providerStore from '../../../../../frontend/js/features/ai-assist/provider-store'
import { clearConversation } from '../../../../../frontend/js/features/ai-assist/agent/conversation-store'
import { getStoredActiveRunId } from '../../../../../frontend/js/features/ai-assist/agent/background/background-run-client'
import { LocalCompileContext } from '@/shared/context/local-compile-context'
import {
  EditorProviders,
  PROJECT_ID,
} from '../../../../../../../test/frontend/helpers/editor-providers'
import { resetMeta } from '../../../../../../../test/frontend/helpers/reset-meta'

const STORED_PROVIDER = {
  type: 'openai' as const,
  baseUrl: 'https://api.openai.com/v1',
  apiKey: 'sk-test',
  model: 'gpt-4o-mini',
}

const RUNS = /\/ai-assist\/projects\/[^/]+\/runs$/
const MESSAGE = /\/runs\/[^/]+\/message$/
const TAKE_BACK = /\/runs\/[^/]+\/message\/[^/]+$/
const STOP = /\/ai-assist\/runs\/[^/]+\/stop$/

/** Stands in for a run's event stream; `emit` delivers an event to the panel. */
class FakeEventSource {
  static instances: FakeEventSource[] = []
  onmessage: ((message: { data: string }) => void) | null = null
  onerror: ((err: unknown) => void) | null = null
  seq = 0
  constructor(public url: string) {
    FakeEventSource.instances.push(this)
  }

  close() {}

  // The run client listens for heartbeats on the stream; the fake has none to send
  addEventListener() {}

  emit(event: Record<string, unknown>) {
    act(() => {
      this.onmessage?.({
        data: JSON.stringify({ seq: ++this.seq, event }),
      })
    })
  }
}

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

function routes({ message = { ok: true } as any } = {}) {
  let runs = 0
  fetchMock.post(MESSAGE, message)
  fetchMock.delete(TAKE_BACK, { ok: true })
  fetchMock.post(STOP, { ok: true }, { name: 'stop' })
  fetchMock.post(RUNS, () => ({ runId: `run-${++runs}` }))
}

function callsTo(matcher: RegExp) {
  return fetchMock.callHistory.calls().filter(call => matcher.test(call.url))
}

function bodiesTo(matcher: RegExp) {
  return callsTo(matcher).map(call =>
    JSON.parse(String(call.options?.body ?? '{}'))
  )
}

function composer() {
  return screen.getByPlaceholderText(
    /what would you like to do/i
  ) as HTMLTextAreaElement
}

function typeAndSend(text: string) {
  fireEvent.change(composer(), { target: { value: text } })
  fireEvent.keyDown(composer(), { key: 'Enter' })
}

async function startRun(text = 'fix the preamble') {
  typeAndSend(text)
  await waitFor(() => expect(callsTo(RUNS)).to.have.length(1))
  await waitFor(() => expect(FakeEventSource.instances).to.have.length(1))
  return FakeEventSource.instances[0]
}

describe('AgentPanel messages sent while a run is going', function () {
  let originalEventSource: any

  beforeEach(async function () {
    resetMeta()
    window.metaAttributesCache.set('ol-aiAssistEnabled', true)
    window.metaAttributesCache.set('ol-showAiFeatures', true)
    clearConversation(PROJECT_ID)
    fetchMock.removeRoutes().clearHistory()
    customLocalStorage.clear()
    providerStore._resetCachedSettings()
    fetchMock.get('/ai-assist/settings', { provider: STORED_PROVIDER })
    await providerStore.initServerSettings()
    customLocalStorage.setItem('ai-assist:consent', true)

    sinon.stub(ProjectSnapshot.prototype, 'refresh').resolves()
    sinon.stub(ProjectSnapshot.prototype, 'getDocPaths').returns(['main.tex'])
    sinon
      .stub(ProjectSnapshot.prototype, 'getDocContents')
      .callsFake(() => 'hi')
    sinon
      .stub(ProjectSnapshot.prototype, 'getBinaryFilePathsWithHash')
      .returns([])

    FakeEventSource.instances = []
    originalEventSource = globalThis.EventSource
    globalThis.EventSource = FakeEventSource as any
  })

  afterEach(function () {
    sinon.restore()
    globalThis.EventSource = originalEventSource
    clearConversation(PROJECT_ID)
    fetchMock.removeRoutes().clearHistory()
    customLocalStorage.clear()
  })

  it('waits for the target editor before accepting and for the server before showing Edited code', async function () {
    window.metaAttributesCache.set('ol-ExposedSettings', {
      ...window.metaAttributesCache.get('ol-ExposedSettings'), validRootDocExtensions: ['tex'],
    })
    routes()
    const approve = /\/ai-assist\/runs\/run-1\/approve$/
    fetchMock.post(approve, { ok: true })
    renderPanel()
    const stream = await startRun()
    const edit = { path: 'main.tex', oldText: 'hi', newText: 'hello', startLine: 1, action: 'edit' }
    stream.emit({ type: 'toolCallStarted', id: 'e', name: 'edit_file', args: edit })
    stream.emit({ type: 'awaitingApproval', id: 'e', kind: 'edit', edit })
    let requestId: string | undefined
    const read = (event: Event) => { requestId = (event as CustomEvent).detail.requestId }
    window.addEventListener('aiAssist:agentReadDoc', read)
    try {
      fireEvent.click(await screen.findByRole('button', { name: 'Accept' }))
      await waitFor(() => expect(requestId).to.be.a('string'))
      expect(callsTo(approve)).to.have.length(0)
      act(() => { window.dispatchEvent(new CustomEvent('aiAssist:agentReadDocResult', {
        detail: { requestId, text: 'hi', path: 'main.tex', docId: '_root_doc_id' },
      })) })
      await waitFor(() => expect(bodiesTo(approve)).to.deep.equal([{ accepted: true, id: 'e' }]))
      expect(screen.queryByText('Edited code')).not.to.exist
      stream.emit({ type: 'toolCallFinished', id: 'e', name: 'edit_file', result: { ...edit, status: 'applied' }, isError: false })
      expect(await screen.findByText('Edited code')).to.exist
      stream.emit({ type: 'turnFinished', reason: 'stop' })
    } finally {
      window.removeEventListener('aiAssist:agentReadDoc', read)
    }
  })

  it('posts feedback for the exact edit without opening the editor or accepting the write', async function () {
    routes()
    const approve = /\/ai-assist\/runs\/run-1\/approve$/
    fetchMock.post(approve, { ok: true })
    renderPanel()
    const stream = await startRun()
    const edit = { path: 'main.tex', oldText: 'a', newText: 'b', startLine: 1, action: 'edit' }
    stream.emit({ type: 'toolCallStarted', id: 'original', name: 'edit_file', args: edit })
    stream.emit({ type: 'awaitingApproval', id: 'original', kind: 'edit', edit })
    fireEvent.change(await screen.findByPlaceholderText(/what should the assistant change/i), {
      target: { value: '  Giữ nguyên tiêu đề  ' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Send feedback' }))
    await waitFor(() => expect(bodiesTo(approve)).to.deep.equal([
      { accepted: false, revise: true, note: 'Giữ nguyên tiêu đề', id: 'original' },
    ]))
    expect(screen.queryByText('Edited code')).not.to.exist
  })

  it('submits web page approval for the exact pending tool and keeps the card on failure', async function () {
    routes()
    const approve = /\/ai-assist\/runs\/run-1\/approve$/
    let attempts = 0
    fetchMock.post(approve, () => ++attempts === 1 ? { status: 503 } : { ok: true })
    renderPanel()
    const stream = await startRun()
    const args = { url: 'https://example.org/paper' }
    stream.emit({ type: 'toolCallStarted', id: 'fetch-one', name: 'web_fetch', args, step: 1 })
    stream.emit({ type: 'awaitingApproval', id: 'fetch-one', kind: 'connector', connector: {
      connectorId: 'web', connectorName: 'Web', toolName: 'web_fetch', args,
    } })
    fireEvent.click(await screen.findByRole('button', { name: 'Accept' }))
    await screen.findByText(/could not submit your decision/i)
    fireEvent.click(screen.getByRole('button', { name: 'Accept' }))
    await waitFor(() => expect(bodiesTo(approve)).to.have.length(2))
    for (const body of bodiesTo(approve)) expect(body).to.include({ id: 'fetch-one', accepted: true })
    await waitFor(() => expect(screen.queryByTestId('connector-approval-card')).to.equal(null))
    stream.emit({ type: 'toolCallFinished', id: 'fetch-one', name: 'web_fetch', result: { url: args.url }, isError: false })
    stream.emit({ type: 'turnFinished', reason: 'stop' })
  })

  it('shows one approval card when a later assistant turn reuses a call id', async function () {
    routes()
    renderPanel()
    const stream = await startRun()
    const args = { url: 'https://example.org/paper' }
    stream.emit({ type: 'toolCallStarted', id: 'same-id', name: 'web_fetch', args })
    stream.emit({ type: 'toolCallFinished', id: 'same-id', name: 'web_fetch', result: { status: 'rejected' }, isError: false })
    stream.emit({ type: 'userMessage', id: 'follow-up', text: 'Try again' })
    stream.emit({ type: 'toolCallStarted', id: 'same-id', name: 'web_fetch', args })
    stream.emit({ type: 'awaitingApproval', id: 'same-id', kind: 'connector', connector: {
      connectorId: 'web', connectorName: 'Web', toolName: 'web_fetch', args,
    } })
    expect(await screen.findAllByTestId('connector-approval-card')).to.have.length(1)
  })

  it('keeps the actual run mode when a manual-mode request fails', async function () {
    routes()
    const mode = /\/runs\/run-1\/mode$/
    fetchMock.post(mode, { status: 503 })
    renderPanel()
    const stream = await startRun()
    stream.emit({ type: 'modeChanged', mode: 'acceptEdits', source: 'user' })
    const toggle = screen.getByRole('button', { name: /select mode/i })
    await waitFor(() => expect(toggle.textContent).to.contain('Accept edits'))
    fireEvent.click(toggle)
    fireEvent.click(screen.getByText('Manual'))
    await waitFor(() => expect(callsTo(mode)).to.have.length(1))
    await screen.findByRole('alert')
    expect(toggle.textContent).to.contain('Accept edits')
    expect((toggle as HTMLButtonElement).disabled).to.equal(false)
  })

  it('waits for the run mode event, not just HTTP success, before showing manual mode', async function () {
    routes()
    const mode = /\/runs\/run-1\/mode$/
    fetchMock.post(mode, { ok: true })
    renderPanel()
    const stream = await startRun()
    stream.emit({ type: 'modeChanged', mode: 'acceptEdits', source: 'user' })
    const toggle = screen.getByRole('button', { name: /select mode/i })
    await waitFor(() => expect(toggle.textContent).to.contain('Accept edits'))
    fireEvent.click(toggle)
    fireEvent.click(screen.getByText('Manual'))
    await waitFor(() => expect(callsTo(mode)).to.have.length(1))
    expect(toggle.textContent).to.contain('Submitting')
    expect((toggle as HTMLButtonElement).disabled).to.equal(true)
    stream.emit({ type: 'modeChanged', mode: 'manual', source: 'user' })
    await waitFor(() => expect(toggle.textContent).to.contain('Manual'))
  })

  it('queues the message and stores the turn the run was sent, for the next run to resend', async function () {
    routes()
    renderPanel()
    const stream = await startRun()
    stream.emit({ type: 'text', text: 'Reading main.tex.' })

    typeAndSend('also the date')
    await waitFor(() => expect(callsTo(MESSAGE)).to.have.length(1))
    const queued = bodiesTo(MESSAGE)[0]
    expect(queued.text).to.equal('also the date')
    expect(queued.contextText).to.include('<project-context turn="2"')
    expect(callsTo(RUNS)).to.have.length(1)
    expect(screen.getByText('Queued')).to.exist

    // Read by the run: no longer greyed
    stream.emit({
      type: 'userMessage',
      id: queued.id,
      text: queued.text,
      contextText: queued.contextText,
    })
    expect(screen.queryByText('Queued')).to.equal(null)
    stream.emit({ type: 'text', text: 'Done.' })
    stream.emit({ type: 'turnFinished', reason: 'stop' })

    typeAndSend('thanks')
    await waitFor(() => expect(callsTo(RUNS)).to.have.length(2))
    const transcript = bodiesTo(RUNS)[1].transcript
    // In the order the run read it, with the envelope it was sent
    expect(transcript.map((entry: any) => entry.role)).to.deep.equal([
      'user',
      'assistant',
      'user',
      'assistant',
      'user',
    ])
    expect(transcript[2]).to.deep.include({
      id: queued.id,
      text: 'also the date',
      contextText: queued.contextText,
      sentDuringRun: true,
    })
    expect(transcript[2].pending).to.equal(undefined)
  })

  it('hands messages typed in quick succession to the run in order, each built on the one before', async function () {
    routes()
    renderPanel()
    await startRun()

    typeAndSend('one')
    typeAndSend('two')
    typeAndSend('three')

    await waitFor(() => expect(callsTo(MESSAGE)).to.have.length(3))
    const sent = bodiesTo(MESSAGE)
    expect(sent.map(body => body.text)).to.deep.equal(['one', 'two', 'three'])
    expect(
      sent.map(body => body.contextText.match(/turn="(\d+)"/)?.[1])
    ).to.deep.equal(['2', '3', '4'])
    expect(callsTo(RUNS)).to.have.length(1)
  })

  it('starts a run for a message the finishing run turned away, once its reply has landed', async function () {
    routes({ message: 409 })
    renderPanel()
    const stream = await startRun()

    typeAndSend('one more thing')
    await waitFor(() => expect(callsTo(MESSAGE)).to.have.length(1))
    // The run that refused it is still delivering its last events
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(callsTo(RUNS)).to.have.length(1)

    stream.emit({ type: 'text', text: 'Finished the first.' })
    stream.emit({ type: 'turnFinished', reason: 'stop' })

    await waitFor(() => expect(callsTo(RUNS)).to.have.length(2))
    const transcript = bodiesTo(RUNS)[1].transcript
    expect(transcript.map((entry: any) => entry.text)).to.deep.equal([
      'fix the preamble',
      'Finished the first.',
      'one more thing',
    ])
    expect(transcript[2].pending).to.equal(undefined)
  })

  it('sends what was queued next when the run is stopped, as Claude Code does', async function () {
    routes()
    renderPanel()
    const stream = await startRun()

    typeAndSend('do this instead')
    await waitFor(() => expect(callsTo(MESSAGE)).to.have.length(1))

    fireEvent.click(screen.getByLabelText('Stop (Esc)'))
    await waitFor(() => expect(callsTo(STOP)).to.have.length(1))
    // A result the run had before it saw the stop arrives after it: the next
    // run waits for the stopped one to end, and is sent it
    stream.emit({
      type: 'toolCallStarted',
      id: 'r1',
      name: 'read_file',
      args: { path: 'main.tex' },
      step: 1,
    })
    stream.emit({
      type: 'toolCallFinished',
      id: 'r1',
      result: { content: 'x' },
      isError: false,
    })
    expect(callsTo(RUNS)).to.have.length(1)
    stream.emit({ type: 'turnFinished', reason: 'aborted' })

    await waitFor(() => expect(callsTo(RUNS)).to.have.length(2))
    expect(callsTo(STOP)).to.have.length(1)
    const sent = bodiesTo(RUNS)[1].transcript
    expect(
      sent.find((entry: any) => entry.role === 'assistant').toolCalls[0]
    ).to.deep.include({ id: 'r1', result: { content: 'x' } })
    const transcript = bodiesTo(RUNS)[1].transcript
    expect(transcript.at(-1)).to.deep.include({ text: 'do this instead' })
    expect(transcript.at(-1).pending).to.equal(undefined)
  })

  it('says so when Stop did not reach the server, and tries it again', async function () {
    // The last events of a stopped run are waited for
    this.timeout(15_000)
    const text = 'Couldn’t stop the AI. It may still be making changes.'
    routes()
    fetchMock.modifyRoute('stop', { response: 403 })
    renderPanel()
    await startRun()

    fireEvent.click(screen.getByLabelText('Stop (Esc)'))
    await screen.findByText(text, {}, { timeout: 8_000 })
    // So that a reload follows the run again
    expect(getStoredActiveRunId(PROJECT_ID)).to.equal('run-1')

    fetchMock.modifyRoute('stop', { response: { ok: true } })
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(callsTo(STOP)).to.have.length(2))
    await waitFor(() => expect(screen.queryByText(text)).not.to.exist)
    expect(callsTo(STOP)[1].url).to.contain('/runs/run-1/stop')
    expect(callsTo(RUNS)).to.have.length(1)
    expect(getStoredActiveRunId(PROJECT_ID)).to.equal(null)
  })

  it('starts no run when stopped while the message is being prepared', async function () {
    routes()
    let ready = () => {}
    ;(ProjectSnapshot.prototype.refresh as sinon.SinonStub).returns(
      new Promise<void>(resolve => {
        ready = resolve
      })
    )
    renderPanel()
    typeAndSend('fix the preamble')
    fireEvent.click(await screen.findByLabelText('Stop (Esc)'))
    await act(async () => {
      ready()
      await new Promise(resolve => setTimeout(resolve, 100))
    })
    expect(callsTo(RUNS)).to.have.length(0)
    expect(screen.queryByLabelText('Stop (Esc)')).not.to.exist

    // The next message starts a run as usual
    typeAndSend('try again')
    await waitFor(() => expect(callsTo(RUNS)).to.have.length(1))
  })

  it('keeps the chat and draft when the search availability request fails', async function () {
    window.metaAttributesCache.set('ol-aiAssistWebToolsEnabled', true)
    fetchMock.get(/\/web-tools\/search-availability$/, 500)
    routes()
    renderPanel()
    await startRun('keep this conversation')
    fireEvent.change(composer(), { target: { value: 'keep this draft' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add files or actions' }))
    await waitFor(() => expect(callsTo(/\/web-tools\/search-availability$/)).to.have.length(1))
    expect((screen.getByRole('menuitemcheckbox', { name: 'Web search' }) as HTMLButtonElement).disabled).to.equal(true)
    expect(screen.getByText('keep this conversation')).to.exist
    expect(composer().value).to.equal('keep this draft')
  })

  for (const searchEnabled of [true, false]) {
    it(`restores web search ${searchEnabled ? 'enabled' : 'disabled'} when taking back a queued prompt`, async function () {
      window.metaAttributesCache.set('ol-aiAssistWebToolsEnabled', true)
      fetchMock.get(/\/web-tools\/search-availability$/, { available: true })
      routes()
      renderPanel()
      await startRun()

      const menu = () => fireEvent.click(screen.getByRole('button', { name: 'Add files or actions' }))
      const search = () => screen.getByRole('menuitemcheckbox', { name: 'Web search' })
      menu()
      await waitFor(() => expect((search() as HTMLButtonElement).disabled).to.equal(false))
      expect(search().getAttribute('aria-checked')).to.equal('true')
      if (!searchEnabled) fireEvent.click(search())
      menu()
      typeAndSend('restore my choice')
      await waitFor(() => expect(callsTo(MESSAGE)).to.have.length(1))

      expect(bodiesTo(MESSAGE)[0].webSearchEnabled).to.equal(searchEnabled)
      menu()
      await waitFor(() => expect((search() as HTMLButtonElement).disabled).to.equal(false))
      fireEvent.click(search())
      menu()
      fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
      await waitFor(() => expect(composer().value).to.equal('restore my choice'))
      menu()
      await waitFor(() => expect((search() as HTMLButtonElement).disabled).to.equal(false))
      expect(search().getAttribute('aria-checked')).to.equal(String(searchEnabled))
    })
  }

  it('takes a queued message back into the composer before the run reads it', async function () {
    routes()
    renderPanel()
    const stream = await startRun()

    typeAndSend('wrong idea')
    await waitFor(() => expect(callsTo(MESSAGE)).to.have.length(1))
    const queued = bodiesTo(MESSAGE)[0]

    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))

    await waitFor(() => expect(composer().value).to.equal('wrong idea'))
    const takeBack = callsTo(TAKE_BACK)
    expect(takeBack).to.have.length(1)
    expect(takeBack[0].options?.method?.toUpperCase()).to.equal('DELETE')
    expect(takeBack[0].url).to.include(`/message/${queued.id}`)
    expect(screen.queryByText('Queued')).to.equal(null)

    // Nothing is left for the run to have missed, so nothing is resent
    stream.emit({ type: 'turnFinished', reason: 'stop' })
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(callsTo(RUNS)).to.have.length(1)
  })
})
