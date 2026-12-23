import React from 'react'
import { expect } from 'chai'
import sinon from 'sinon'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import fetchMock from 'fetch-mock'
import customLocalStorage from '@/infrastructure/local-storage'
import { resetMeta } from '../../../../../../test/frontend/helpers/reset-meta'
import { EditorProviders, PROJECT_ID } from '../../../../../../test/frontend/helpers/editor-providers'
import { ProjectSnapshot } from '@/infrastructure/project-snapshot'
import { EditorManagerContext } from '@/features/ide-react/context/editor-manager-context'
import { LocalCompileContext } from '@/shared/context/local-compile-context'
import { clearFixStore, getStoredFix, getLastCompletedFix } from '../../../../frontend/js/features/ai-assist/agent/fix-store'
import { takePendingHandoff } from '../../../../frontend/js/features/ai-assist/agent/chat-handoff'
import SuggestFixPanel from '../../../../frontend/js/features/ai-assist/components/suggest-fix-panel'
import { initServerSettings } from '../../../../frontend/js/features/ai-assist/provider-store'

const LOG_ENTRY = {
  key: 'entry-1', file: 'chapter3.tex', line: 87, level: 'error',
  message: 'Undefined control sequence', raw: 'l.87 \\includegraphics',
}
const RUNS = `/ai-assist/projects/${PROJECT_ID}/runs`
const APPROVE = '/ai-assist/runs/run-fix/approve'
const STOP = '/ai-assist/runs/run-fix/stop'
const EDIT = { path: 'main.tex', oldText: 'hello', newText: 'hello world', startLine: 3 }

function open() {
  window.dispatchEvent(new CustomEvent('aiAssist:suggestFix', { detail: { entryId: 'entry-1' } }))
}

const MockEditorManagerProvider: React.FC<React.PropsWithChildren> = ({ children }) => (
  <EditorManagerContext.Provider value={{
    getEditorType: () => 'source', getCurrentDocValue: () => null,
    getCurrentDocumentId: () => '_root_doc_id', setIgnoringExternalUpdates: () => {},
    openDocWithId: async () => undefined, openDoc: async () => undefined,
    openDocs: { unsavedDocs: () => [] }, openFileWithId: () => {}, openInitialDoc: async () => undefined,
    isLoading: false, jumpToLine: () => {}, debugTimers: { current: {} },
  } as any}>{children}</EditorManagerContext.Provider>
)
const MockLocalCompileProvider: React.FC<React.PropsWithChildren> = ({ children }) => (
  <LocalCompileContext.Provider value={{
    autoCompile: false, compiling: false, startCompile: async () => {}, logEntries: [], rawLog: '',
  } as any}>{children}</LocalCompileContext.Provider>
)
function renderPanel(logEntry: any = LOG_ENTRY) {
  return render(<EditorProviders mockCompileOnLoad={false} providers={{
    EditorManagerProvider: MockEditorManagerProvider, LocalCompileProvider: MockLocalCompileProvider,
  }}><SuggestFixPanel logEntry={logEntry} /></EditorProviders>)
}

// Exercise the real hook and client; only the HTTP and SSE server boundary is fake.
class FakeEventSource {
  static CONNECTING = 0
  static OPEN = 1
  static CLOSED = 2
  static instances: FakeEventSource[] = []
  onmessage: ((event: any) => void) | null = null
  onerror: ((event: any) => void) | null = null
  readyState = FakeEventSource.OPEN
  closed = false
  seq = 0
  constructor(public url: string) { FakeEventSource.instances.push(this) }
  addEventListener() {}
  close() { this.closed = true; this.readyState = FakeEventSource.CLOSED }
  send(event: object) {
    act(() => this.onmessage?.({ data: JSON.stringify({ seq: ++this.seq, event }) }))
  }
}

function approval(stream: FakeEventSource, id = 'proposal-1', newText = 'hello world') {
  const edit = { ...EDIT, newText }
  stream.send({ type: 'toolCallStarted', id, name: 'edit_file', args: edit })
  stream.send({ type: 'awaitingApproval', id, kind: 'edit', edit })
}
const CHECK = { compiled: true, targetResolved: true, newErrors: [], newErrorCount: 0, remainingErrors: 0 }
const FINGERPRINT = 'chapter3.tex:87:Undefined control sequence'
function applyEdit(stream: FakeEventSource) {
  stream.send({ type: 'toolCallStarted', id: 'e1', name: 'edit_file', args: EDIT })
  stream.send({ type: 'toolCallFinished', id: 'e1', name: 'edit_file', result: { status: 'applied', path: 'main.tex', startLine: 3 }, isError: false })
}
function finishBuild(stream: FakeEventSource, fixCheck: object = CHECK) {
  stream.send({ type: 'toolCallStarted', id: 'c1', name: 'compile_project', args: {} })
  stream.send({ type: 'toolCallFinished', id: 'c1', name: 'compile_project', result: { status: 'success', errors: [], warnings: [], fixCheck }, isError: false })
}
async function start() {
  renderPanel()
  open()
  await waitFor(() => expect(FakeEventSource.instances).to.have.length(1))
  return FakeEventSource.instances[0]
}
function requestBody(url: string, index = 0) {
  return JSON.parse(String(fetchMock.callHistory.calls(url)[index].options.body))
}

describe('SuggestFixPanel background run', function () {
  let originalEventSource: typeof EventSource
  let onReadDoc: EventListener
  let startResponse: () => any
  beforeEach(async function () {
    clearFixStore()
    fetchMock.removeRoutes().clearHistory()
    customLocalStorage.clear()
    fetchMock.get('/ai-assist/settings', { provider: {
      type: 'openai', baseUrl: 'https://api.openai.com/v1', apiKey: 'sk-test', model: 'gpt-4o-mini',
    } })
    await initServerSettings({ refresh: true })
    customLocalStorage.setItem('ai-assist:consent', true)
    resetMeta()
    window.metaAttributesCache.set('ol-ExposedSettings', { validRootDocExtensions: ['tex', 'latex'] })
    window.metaAttributesCache.set('ol-aiAssistEnabled', true)
    window.metaAttributesCache.set('ol-showAiFeatures', true)
    document.body.innerHTML = ''
    sinon.stub(ProjectSnapshot.prototype, 'refresh').resolves()
    sinon.stub(ProjectSnapshot.prototype, 'getDocPaths').returns(['main.tex', 'chapter3.tex'])
    sinon.stub(ProjectSnapshot.prototype, 'getDocContents').returns('\\documentclass{article}\n\\begin{document}\nhello\n\\end{document}')
    sinon.stub(ProjectSnapshot.prototype, 'getBinaryFilePathsWithHash').returns([])
    onReadDoc = (event: Event) => window.dispatchEvent(new CustomEvent('aiAssist:agentReadDocResult', {
      detail: { requestId: (event as CustomEvent).detail.requestId, text: 'hello' },
    }))
    window.addEventListener('aiAssist:agentReadDoc', onReadDoc)
    originalEventSource = globalThis.EventSource
    FakeEventSource.instances = []
    globalThis.EventSource = FakeEventSource as any
    startResponse = () => ({ runId: 'run-fix' })
    fetchMock.post(RUNS, () => startResponse())
    fetchMock.post(APPROVE, {})
    fetchMock.post(STOP, {})
  })
  afterEach(function () {
    cleanup()
    globalThis.EventSource = originalEventSource
    window.removeEventListener('aiAssist:agentReadDoc', onReadDoc)
    sinon.restore()
    fetchMock.removeRoutes().clearHistory()
    customLocalStorage.clear()
  })

  it('starts a separate manual fix run with the compile context, not local provider or web preparation requests', async function () {
    window.metaAttributesCache.set('ol-aiAssistWebToolsEnabled', true)
    const stream = await start()
    const body = requestBody(RUNS)
    expect(body).to.include({ source: 'suggest-fix', mode: 'manual' })
    expect(body).not.to.have.property('chatId')
    expect(body).not.to.have.property('connectorIds')
    expect(JSON.stringify(body.transcript)).to.include('Undefined control sequence')
    expect(stream.url).to.include(`/runs/run-fix/stream?since=0`)
    expect(fetchMock.callHistory.calls('/ai-assist/providers/chat')).to.have.length(0)
    expect(fetchMock.callHistory.calls(`express:/ai-assist/projects/:projectId/web-tools`)).to.have.length(0)
  })

  it('sends the entry to fix and the log it came from', async function () {
    await start()
    const { fixContext } = requestBody(RUNS)
    expect(fixContext.target).to.include({
      level: 'error', message: 'Undefined control sequence', file: 'chapter3.tex', line: 87,
    })
    expect(fixContext.before).to.deep.equal({ errors: [], warnings: [] })
  })

  for (const [name, check, text] of [
    ['gone', CHECK, /this problem is gone/],
    ['still there', { ...CHECK, targetResolved: false, remainingErrors: 1 }, /this problem is still there/],
    ['not verified', { ...CHECK, compiled: false, targetResolved: null }, /could not confirm/],
  ] as const) {
    it(`shows that the problem is ${name} after the build`, async function () {
      const stream = await start()
      applyEdit(stream)
      finishBuild(stream, check)
      stream.send({ type: 'turnFinished', reason: 'stop' })
      expect(await screen.findByText(text)).to.exist
    })
  }

  it('lists the errors that are new after the build', async function () {
    const stream = await start()
    applyEdit(stream)
    finishBuild(stream, { ...CHECK, newErrors: [{ file: 'main.tex', line: 9, message: 'Missing $ inserted.' }], newErrorCount: 1, remainingErrors: 1 })
    expect(await screen.findByText(/New errors after the fix/)).to.exist
    expect(screen.getByText(/main\.tex:9 Missing \$ inserted\./)).to.exist
    stream.send({ type: 'turnFinished', reason: 'stop' })
  })

  it('follows a run whose edit is in when the new log takes the panel away', async function () {
    const { unmount } = renderPanel()
    open()
    await waitFor(() => expect(FakeEventSource.instances).to.have.length(1))
    applyEdit(FakeEventSource.instances[0])
    unmount()
    expect(fetchMock.callHistory.calls(STOP)).to.have.length(0)
    expect(FakeEventSource.instances[0].closed).to.be.true
    const follower = FakeEventSource.instances[1]
    expect(follower.url).to.include('/runs/run-fix/stream?since=2')
    follower.seq = 2
    finishBuild(follower)
    follower.send({ type: 'turnFinished', reason: 'stop' })
    await waitFor(() => expect(getStoredFix(PROJECT_ID, 'entry-1', FINGERPRINT)).to.include({ running: false, error: null }))
    expect(getLastCompletedFix(PROJECT_ID)?.fingerprint).to.equal(FINGERPRINT)
    const saved = getStoredFix(PROJECT_ID, 'entry-1', FINGERPRINT)
    expect(JSON.stringify(saved?.transcript)).to.include('"targetResolved":true')
  })

  it('hands a followed run back to the panel of the same problem', async function () {
    const { unmount } = renderPanel()
    open()
    await waitFor(() => expect(FakeEventSource.instances).to.have.length(1))
    applyEdit(FakeEventSource.instances[0])
    unmount()
    // Every build gives its entries new keys
    renderPanel({ ...LOG_ENTRY, key: 'entry-2' })
    await waitFor(() => expect(FakeEventSource.instances).to.have.length(3))
    expect(FakeEventSource.instances[1].closed).to.be.true
    expect(screen.queryByText(/Couldn.t finish this request/)).to.not.exist
    const stream = FakeEventSource.instances[2]
    stream.seq = 2
    finishBuild(stream, { ...CHECK, targetResolved: false, remainingErrors: 1 })
    stream.send({ type: 'turnFinished', reason: 'stop' })
    expect(await screen.findByText(/this problem is still there/)).to.exist
    expect(fetchMock.callHistory.calls(STOP)).to.have.length(0)
  })

  it('does not start hidden runs for non-fixable entries', async function () {
    for (const level of ['info', 'typesetting']) {
      const { container, unmount } = renderPanel({ ...LOG_ENTRY, level })
      open()
      await new Promise(resolve => setTimeout(resolve, 30))
      expect(container.innerHTML).to.equal('')
      unmount()
    }
    expect(fetchMock.callHistory.calls(RUNS)).to.have.length(0)
  })

  it('renders markdown and hands the completed fix transcript to chat', async function () {
    const stream = await start()
    stream.send({ type: 'text', text: 'Add `\\usepackage{graphicx}` to the preamble.' })
    stream.send({ type: 'turnFinished', reason: 'stop' })
    await waitFor(() => expect(screen.getByText('\\usepackage{graphicx}').closest('code')).to.exist)
    fireEvent.click(await screen.findByRole('button', { name: 'Continue in chat' }))
    const handoff = takePendingHandoff(PROJECT_ID)
    expect(handoff?.contextText).to.include('graphicx')
    expect(handoff?.contextText).to.include('Undefined control sequence')
  })

  it('submits feedback for the pending call and displays only the revised diff for approval', async function () {
    const stream = await start()
    approval(stream)
    const note = String.raw`Keep "hello" and add \LaTeX{}`
    fireEvent.change(await screen.findByRole('textbox'), { target: { value: note } })
    fireEvent.click(screen.getByRole('button', { name: 'Send feedback' }))
    await waitFor(() => expect(fetchMock.callHistory.calls(APPROVE)).to.have.length(1))
    expect(requestBody(APPROVE)).to.include({ id: 'proposal-1', accepted: false, revise: true, note })
    stream.send({ type: 'toolCallFinished', id: 'proposal-1', name: 'edit_file', result: { status: 'rejected', revise: true }, isError: false })
    approval(stream, 'proposal-2', 'revised proposal')
    expect(await screen.findByText(/revised proposal/)).to.exist
    expect(screen.queryByText('hello world')).not.to.exist
    expect(await screen.findByText(/Feedback sent/)).to.exist
  })

  it('keeps the feedback receipt when the provider cannot propose a revision', async function () {
    const stream = await start()
    approval(stream)
    fireEvent.change(await screen.findByRole('textbox'), { target: { value: 'another change' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send feedback' }))
    await waitFor(() => expect(fetchMock.callHistory.calls(APPROVE)).to.have.length(1))
    stream.send({ type: 'toolCallFinished', id: 'proposal-1', name: 'edit_file', result: {
      status: 'rejected', revise: true, note: 'another change',
    }, isError: false })
    stream.send({ type: 'error', code: 'revisionNotProposed', message: 'No revised proposal.' })
    expect(await screen.findByRole('alert')).to.exist
    expect(await screen.findByText(/Feedback sent/)).to.exist
    expect(screen.queryByRole('button', { name: 'Stop' })).not.to.exist
    expect(screen.queryByRole('button', { name: 'Accept' })).not.to.exist
  })

  for (const accepted of [true, false]) {
    it(`${accepted ? 'accepts' : 'rejects'} the server approval and renders its receipt`, async function () {
      const stream = await start()
      approval(stream)
      fireEvent.click(await screen.findByRole('button', { name: accepted ? 'Accept' : 'Reject' }))
      await waitFor(() => expect(fetchMock.callHistory.calls(APPROVE)).to.have.length(1))
      expect(requestBody(APPROVE)).to.include({ id: 'proposal-1', accepted })
      stream.send({ type: 'toolCallFinished', id: 'proposal-1', name: 'edit_file', result: { status: accepted ? 'applied' : 'rejected', path: 'main.tex', startLine: 3 }, isError: false })
      stream.send({ type: 'turnFinished', reason: 'stop' })
      expect(await screen.findByText(accepted ? /Edited 1 file/i : /1 edit rejected/i)).to.exist
      expect(screen.queryByRole('button', { name: 'Accept' })).not.to.exist
    })
  }

  it('offers web fetch approval without an edit and submits the decision', async function () {
    const stream = await start()
    const args = { url: 'https://example.com/page' }
    stream.send({ type: 'toolCallStarted', id: 'web-1', name: 'web_fetch', args })
    stream.send({ type: 'awaitingApproval', id: 'web-1', kind: 'connector', connector: {
      connectorId: 'web', connectorName: 'Web', toolName: 'web_fetch', args,
    } })
    expect(await screen.findByText(/example.com\/page/)).to.exist
    fireEvent.click(await screen.findByRole('option', { name: /No/ }))
    await waitFor(() => expect(fetchMock.callHistory.calls(APPROVE)).to.have.length(1))
    expect(requestBody(APPROVE)).to.include({ id: 'web-1', accepted: false })
  })

  for (const action of ['stop', 'unmount']) {
    it(`stops a run whose start response arrives after ${action}`, async function () {
      let finish!: (response: object) => void
      startResponse = () => new Promise(resolve => { finish = resolve })
      const { unmount } = renderPanel()
      open()
      await waitFor(() => expect(finish).to.be.a('function'))
      if (action === 'stop') fireEvent.click(screen.getByRole('button', { name: 'Stop' }))
      else unmount()
      await act(async () => { finish({ runId: 'run-fix' }) })
      await waitFor(() => expect(fetchMock.callHistory.calls(STOP)).to.have.length(1))
      expect(FakeEventSource.instances).to.have.length(0)
    })
  }

  it('removes a stale approval when the server finishes its tool call', async function () {
    const stream = await start()
    approval(stream)
    expect(await screen.findByRole('button', { name: 'Accept' })).to.exist
    stream.send({ type: 'toolCallFinished', id: 'proposal-1', name: 'edit_file', result: { status: 'rejected' }, isError: false })
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Accept' })).not.to.exist)
    expect(fetchMock.callHistory.calls(APPROVE)).to.have.length(0)
  })

  for (const code of ['providerError', 'providerTimeout']) {
    it(`shows terminal ${code} instead of an indefinite spinner`, async function () {
      const stream = await start()
      stream.send({ type: 'error', code, message: '' })
      const alert = await screen.findByRole('alert')
      expect(alert.textContent).to.include('Couldn’t finish this request.')
      expect(screen.queryByRole('button', { name: 'Stop' })).not.to.exist
      expect(screen.getByRole('button', { name: /Retry/ })).to.exist
      expect(stream.closed).to.be.true
    })
  }

  it('stops only the fix run when Stop is clicked', async function () {
    customLocalStorage.setItem(`ai-assist:active-run:${PROJECT_ID}`, 'run-main')
    const stream = await start()
    fireEvent.click(await screen.findByRole('button', { name: 'Stop' }))
    await waitFor(() => expect(fetchMock.callHistory.calls(STOP)).to.have.length(1))
    stream.send({ type: 'turnFinished', reason: 'aborted' })
    await waitFor(() => expect(stream.closed).to.be.true)
    expect(customLocalStorage.getItem(`ai-assist:active-run:${PROJECT_ID}`)).to.equal('run-main')
  })

  it('stops its own run and closes the stream on unmount without clearing main chat', async function () {
    customLocalStorage.setItem(`ai-assist:active-run:${PROJECT_ID}`, 'run-main')
    const { unmount } = renderPanel()
    open()
    await waitFor(() => expect(FakeEventSource.instances).to.have.length(1))
    unmount()
    await waitFor(() => expect(fetchMock.callHistory.calls(STOP)).to.have.length(1))
    FakeEventSource.instances[0].send({ type: 'turnFinished', reason: 'aborted' })
    await waitFor(() => expect(FakeEventSource.instances[0].closed).to.be.true)
    expect(customLocalStorage.getItem(`ai-assist:active-run:${PROJECT_ID}`)).to.equal('run-main')
  })
})
