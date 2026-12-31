import { describe, it, beforeEach, afterEach, vi } from 'vitest'

const adminSwitches = vi.hoisted(() => ({ value: {} }))
vi.mock('../../../../../app/src/Features/Subscription/AdminFeatureOverride.mjs', async importOriginal => ({
  ...await importOriginal(),
  getAdminFeatureOverrides: async () => adminSwitches.value,
  getAdminFeatureOverride: async (_userId, key) => adminSwitches.value[key],
}))

const scopeOverride = vi.hoisted(() => ({ denyTool: null }))
vi.mock('../../../app/src/AiAssistSlashCommands.mjs', async importOriginal => {
  const actual = await importOriginal()
  return {
    ...actual,
    scopeDecision: (scope, name, options) =>
      scopeOverride.denyTool === name ? 'deny' : actual.scopeDecision(scope, name, options),
  }
})

vi.mock('../../../app/src/AiAssistPreference.mjs', () => ({
  isAiEnabled: async () => true,
}))

vi.mock('../../../app/src/AiAssistMeteredProvider.mjs', () => ({
  meteredProvider: client => client,
  MAX_OUTPUT_TOKENS: 4096,
}))
import { expect } from 'chai'
import sinon from 'sinon'
import {
  AiAssistRunManager,
  FINAL_REPLY_NUDGE,
  SENT_DURING_RUN_NOTE,
  TRIM_TARGET_FRACTION,
  WEB_CALL_NUDGE,
  anchorAt,
  anchoredRequestCount,
  applyContextBudget,
  applyContextTrim,
  autoCompactionAllowed,
  latestContextTrim,
  queuedEntry,
  rememberPageLinks,
  rememberSearchResults,
  rememberTypedUrls,
  rememberUrl,
  recordContextTrim,
  recordRunStep,
  usageTokens,
  extractTextToolCall,
  toAgentMessages,
  toQueuedMessage,
  toolMessageIsError,
  userTurnContent,
} from '../../../app/src/AiAssistRunManager.mjs'
import { labelBeforeChange as realLabelBeforeChange } from '../../../app/src/AiAssistVersionLabels.mjs'
import { scopeRefusal } from '../../../app/src/AiAssistSlashCommands.mjs'
import { decide } from '../../../app/src/AiAssistModePolicy.mjs'
import { openWebCache, ownerLinks } from '../../../app/src/web-fetch/cache-store.mjs'
import Settings from '@overleaf/settings'
import {
  emptyAgentState,
  reduceAgentEvent,
} from '../../../frontend/js/features/ai-assist/agent/agent-state.ts'
import { hydrateTranscript } from '../../../app/src/AiAssistChatHistoryStore.mjs'
import {
  contextThresholds,
  estimateRequestTokens,
  estimateToolTokens,
} from '../../../app/src/AiAssistContextUsage.mjs'

// A decision answers the approval pending for the run: its id is read from the manager.
async function approveFor(manager, runId, decision) {
  const pending = manager.activeRuns.get(runId)?.approvalResolver?.pendingId
  return manager.approveEdit(runId, { ...decision, id: pending })
}

// startRun resolves once the run record exists; the loop runs in the background.
// Tests wait for the loop so they can read its events.
async function startRunForTest(manager, args) {
  await manager.startRun(args)
  await manager.waitForRun(args.runId)
}

describe('AiAssistRunManager', function () {
  let manager
  let mockStore
  let mockTools
  let mockClient
  let labelBeforeChange

  beforeEach(function () {
    adminSwitches.value = {}
    labelBeforeChange = sinon.stub().resolves()
    mockStore = {
      createRun: sinon.stub().resolves(),
      appendEvent: sinon.stub().resolves(1),
      updateStatus: sinon.stub().resolves(),
      setPendingApproval: sinon.stub().resolves(),
      clearPendingApproval: sinon.stub().resolves(),
      getRun: sinon.stub().resolves({ status: 'running' }),
      touchHeartbeat: sinon.stub().resolves(),
    }

    mockTools = {
      execute: sinon.stub().resolves({ content: 'file content' }),
      _resolveDoc: sinon.stub().resolves({ _id: 'doc_123', lines: ['a'] }),
      // An edit applies on its own in acceptEdits only when its match is exact
      checkEdit: sinon.stub().resolves({
        status: 'ok',
        path: 'main.tex',
        matchKind: 'exact',
        crossFile: false,
      }),
    }

    mockClient = {
      streamChat: sinon.stub(),
    }

    manager = new AiAssistRunManager({
      assertProjectAccess: async () => {},
      store: mockStore,
      tools: mockTools,
      clientFactory: () => mockClient,
      checkpointStore: { saveCheckpoint: sinon.stub().resolves({}) },
      labelBeforeChange,
    })
  })

  it('passes the validated run origin without changing the feature label', async function () {
    mockTools.getToolSpecs = () => []
    mockClient.streamChat.callsFake(async function* () { yield { type: 'text', text: 'Done' } })
    const requestClient = sinon.spy(manager, 'createRequestClient')
    const webFactory = sinon.stub().returns({ getToolSpecs: () => [], canSearch: () => true })
    manager.webToolsFactory = webFactory
    {
      const cases = [
        [{}, 'chat'], [{ source: 'suggest-fix' }, 'suggest-fix'],
      ]
      for (const [args, origin] of cases) {
        await startRunForTest(manager, {
          runId: `origin-${origin}`, projectId: 'p1', userId: 'u1',
          transcript: [{ role: 'user', text: 'hello' }],
          providerSettings: { type: 'openai', apiKey: 'k', model: 'gpt-4o' },
          webSearchSettings: { type: 'searxng', baseUrl: 'http://searxng:8080' },
          ...args,
        })
        expect(requestClient.lastCall.args.slice(2)).to.deep.equal(['chat', origin])
        expect(webFactory.lastCall.args).to.have.length(2)
      }
    }
  })

  it('records suggest-fix runs as manual and refuses live mode changes', async function () {
    sinon.stub(manager, '_runInBackground').resolves()
    await manager.startRun({ runId: 'fix-1', projectId: 'p1', userId: 'u1', source: 'suggest-fix', mode: 'acceptEdits' })
    expect(mockStore.createRun.firstCall.args[0]).to.include({ mode: 'manual' })
    expect(mockStore.createRun.firstCall.args[0].metadata).to.deep.equal({ source: 'suggest-fix' })
    manager.activeRuns.set('fix-1', { source: 'suggest-fix', mode: 'manual' })
    await manager.setMode('fix-1', 'acceptEdits')
    expect(manager.activeRuns.get('fix-1').mode).to.equal('manual')
    manager.activeRuns.delete('fix-1')
  })

  it('restricts advertised and dispatched suggest-fix tools, including batched reads', async function () {
    const spec = name => ({ name, description: name, parameters: { type: 'object', properties: {} } })
    mockTools.getToolSpecs = () => ['read_file', 'edit_file', 'create_file', 'get_project_settings'].map(spec)
    let step = 0
    mockClient.streamChat.callsFake(async function* () {
      if (++step === 1) {
        yield { type: 'tool_call', id: 'read', name: 'read_file', args: { path: 'main.tex' } }
        yield { type: 'tool_call', id: 'settings', name: 'get_project_settings', args: {} }
        yield { type: 'tool_call', id: 'create', name: 'create_file', args: { path: 'new.tex' } }
      } else yield { type: 'text', text: 'No safe fix can be proposed.' }
    })
    {
      await startRunForTest(manager, { runId: 'fix-tools', projectId: 'p1', userId: 'u1', source: 'suggest-fix', transcript: [{ role: 'user', text: 'fix' }], providerSettings: { type: 'openai', apiKey: 'k', model: 'gpt-4o' } })
      const offered = mockClient.streamChat.firstCall.args[0].tools.map(tool => tool.name)
      expect(offered).to.include.members(['read_file', 'edit_file'])
      expect(offered).not.to.include.members(['create_file', 'get_project_settings'])
      expect(mockTools.execute.calledWith('read_file')).to.be.true
      expect(mockTools.execute.calledWith('get_project_settings')).to.be.false
      expect(mockTools.execute.calledWith('create_file')).to.be.false
      expect(JSON.stringify(mockStore.appendEvent.args)).to.include('not available for suggest-fix runs')
      expect(mockClient.streamChat.callCount).to.equal(3)
    }
  })

  it('offers web tools in suggest-fix whenever the run has search settings', async function () {
    const spec = name => ({ name, description: name, parameters: { type: 'object', properties: {} } })
    const webTools = { getToolSpecs: () => [spec('web_search'), spec('web_fetch')], canSearch: () => true }
    manager.webToolsFactory = () => webTools
    mockClient.streamChat.callsFake(async function* () { yield { type: 'text', text: 'No safe fix.' } })
    {
      for (const enabled of [true, false]) {
        await startRunForTest(manager, { runId: `fix-web-${enabled}`, projectId: 'p1', userId: 'u1', source: 'suggest-fix', webSearchEnabled: enabled, webSearchSettings: { type: 'searxng', baseUrl: 'http://searxng:8080' }, transcript: [{ id: 'u0', role: 'user', text: 'fix' }], providerSettings: { type: 'openai', apiKey: 'k', model: 'gpt-4o' } })
        const names = mockClient.streamChat.getCall(mockClient.streamChat.callCount - 2).args[0].tools.map(tool => tool.name)
        // Offered whenever the run has search settings; a message that turns search off is refused at dispatch
        expect(names.includes('web_search')).to.equal(true)
        expect(names.includes('web_fetch')).to.equal(true)
      }
    }
  })

  it('retries after an unreviewable fix and suppresses its premature prose', async function () {
    mockTools.checkEdit.resolves({ status: 'noMatch', error: 'not found' })
    let step = 0
    mockClient.streamChat.callsFake(async function* () {
      if (++step === 1) yield { type: 'tool_call', id: 'edit', name: 'edit_file', args: { path: 'main.tex', oldText: 'missing', newText: 'x' } }
      else if (step === 2) yield { type: 'text', text: 'The edit was applied.' }
      else yield { type: 'text', text: 'No safe fix can be proposed.' }
    })
    {
      await startRunForTest(manager, { runId: 'fix-no-match', projectId: 'p1', userId: 'u1', source: 'suggest-fix', transcript: [{ id: 'u0', role: 'user', text: 'fix' }], providerSettings: { type: 'openai', apiKey: 'k', model: 'gpt-4o' } })
      const events = JSON.stringify(mockStore.appendEvent.args)
      expect(events).not.to.include('The edit was applied.')
      expect(events).to.include('No safe fix can be proposed.')
      expect(mockStore.setPendingApproval.called).to.be.false
      expect(mockTools.execute.calledWith('edit_file')).to.be.false
    }
  })

  it('retries an empty fix once, then ends with an error', async function () {
    const start = (runId) => startRunForTest(manager, { runId, projectId: 'p1', userId: 'u1', source: 'suggest-fix', transcript: [{ id: 'u0', role: 'user', text: 'fix' }], providerSettings: { type: 'openai', apiKey: 'k', model: 'gpt-4o' } })
    {
      let step = 0
      mockClient.streamChat.callsFake(async function* () { step++ })
      await start('fix-empty')
      expect(step).to.equal(2)
      expect(JSON.stringify(mockStore.appendEvent.args)).to.include('emptyReply')

      mockStore.appendEvent.resetHistory()
      step = 0
      mockClient.streamChat.callsFake(async function* () {
        if (++step === 2) yield { type: 'text', text: 'No safe fix can be proposed.' }
      })
      await start('fix-second-answer')
      const events = JSON.stringify(mockStore.appendEvent.args)
      expect(events).to.include('No safe fix can be proposed.')
      expect(events).not.to.include('emptyReply')
    }
  })

  it('keeps suggest-fix revisions manual despite local and control mode changes', async function () {
    let step = 0
    mockStore.setMode = sinon.stub().resolves()
    mockClient.streamChat.callsFake(async function* () {
      if (++step <= 2) yield { type: 'tool_call', id: 'edit', name: 'edit_file', args: { path: 'main.tex', oldText: 'a', newText: step === 1 ? 'b' : 'c' } }
      else yield { type: 'text', text: 'done' }
    })
    const run = startRunForTest(manager, { runId: 'fix-revision', projectId: 'p1', userId: 'u1', source: 'suggest-fix', mode: 'acceptEdits', transcript: [{ id: 'u0', role: 'user', text: 'fix' }], providerSettings: { type: 'openai', apiKey: 'k', model: 'gpt-4o' } })
    await vi.waitFor(() => expect(manager.activeRuns.get('fix-revision')?.approvalResolver.pendingId).to.equal('edit'))
    await manager.setMode('fix-revision', 'acceptEdits')
    manager.onCommand({ runId: 'fix-revision', action: 'setMode', mode: 'acceptEdits' })
    expect(manager.activeRuns.get('fix-revision').mode).to.equal('manual')
    expect(mockStore.setMode.called).to.be.false
    await manager.approveEdit('fix-revision', { id: 'edit', accepted: false, revise: true, note: 'change it' })
    await vi.waitFor(() => expect(mockStore.setPendingApproval.callCount).to.equal(2))
    const nextId = manager.activeRuns.get('fix-revision').approvalResolver.pendingId
    expect(nextId).not.to.equal('edit')
    expect(mockTools.execute.calledWith('edit_file')).to.be.false
    await manager.approveEdit('fix-revision', { id: nextId, accepted: true })
    await run
    expect(mockTools.execute.withArgs('edit_file').callCount).to.equal(1)
    expect(manager.checkpointStore.saveCheckpoint.firstCall.args.slice(0, 4)).to.deep.equal(['p1', 'u1', 'compile-log-fixes', 'fix-revision'])
    expect(JSON.stringify(mockClient.streamChat.secondCall.args[0].messages)).to.include('change it')
  })

  it('marks a background startup failure as error even if the error event cannot be written', async function () {
    sinon.stub(manager, '_startRun').rejects(new Error('startup failed'))
    mockStore.appendEvent.rejects(new Error('event storage failed'))

    await manager._runInBackground({ runId: 'run-startup-failure' })

    expect(mockStore.appendEvent.callCount).to.equal(3)
    expect(mockStore.updateStatus.calledOnceWith('run-startup-failure', 'error', {
      message: 'startup failed',
    })).to.be.true
  })

  it('releases the chat lock of a run that fails before its loop begins', async function () {
    sinon.stub(manager, '_startRun').rejects(new Error('startup failed'))
    mockStore.releaseChatRunLock = sinon.stub().resolves()
    await manager._runInBackground({
      runId: 'r1', projectId: 'p1', userId: 'u1', chatId: 'c1',
    })
    expect(
      mockStore.releaseChatRunLock.calledOnceWith('p1', 'u1', 'c1', 'r1')
    ).to.be.true
  })

  it('saves the chat before the provider is reached', async function () {
    const order = []
    const chatHistoryStore = {
      saveChat: sinon.stub().callsFake(async () => {
        order.push('saveChat')
      }),
      getChat: sinon.stub().resolves(null),
      saveChatTitle: sinon.stub().resolves(null),
    }
    mockClient.streamChat.callsFake(async function* () {
      order.push('provider')
      yield { type: 'text', text: 'hello' }
    })
    manager = new AiAssistRunManager({
      assertProjectAccess: async () => {},
      store: mockStore,
      tools: mockTools,
      clientFactory: () => mockClient,
      chatHistoryStore,
    })
    const transcript = [{ id: 'u0', role: 'user', text: 'first message' }]

    await startRunForTest(manager, {
      runId: 'run-persist',
      projectId: '0123456789abcdef01234567',
      userId: 'abcdef0123456789abcdef01',
      transcript,
      providerSettings: { type: 'openai', apiKey: 'k', model: 'm' },
      mode: 'plan',
      chatId: 'chat_first',
    })

    expect(chatHistoryStore.saveChat.calledOnce).to.be.true
    expect(chatHistoryStore.saveChat.firstCall.args).to.deep.equal([
      '0123456789abcdef01234567',
      'abcdef0123456789abcdef01',
      'chat_first',
      transcript,
      'plan',
    ])
    // The provider is called for the reply and for the chat's title
    expect(order[0]).to.equal('saveChat')
    expect(order).to.include('provider')
  })

  it('records a failed run on its chat, with no page following it', async function () {
    const chatHistoryStore = {
      saveChat: sinon.stub().resolves({}),
      getChat: sinon.stub().resolves(null),
      saveChatTitle: sinon.stub().resolves(null),
      markChatFailed: sinon.stub().resolves(),
    }
    mockClient.streamChat.callsFake(async function* () {
      throw Object.assign(new Error('refused'), { status: 401 })
    })
    manager = new AiAssistRunManager({
      assertProjectAccess: async () => {},
      store: mockStore,
      tools: mockTools,
      clientFactory: () => mockClient,
      chatHistoryStore,
    })

    await startRunForTest(manager, {
      runId: 'run-failed',
      projectId: '0123456789abcdef01234567',
      userId: 'abcdef0123456789abcdef01',
      transcript: [{ id: 'u0', role: 'user', text: 'first message' }],
      providerSettings: { type: 'openai', apiKey: 'k', model: 'm' },
      chatId: 'chat_failed',
    })

    expect(chatHistoryStore.markChatFailed.calledOnce).to.be.true
    expect(chatHistoryStore.markChatFailed.firstCall.args[2]).to.equal('chat_failed')
    expect(chatHistoryStore.markChatFailed.firstCall.args[3]).to.include({
      code: 'providerAuth',
      status: 401,
    })
  })

  it('does not announce a title for a chat that was not saved', async function () {
    const chatHistoryStore = {
      saveChat: sinon.stub().resolves({}),
      getChat: sinon.stub().resolves(null),
      saveChatTitle: sinon.stub().resolves(null),
    }
    mockClient.streamChat.callsFake(async function* () {
      yield { type: 'text', text: 'hello' }
    })
    manager = new AiAssistRunManager({
      assertProjectAccess: async () => {},
      store: mockStore,
      tools: mockTools,
      clientFactory: () => mockClient,
      chatHistoryStore,
    })

    await startRunForTest(manager, {
      runId: 'run-title-gone',
      projectId: '0123456789abcdef01234567',
      userId: 'abcdef0123456789abcdef01',
      transcript: [{ id: 'u0', role: 'user', text: 'first message' }],
      providerSettings: { type: 'openai', apiKey: 'k', model: 'm' },
      chatId: 'chat_gone',
    })
    const deadline = Date.now() + 1000
    while (!chatHistoryStore.saveChatTitle.called && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 10))
    }

    expect(chatHistoryStore.saveChatTitle.called).to.be.true
    const titleEvents = mockStore.appendEvent
      .getCalls()
      .filter(c => c.args[1]?.type === 'chatTitle')
    expect(titleEvents).to.have.lengthOf(0)
  })

  it('still runs when the chat cannot be saved', async function () {
    const chatHistoryStore = {
      saveChat: sinon.stub().rejects(new Error('disk full')),
      getChat: sinon.stub().resolves(null),
      saveChatTitle: sinon.stub().resolves(null),
    }
    mockClient.streamChat.callsFake(async function* () {
      yield { type: 'text', text: 'hello' }
    })
    manager = new AiAssistRunManager({
      assertProjectAccess: async () => {},
      store: mockStore,
      tools: mockTools,
      clientFactory: () => mockClient,
      chatHistoryStore,
    })

    await startRunForTest(manager, {
      runId: 'run-persist-fail',
      projectId: '0123456789abcdef01234567',
      userId: 'abcdef0123456789abcdef01',
      transcript: [{ id: 'u0', role: 'user', text: 'hi' }],
      providerSettings: { type: 'openai', apiKey: 'k', model: 'm' },
      chatId: 'chat_x',
    })

    expect(mockClient.streamChat.called).to.be.true
  })

  it('sends tool results back to the provider with the tool name and error flag', async function () {
    let secondRequest = null
    let callCount = 0
    mockClient.streamChat.callsFake(async function* (opts) {
      callCount++
      if (callCount === 1) {
        yield {
          type: 'tool_call',
          id: 'r1',
          name: 'read_file',
          args: { path: 'missing.tex' },
        }
      } else {
        secondRequest = opts
        yield { type: 'text', text: 'done' }
      }
    })
    mockTools.execute.resolves({ error: 'File not found: missing.tex' })

    await startRunForTest(manager, {
      runId: 'run-tool-msg',
      projectId: 'p1',
      userId: 'u1',
      transcript: [{ role: 'user', content: 'read it' }],
      providerSettings: {
        type: 'google',
        apiKey: 'k',
        model: 'gemini-2.5-pro',
      },
    })

    const toolMessage = secondRequest.messages.find(m => m.role === 'tool')
    expect(toolMessage).to.include({
      toolCallId: 'r1',
      name: 'read_file',
      isError: true,
    })
  })

  it('does not stop an edit-compile style loop whose calls change between rounds', async function () {
    const script = [
      { name: 'read_file', args: { path: 'main.tex', from: 1, to: 40 } },
      { name: 'compile_project', args: {} },
      { name: 'read_file', args: { path: 'main.tex', from: 41, to: 80 } },
      { name: 'compile_project', args: {} },
    ]
    let callCount = 0
    mockClient.streamChat.callsFake(async function* () {
      const step = script[callCount]
      callCount++
      if (step) {
        yield { type: 'tool_call', id: `c${callCount}`, ...step }
      } else {
        yield { type: 'text', text: 'All fixed.' }
      }
    })

    await startRunForTest(manager, {
      runId: 'run-progress',
      projectId: 'p1',
      userId: 'u1',
      transcript: [{ role: 'user', content: 'fix the build' }],
      providerSettings: { type: 'openai', apiKey: 'k', model: 'gpt-4o' },
    })

    const loopErrors = mockStore.appendEvent
      .getCalls()
      .filter(c => c.args[1]?.code === 'runawayToolLoop')
    expect(loopErrors).to.have.lengthOf(0)
    expect(
      mockStore.appendEvent.calledWith(
        'run-progress',
        sinon.match({ type: 'text', text: 'All fixed.' })
      )
    ).to.be.true
  })

  it('stops an alternating loop whose calls repeat exactly', async function () {
    let callCount = 0
    mockClient.streamChat.callsFake(async function* () {
      callCount++
      const name =
        callCount % 2 === 1 ? 'compile_project' : 'get_compile_result'
      yield { type: 'tool_call', id: `c${callCount}`, name, args: {} }
    })

    await startRunForTest(manager, {
      runId: 'run-spin',
      projectId: 'p1',
      userId: 'u1',
      transcript: [{ role: 'user', content: 'check the build' }],
      providerSettings: { type: 'openai', apiKey: 'k', model: 'gpt-4o' },
    })

    expect(
      mockStore.appendEvent.calledWith(
        'run-spin',
        sinon.match({ type: 'error', code: 'runawayToolLoop' })
      )
    ).to.be.true
    expect(callCount).to.equal(4)
  })

  it('runs an agent turn yielding text and finishing cleanly', async function () {
    mockClient.streamChat.callsFake(async function* () {
      yield { type: 'thinking', text: 'pondering' }
      yield { type: 'text', text: 'Hello from server' }
    })

    const runPromise = startRunForTest(manager, {
      runId: 'run-1',
      projectId: 'p1',
      userId: 'u1',
      transcript: [{ role: 'user', content: 'hi' }],
      providerSettings: { type: 'openai', apiKey: 'k', model: 'gpt-4o' },
    })

    await runPromise

    expect(
      mockStore.appendEvent.calledWith(
        'run-1',
        sinon.match({ type: 'thinking', text: 'pondering' })
      )
    ).to.be.true
    expect(
      mockStore.appendEvent.calledWith(
        'run-1',
        sinon.match({ type: 'text', text: 'Hello from server' })
      )
    ).to.be.true
    expect(
      mockStore.appendEvent.calledWith(
        'run-1',
        sinon.match({ type: 'turnFinished', reason: 'stop' })
      )
    ).to.be.true
    expect(mockStore.updateStatus.calledWith('run-1', 'done')).to.be.true
  })

  it('emits the provider usage and a context breakdown for each step', async function () {
    mockClient.streamChat.callsFake(async function* () {
      yield { type: 'text', text: 'hello' }
      yield {
        type: 'usage',
        usage: {
          inputTokens: 5,
          outputTokens: 2,
          cacheReadTokens: 0,
          cacheCreationTokens: 0,
        },
      }
    })

    await startRunForTest(manager, {
      runId: 'run-usage',
      projectId: '0123456789abcdef01234567',
      userId: 'abcdef0123456789abcdef01',
      transcript: [{ id: 'u0', role: 'user', text: 'hi there' }],
      providerSettings: {
        type: 'openai',
        apiKey: 'k',
        model: 'gpt-x',
        contextWindow: 100000,
        maxOutputTokens: 4000,
      },
    })

    const events = mockStore.appendEvent.args.map(args => args[1])
    const usage = events.find(event => event.type === 'usage')
    expect(usage.step).to.equal(1)
    expect(usage.usage).to.deep.include({
      inputTokens: 5, outputTokens: 2, cacheReadTokens: 0, cacheCreationTokens: 0, step: 1,
    })
    const breakdown = events.find(event => event.type === 'contextBreakdown')
    expect(breakdown.step).to.equal(1)
    expect(breakdown.breakdown.contextWindow).to.equal(100000)
    expect(breakdown.breakdown.maxOutputTokens).to.equal(4000)
    expect(breakdown.breakdown.budget).to.equal(
      contextThresholds({ contextWindow: 100000, maxOutputTokens: 4000 }).blockAt
    )
    expect(breakdown.breakdown.model).to.equal('gpt-x')
    expect(breakdown.breakdown.userMessages).to.be.above(0)
  })

  describe('provider 5xx errors', function () {
    let clock

    beforeEach(function () {
      clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    })

    afterEach(function () {
      clock.restore()
    })

    // Moves the fake clock forward a second at a time, letting the run's
    // promises settle in between
    async function advance(ms) {
      for (let t = 0; t < ms; t += 1000) {
        clock.tick(1000)
        await new Promise(resolve => setImmediate(resolve))
      }
    }

    const serverError = () =>
      Object.assign(new Error('Internal Server Error (ref: abc)'), {
        status: 500,
      })

    const retryingEvents = () =>
      mockStore.appendEvent.args
        .map(args => args[1])
        .filter(event => event.type === 'retrying')

    it('keeps retrying a step through five failures in a row', async function () {
      let calls = 0
      mockClient.streamChat.callsFake(async function* () {
        calls++
        if (calls <= 5) throw serverError()
        yield { type: 'text', text: 'Recovered' }
      })

      const runPromise = startRunForTest(manager, {
        runId: 'run-retry',
        projectId: 'p1',
        userId: 'u1',
        transcript: [{ role: 'user', content: 'hi' }],
        providerSettings: { type: 'ollama', model: 'm' },
      })
      await advance(300000)
      await runPromise

      expect(mockClient.streamChat.callCount).to.equal(6)
      expect(mockStore.updateStatus.calledWith('run-retry', 'done')).to.be.true
      const retries = retryingEvents()
      expect(retries.map(event => event.attempt)).to.deep.equal([1, 2, 3, 4, 5])
      expect(retries[0]).to.include({
        type: 'retrying',
        maxRetries: 10,
        message: 'Server error (500)',
        status: 500,
      })
      expect(retries[0].retryInMs).to.be.above(0)
      expect(retries[0].retryAt).to.be.a('number')
    })

    it('gives up after the tenth retry, with the error', async function () {
      mockClient.streamChat.callsFake(async function* () {
        throw serverError()
      })

      const runPromise = startRunForTest(manager, {
        runId: 'run-give-up',
        projectId: 'p1',
        userId: 'u1',
        transcript: [{ role: 'user', content: 'hi' }],
        providerSettings: { type: 'ollama', model: 'm' },
      })
      await advance(300000)
      await runPromise

      // The first try and ten retries
      expect(mockClient.streamChat.callCount).to.equal(11)
      expect(retryingEvents()).to.have.lengthOf(10)
      expect(mockStore.updateStatus.calledWith('run-give-up', 'error')).to.be
        .true
      const errorEvent = mockStore.appendEvent.args
        .map(args => args[1])
        .find(event => event.type === 'error')
      expect(errorEvent).to.include({ status: 500, message: 'Internal Server Error (ref: abc)' })
    })

    it('keeps the longest partial reply of a request that keeps being cut off', async function () {
      let calls = 0
      mockClient.streamChat.callsFake(async function* () {
        yield { type: 'text', text: calls++ === 0 ? 'The first half of' : 'The' }
        // How Node reports a provider that closes the socket mid-reply
        throw Object.assign(new Error('aborted'), { code: 'ECONNRESET' })
      })

      const runPromise = startRunForTest(manager, {
        runId: 'run-cut-off',
        projectId: 'p1',
        userId: 'u1',
        transcript: [{ role: 'user', content: 'hi' }],
        providerSettings: { type: 'ollama', model: 'm' },
      })
      await advance(300000)
      await runPromise

      const events = mockStore.appendEvent.args.map(args => args[1])
      expect(mockClient.streamChat.callCount).to.equal(3)
      const shown = events.filter(event => event.type === 'stepText')
      expect(shown.at(-1).text).to.equal('The first half of')
      expect(events.find(event => event.type === 'error')).to.include({
        code: 'providerStream',
      })
      // Nobody stopped this run
      expect(events.some(event => event.reason === 'aborted')).to.equal(false)
      expect(mockStore.updateStatus.calledWith('run-cut-off', 'error')).to.be.true
    })

    it('reports a connect timeout as an error, not as a stop', async function () {
      mockClient.streamChat.callsFake(async function* () {
        throw Object.assign(new Error('Connection timed out'), {
          code: 'providerTimeout',
        })
      })

      const runPromise = startRunForTest(manager, {
        runId: 'run-timeout',
        projectId: 'p1',
        userId: 'u1',
        transcript: [{ role: 'user', content: 'hi' }],
        providerSettings: { type: 'ollama', model: 'm' },
      })
      await advance(300000)
      await runPromise

      const events = mockStore.appendEvent.args.map(args => args[1])
      expect(events.find(event => event.type === 'turnFinished')).to.be.undefined
      expect(events.find(event => event.type === 'error')).to.include({
        code: 'providerTimeout',
      })
      expect(mockStore.updateStatus.calledWith('run-timeout', 'error')).to.be
        .true
    })

    it('does not retry a request the provider refuses', async function () {
      mockClient.streamChat.callsFake(async function* () {
        throw Object.assign(new Error('Invalid API key'), {
          status: 401,
          code: 'providerAuth',
        })
      })

      const runPromise = startRunForTest(manager, {
        runId: 'run-auth',
        projectId: 'p1',
        userId: 'u1',
        transcript: [{ role: 'user', content: 'hi' }],
        providerSettings: { type: 'ollama', model: 'm' },
      })
      await advance(10000)
      await runPromise

      expect(mockClient.streamChat.callCount).to.equal(1)
      expect(retryingEvents()).to.have.lengthOf(0)
    })
  })

  describe('comments and tracked changes', function () {
    const COMMENT = { threadId: 't1', comment: 'Done' }
    const originalCollaboration = Settings.enableCollaboration

    /** Runs one model turn that makes `calls`, then one that only answers. */
    function run(calls, extra = {}) {
      let step = 0
      mockClient.streamChat.callsFake(async function* () {
        if (step++ === 0) {
          for (const [name, args] of calls) yield { type: 'tool_call', id: `${name}-1`, name, args }
        } else {
          yield { type: 'text', text: 'Done.' }
        }
      })
      return startRunForTest(manager, {
        runId: 'run-collab',
        chatId: 'chat_test',
        projectId: 'p1',
        userId: 'u1',
        transcript: [{ role: 'user', content: 'go' }],
        providerSettings: { type: 'openai', apiKey: 'k', model: 'gpt-4o' },
        ...extra,
      })
    }

    const resultOf = id =>
      mockStore.appendEvent.args
        .map(([, event]) => event)
        .find(event => event.type === 'toolCallFinished' && event.id === id)?.result

    beforeEach(function () {
      Settings.enableCollaboration = true
      mockTools.execute.resolves({ status: 'replied' })
      mockTools.checkComment = sinon.stub().resolves({
        status: 'ok', threadId: 't1', path: 'main.tex', startLine: 3, endLine: 3, text: 'fox',
      })
      mockTools.checkReview = sinon.stub().resolves({
        status: 'ok', path: 'main.tex', oldText: 'a', newText: 'b', reviewAnchor: { path: 'main.tex' },
      })
    })

    afterEach(function () {
      Settings.enableCollaboration = originalCollaboration
    })

    it('asks before a comment in manual mode, showing what it is on', async function () {
      const running = run([['reply_comment', COMMENT]])
      await vi.waitFor(() => expect(mockStore.setPendingApproval.calledOnce).to.be.true)
      const asked = mockStore.appendEvent.args
        .map(([, event]) => event)
        .find(event => event.type === 'awaitingApproval')
      expect(asked.kind).to.equal('comment')
      expect(asked.comment).to.deep.equal({
        toolName: 'reply_comment',
        threadId: 't1',
        path: 'main.tex',
        startLine: 3,
        endLine: 3,
        text: 'fox',
        comment: 'Done',
      })
      expect(mockTools.execute.called).to.be.false
      await approveFor(manager, 'run-collab', { accepted: true })
      await running
      expect(mockTools.execute.calledOnceWith('reply_comment', COMMENT)).to.be.true
    })

    it('posts nothing when the user declines', async function () {
      const running = run([['reply_comment', COMMENT]])
      await vi.waitFor(() => expect(mockStore.setPendingApproval.calledOnce).to.be.true)
      await approveFor(manager, 'run-collab', { accepted: false })
      await running
      expect(mockTools.execute.called).to.be.false
      expect(resultOf('reply_comment-1').status).to.equal('rejected')
    })

    it('does not ask about a comment that cannot be made', async function () {
      mockTools.checkComment.resolves({ status: 'error', error: 'No such thread.' })
      await run([['reply_comment', COMMENT]])
      expect(mockStore.setPendingApproval.called).to.be.false
      expect(resultOf('reply_comment-1').error).to.equal('No such thread.')
    })

    it('posts at once in accept-edits mode, and refuses in plan mode', async function () {
      await run([['reply_comment', COMMENT]], { mode: 'acceptEdits' })
      expect(mockStore.setPendingApproval.called).to.be.false
      expect(mockTools.execute.calledOnce).to.be.true
      await run([['reply_comment', COMMENT], ['add_review', {}]], { mode: 'plan' })
      expect(mockTools.execute.calledOnce).to.be.true
    })

    it('saves a tracked change without asking, after a checkpoint', async function () {
      mockTools.execute.resolves({ status: 'suggested', path: 'main.tex' })
      const checkpoint = sinon.stub().resolves()
      manager._recordCheckpointBeforeFileChange = checkpoint
      await run([['add_review', { path: 'main.tex', oldText: 'a', newText: 'b' }]])
      expect(mockStore.setPendingApproval.called).to.be.false
      expect(checkpoint.calledOnce).to.be.true
      expect(checkpoint.calledBefore(mockTools.execute)).to.be.true
      expect(mockTools.execute.firstCall.args[0]).to.equal('add_review')
      expect(mockTools.execute.firstCall.args[2].reviewAnchor).to.deep.equal({ path: 'main.tex' })
    })

    it('saves no tracked change after the user declined an edit in the turn', async function () {
      const args = { path: 'main.tex', oldText: 'a', newText: 'b' }
      const running = run([['edit_file', args], ['add_review', args]])
      await vi.waitFor(() => expect(mockStore.setPendingApproval.calledOnce).to.be.true)
      await approveFor(manager, 'run-collab', { accepted: false })
      await running
      expect(mockTools.execute.called).to.be.false
      expect(resultOf('add_review-1').status).to.equal('rejected')
    })

    it('refuses the group to an account an admin switched it off for', async function () {
      adminSwitches.value = { collaboratorTools: false }
      await run([['list_history', {}], ['add_review', {}]])
      expect(mockTools.execute.called).to.be.false
      expect(resultOf('list_history-1').error).to.include('site admin turned this tool off')
    })

    it('refuses every group an admin switched off, and nothing else', async function () {
      adminSwitches.value = { compileTools: false, settingsTools: false }
      await run([
        ['compile_project', {}],
        ['get_compile_log', {}],
        ['get_project_settings', {}],
        ['read_file', { path: 'main.tex' }],
      ])
      expect(mockTools.execute.args.map(args => args[0])).to.deep.equal(['read_file'])
    })

    it('stops a group turned off while the run is going', async function () {
      mockTools.execute.callsFake(async () => {
        adminSwitches.value = { collaboratorTools: false }
        return { entries: [] }
      })
      let step = 0
      mockClient.streamChat.callsFake(async function* () {
        step++
        if (step <= 2) yield { type: 'tool_call', id: `h${step}`, name: 'list_history', args: {} }
        else yield { type: 'text', text: 'Done.' }
      })
      await startRunForTest(manager, {
        runId: 'run-collab', projectId: 'proj-1', userId: 'user-1',
        transcript: [{ role: 'user', text: 'History' }],
        providerSettings: { type: 'openai', model: 'gpt-4o' },
      })
      expect(mockTools.execute.calledOnce).to.be.true
    })
  })

  it('suspends on edit_file and resumes when approveEdit is called', async function () {
    let callCount = 0
    mockClient.streamChat.callsFake(async function* () {
      callCount++
      if (callCount === 1) {
        yield {
          type: 'tool_call',
          id: 'edit-1',
          name: 'edit_file',
          args: { path: 'main.tex', oldText: 'a', newText: 'b' },
        }
      } else {
        yield { type: 'text', text: 'Edit completed.' }
      }
    })

    const runPromise = startRunForTest(manager, {
      runId: 'run-2',
        chatId: 'chat_test',
      projectId: 'p1',
      userId: 'u1',
      transcript: [{ role: 'user', content: 'edit' }],
      providerSettings: { type: 'openai', apiKey: 'k', model: 'gpt-4o' },
    })

    // Allow loop to reach awaitingApproval
    await new Promise(r => setTimeout(r, 10))
    expect(mockStore.setPendingApproval.calledOnce).to.be.true

    // Resume approval
    await approveFor(manager, 'run-2', { accepted: true })
    await runPromise

    expect(mockTools.execute.calledWith('edit_file')).to.be.true
    expect(
      mockStore.appendEvent.calledWith(
        'run-2',
        sinon.match({
          type: 'toolCallFinished',
          id: 'edit-1',
          name: 'edit_file',
        })
      )
    ).to.be.true
  })

  for (const mode of ['manual', 'acceptEdits']) {
    it(`does not write after stopping a slow checkpoint in ${mode} mode`, async function () {
      let releaseCheckpoint
      let checkpointStarted
      const started = new Promise(resolve => { checkpointStarted = resolve })
      sinon.stub(manager, '_recordCheckpointBeforeFileChange').callsFake(() => {
        checkpointStarted()
        return new Promise(resolve => { releaseCheckpoint = resolve })
      })
      mockClient.streamChat.callsFake(async function* () {
        yield { type: 'tool_call', id: 'slow-edit', name: 'edit_file', args: { path: 'main.tex', oldText: 'a', newText: 'b' } }
      })
      const run = startRunForTest(manager, {
        runId: 'run-slow-checkpoint', chatId: 'chat_test', projectId: 'p1', userId: 'u1', mode,
        transcript: [{ role: 'user', content: 'edit' }],
        providerSettings: { type: 'openai', apiKey: 'k', model: 'gpt-4o' },
      })
      if (mode === 'manual') {
        await vi.waitFor(() => expect(manager.activeRuns.get('run-slow-checkpoint')?.approvalResolver.pendingId).to.equal('slow-edit'))
        await manager.approveEdit('run-slow-checkpoint', { id: 'slow-edit', accepted: true })
      }
      await started
      await manager.stopRun('run-slow-checkpoint')
      await run
      releaseCheckpoint()
      await new Promise(resolve => setImmediate(resolve))
      expect(mockTools.execute.calledWith('edit_file')).to.be.false
      expect(mockStore.updateStatus.calledWith('run-slow-checkpoint', 'stopped')).to.be.true
    })
  }

  it('does not approve or execute an edit when preflight throws', async function () {
    let calls = 0
    mockClient.streamChat.callsFake(async function* () {
      if (++calls === 1) {
        yield { type: 'tool_call', id: 'edit-bad-plan', name: 'edit_file', args: { path: 'main.tex', oldText: 'a', newText: 'b' } }
      } else {
        yield { type: 'text', text: 'Could not edit.' }
      }
    })
    mockTools.checkEdit.rejects(new Error('document unavailable'))

    await startRunForTest(manager, {
      runId: 'run-bad-plan', projectId: 'p1', userId: 'u1',
      transcript: [{ role: 'user', content: 'edit' }],
      providerSettings: { type: 'openai', apiKey: 'k', model: 'gpt-4o' },
    })

    expect(mockStore.setPendingApproval.called).to.be.false
    expect(mockTools.execute.calledWith('edit_file')).to.be.false
    expect(mockStore.appendEvent.calledWith('run-bad-plan', sinon.match({
      type: 'toolCallFinished', id: 'edit-bad-plan', isError: true,
      result: sinon.match({ status: 'error', error: 'Edit preflight failed: document unavailable' }),
    }))).to.be.true
  })

  it('does not approve or execute an edit when preflight times out', async function () {
    const clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      let reachedPreflight
      const reached = new Promise(resolve => { reachedPreflight = resolve })
      let calls = 0
      mockClient.streamChat.callsFake(async function* () {
        if (++calls === 1) {
          yield { type: 'tool_call', id: 'edit-timeout', name: 'edit_file', args: { path: 'main.tex', oldText: 'a', newText: 'b' } }
        } else {
          yield { type: 'text', text: 'Could not edit.' }
        }
      })
      mockTools.checkEdit.callsFake(() => {
        reachedPreflight()
        return new Promise(() => {})
      })
      const run = startRunForTest(manager, {
        runId: 'run-plan-timeout', projectId: 'p1', userId: 'u1',
        transcript: [{ role: 'user', content: 'edit' }],
        providerSettings: { type: 'openai', apiKey: 'k', model: 'gpt-4o' },
      })
      await reached
      clock.tick(120_000)
      await run
      expect(mockStore.setPendingApproval.called).to.be.false
      expect(mockTools.execute.calledWith('edit_file')).to.be.false
      expect(mockStore.appendEvent.calledWith('run-plan-timeout', sinon.match({
        type: 'toolCallFinished', id: 'edit-timeout', isError: true,
        result: sinon.match({ status: 'error', error: sinon.match('Edit preflight failed:') }),
      }))).to.be.true
    } finally {
      clock.restore()
    }
  })

  it('rejects revision decisions for non-edit approvals locally and from broadcasts', async function () {
    const resolve = sinon.spy()
    manager.activeRuns.set('other-approval', { approvalResolver: { pendingId: 'id', pendingKind: 'plan', resolve } })
    const decision = { id: 'id', accepted: false, revise: true, note: 'change' }
    expect(await manager.approveEdit('other-approval', decision)).to.be.false
    manager.onCommand({ runId: 'other-approval', action: 'approve', decision })
    expect(resolve.called).to.be.false
    manager.activeRuns.delete('other-approval')
  })

  it('sends feedback to the process that owns the run for the same kinds as it takes locally', async function () {
    const decision = { id: 'id', accepted: false, revise: true, note: 'change' }
    manager.control = { publish: sinon.stub().resolves() }
    for (const [kind, sent] of [['edit', true], ['comment', true], ['settings', true], ['connector', true], ['plan', false]]) {
      mockStore.getRun.resolves({ status: 'awaitingApproval', pendingApproval: JSON.stringify({ id: 'id', kind }) })
      expect(await manager.approveEdit('elsewhere', decision), kind).to.equal(sent)
    }
    expect(manager.control.publish.callCount).to.equal(4)
  })

  it('keeps plan feedback in plan mode and skips another plan generated before the feedback', async function () {
    let step = 0
    let providerFeedback
    const note = 'Chỉ sửa phần mở đầu.'
    mockClient.streamChat.callsFake(async function* (request) {
      if (++step === 1) {
        yield { type: 'tool_call', id: 'plan1', name: 'present_plan', args: { plan: 'Edit the title' } }
        yield { type: 'tool_call', id: 'stale', name: 'present_plan', args: { plan: 'Edit the conclusion' } }
      } else {
        providerFeedback = request.messages.find(m => m.toolCallId === 'plan1')?.content
        yield { type: 'text', text: 'I will revise the introduction only.' }
      }
    })
    const run = startRunForTest(manager, { runId: 'plan-feedback', chatId: 'chat_test', projectId: 'p1', userId: 'u1',
      transcript: [{ role: 'user', text: 'Plan the edit' }], mode: 'plan', providerSettings: { type: 'openai', model: 'gpt-4o' } })
    await vi.waitFor(() => expect(manager.activeRuns.get('plan-feedback')?.approvalResolver.pendingId).to.equal('plan1'))
    expect(await manager.approveEdit('plan-feedback', { id: 'plan1', accepted: false, note })).to.be.true
    await run
    expect(step).to.equal(2)
    expect(mockStore.setPendingApproval.callCount).to.equal(1)
    expect(providerFeedback).to.contain(note)
    expect(mockStore.appendEvent.calledWith('plan-feedback', sinon.match({ type: 'modeChanged' }))).to.be.false
    expect(mockTools.execute.called).to.be.false
  })

  it('uses settings revision feedback without executing the stale batch', async function () {
    let step = 0
    const requests = []
    mockClient.streamChat.callsFake(async function* (request) {
      requests.push(structuredClone(request.messages))
      if (++step === 1) {
        yield { type: 'tool_call', id: 'settings', name: 'configure_compiler_settings', args: { compiler: 'xelatex' } }
        yield { type: 'tool_call', id: 'extra', name: 'create_file', args: { path: 'extra.tex', content: 'extra' } }
      } else if (step === 2) {
        yield { type: 'tool_call', id: 'settings', name: 'configure_compiler_settings', args: { compiler: 'lualatex' } }
      } else yield { type: 'text', text: 'done' }
    })
    const run = startRunForTest(manager, {
      runId: 'settings-revision', chatId: 'chat_test', projectId: 'p1', userId: 'u1',
      transcript: [{ role: 'user', content: 'change settings' }],
      providerSettings: { type: 'openai', apiKey: 'k', model: 'gpt-4o' },
    })
    await vi.waitFor(() => expect(manager.activeRuns.get('settings-revision')?.approvalResolver.pendingId).to.equal('settings'))
    manager.activeRuns.get('settings-revision').mode = 'acceptEdits'
    expect(await manager.approveEdit('settings-revision', { id: 'settings', accepted: false, revise: true, note: ' use lualatex ' })).to.be.true
    await vi.waitFor(() => expect(mockStore.setPendingApproval.callCount).to.equal(2))
    expect(mockTools.execute.called).to.be.false
    expect(mockStore.appendEvent.calledWith('settings-revision', sinon.match({ type: 'toolCallFinished', result: sinon.match({ revise: true, note: 'use lualatex' }) }))).to.be.true
    const id = manager.activeRuns.get('settings-revision').approvalResolver.pendingId
    expect(id).not.to.equal('settings')
    expect(await manager.approveEdit('settings-revision', { id, accepted: true })).to.be.true
    await run
    expect(mockTools.execute.calledWith('configure_compiler_settings')).to.be.true
    expect(requests[1].at(-1).role).to.equal('tool')
    const toolResults = requests[1].filter(m => m.role === 'tool')
    expect(toolResults).to.have.length(2)
    expect(toolResults[0].content).to.contain('use lualatex')
  })

  it('revises an edit without running the remaining step and requires fresh approval', async function () {
    let step = 0
    const requests = []
    mockClient.streamChat.callsFake(async function* (request) {
      requests.push(structuredClone(request.messages))
      step++
      if (step === 1) {
        yield { type: 'tool_call', id: 'edit', name: 'edit_file', args: { path: 'main.tex', oldText: 'a', newText: 'b' } }
        yield { type: 'tool_call', id: 'extra', name: 'create_file', args: { path: 'extra.tex', content: 'extra' } }
      } else if (step === 2) {
        yield { type: 'tool_call', id: 'edit', name: 'edit_file', args: { path: 'main.tex', oldText: 'a', newText: 'c' } }
      } else {
        yield { type: 'text', text: 'done' }
      }
    })
    const run = startRunForTest(manager, {
      runId: 'revision', chatId: 'chat_test', projectId: 'p1', userId: 'u1',
      transcript: [{ role: 'user', content: 'edit' }],
      providerSettings: { type: 'openai', apiKey: 'k', model: 'gpt-4o' },
    })
    await vi.waitFor(() => expect(manager.activeRuns.get('revision')?.approvalResolver.pendingId).to.equal('edit'))
    manager.activeRuns.get('revision').mode = 'acceptEdits'
    expect(await manager.approveEdit('revision', { id: 'edit', accepted: false, revise: true, note: '  change it  ' })).to.be.true
    await vi.waitFor(() => expect(mockStore.setPendingApproval.callCount).to.equal(2))
    const nextId = manager.activeRuns.get('revision').approvalResolver.pendingId
    expect(nextId).not.to.equal('edit')
    expect(mockTools.execute.calledWith('create_file')).to.be.false
    expect(mockTools.execute.calledWith('edit_file')).to.be.false
    expect(mockStore.appendEvent.calledWith('revision', sinon.match({ type: 'toolCallFinished', id: 'edit', result: sinon.match({ status: 'rejected', revise: true, note: 'change it' }) }))).to.be.true
    expect(await manager.approveEdit('revision', { id: nextId, accepted: true })).to.be.true
    await run
    expect(mockTools.execute.calledWith('edit_file')).to.be.true
    // The note reaches the model as the tool result, with no turn the user did not write
    expect(requests[1].at(-1).role).to.equal('tool')
    const toolResults = requests[1].filter(m => m.role === 'tool')
    expect(toolResults).to.have.length(2)
    expect(toolResults[0].content).to.contain('change it')
    expect(toolResults[0].content).to.contain('nothing was changed')
    expect(JSON.stringify(requests[1])).not.to.contain('propose the revised change')
  })

  it('lets the model answer feedback without demanding a new proposal', async function () {
    let step = 0
    mockClient.streamChat.callsFake(async function* () {
      if (++step === 1) {
        yield { type: 'tool_call', id: 'edit', name: 'edit_file', args: { path: 'main.tex', oldText: 'a', newText: 'b' } }
      } else {
        yield { type: 'text', text: 'Understood, I will leave the text as it is.' }
      }
    })
    const run = startRunForTest(manager, {
      runId: 'revision-failure', chatId: 'chat_test', projectId: 'p1', userId: 'u1',
      transcript: [{ role: 'user', content: 'edit' }],
      providerSettings: { type: 'openai', apiKey: 'k', model: 'gpt-4o' },
    })
    await vi.waitFor(() => expect(manager.activeRuns.get('revision-failure')?.approvalResolver.pendingId).to.equal('edit'))
    await manager.approveEdit('revision-failure', { id: 'edit', accepted: false, revise: true, note: 'no more suggestions' })
    await run
    expect(step).to.equal(2)
    expect(mockStore.appendEvent.calledWith('revision-failure', sinon.match({ type: 'error' }))).to.be.false
    expect(JSON.stringify(mockStore.appendEvent.args)).to.contain('Understood, I will leave the text as it is.')
    expect(mockTools.execute.calledWith('edit_file')).to.be.false
  })

  it('does not reuse an approval ID when the provider repeats a tool call ID', async function () {
    let calls = 0
    const requests = []
    mockClient.streamChat.callsFake(async function* (options) {
      requests.push(structuredClone(options.messages))
      calls++
      if (calls <= 2) {
        yield { type: 'tool_call', id: 'repeated-id', name: 'edit_file', args: { path: 'main.tex', oldText: calls === 1 ? 'a' : 'b', newText: calls === 1 ? 'b' : 'c' } }
      } else {
        yield { type: 'text', text: 'done' }
      }
    })
    const run = startRunForTest(manager, {
      runId: 'run-repeated-id', chatId: 'chat_test', projectId: 'p1', userId: 'u1',
      transcript: [{ role: 'user', content: 'edit' }],
      providerSettings: { type: 'openai', apiKey: 'k', model: 'gpt-4o' },
    })
    await vi.waitFor(() => expect(manager.activeRuns.get('run-repeated-id')?.approvalResolver.pendingId).to.equal('repeated-id'))
    expect(await manager.approveEdit('run-repeated-id', { id: 'repeated-id', accepted: true })).to.be.true
    await vi.waitFor(() => expect(mockStore.setPendingApproval.callCount).to.equal(2))
    const secondId = manager.activeRuns.get('run-repeated-id').approvalResolver.pendingId
    expect(secondId).to.be.a('string').and.not.equal('repeated-id')
    expect(await manager.approveEdit('run-repeated-id', { id: 'repeated-id', accepted: true })).to.be.false
    manager.onCommand({ runId: 'run-repeated-id', action: 'approve', decision: { id: 'repeated-id', accepted: true } })
    expect(await manager.approveEdit('run-repeated-id', { id: secondId, accepted: 'false' })).to.be.false
    expect(await manager.approveEdit('run-repeated-id', { id: secondId, accepted: true, always: 'false' })).to.be.false
    manager.onCommand({ runId: 'run-repeated-id', action: 'approve', decision: { id: secondId, accepted: 'false' } })
    manager.onCommand({ runId: 'run-repeated-id', action: 'approve', decision: { id: secondId, accepted: true, always: 'false' } })
    expect(manager.activeRuns.get('run-repeated-id').approvalResolver.pendingId).to.equal(secondId)
    expect(await manager.approveEdit('run-repeated-id', { id: secondId, accepted: true })).to.be.true
    await run

    const messages = requests[2]
    const assistantCalls = messages.filter(m => m.role === 'assistant' && m.toolCalls?.length).flatMap(m => m.toolCalls)
    const results = messages.filter(m => m.role === 'tool')
    expect(assistantCalls.map(c => c.id)).to.deep.equal(['repeated-id', secondId])
    expect(results.map(m => m.toolCallId)).to.deep.equal(['repeated-id', secondId])
  })

  it('clears a pending approval when its heartbeat write fails', async function () {
    let calls = 0
    mockClient.streamChat.callsFake(async function* () {
      if (++calls === 1) {
        yield {
          type: 'tool_call', id: 'edit-heartbeat', name: 'edit_file',
          args: { path: 'main.tex', oldText: 'a', newText: 'b' },
        }
      } else {
        yield { type: 'text', text: 'done' }
      }
    })
    mockStore.touchHeartbeat.onFirstCall().rejects(new Error('heartbeat failed'))

    await startRunForTest(manager, {
      runId: 'run-approval-heartbeat', projectId: 'p1', userId: 'u1',
      transcript: [{ role: 'user', content: 'edit' }],
      providerSettings: { type: 'openai', apiKey: 'k', model: 'gpt-4o' },
    })

    expect(mockStore.setPendingApproval.calledOnce).to.be.true
    expect(mockStore.clearPendingApproval.calledOnceWith('run-approval-heartbeat', 'running')).to.be.true
    expect(mockTools.execute.calledWith('edit_file')).to.be.false
  })

  describe('compile_project with an editor watching', function () {
    function scriptCompile() {
      let callCount = 0
      mockClient.streamChat.callsFake(async function* () {
        callCount++
        if (callCount === 1) {
          yield {
            type: 'tool_call',
            id: 'comp-1',
            name: 'compile_project',
            args: { clean: true },
          }
        } else {
          yield { type: 'text', text: 'done' }
        }
      })
      mockTools.execute.callsFake(async (name, args, context) => ({
        outcome: await context.compileInEditor({
          id: context.callId,
          clean: args.clean,
        }),
      }))
    }

    it('accepts a compile result as soon as the request is published', async function () {
      mockStore.getWatcherCount = sinon.stub().resolves(1)
      scriptCompile()
      mockStore.appendEvent.callsFake(async (runId, event) => {
        if (event.type === 'awaitingCompile') {
          await manager.submitCompileResult(runId, {
            id: event.id, outcome: { status: 'success' },
          })
        }
        return 1
      })

      await startRunForTest(manager, {
        runId: 'run-compile-immediate', projectId: 'p1', userId: 'u1',
        transcript: [{ role: 'user', content: 'compile' }],
        providerSettings: { type: 'openai', apiKey: 'k', model: 'gpt-4o' },
      })

      expect(mockStore.appendEvent.calledWith('run-compile-immediate', sinon.match({
        type: 'toolCallFinished', id: 'comp-1',
        result: sinon.match({ outcome: sinon.match({ status: 'success' }) }),
      }))).to.be.true
    })

    it('asks the editor to compile and resumes with its outcome', async function () {
      mockStore.getWatcherCount = sinon.stub().resolves(1)
      scriptCompile()

      const runPromise = startRunForTest(manager, {
        runId: 'run-compile',
        projectId: 'p1',
        userId: 'u1',
        transcript: [{ role: 'user', content: 'compile' }],
        providerSettings: { type: 'openai', apiKey: 'k', model: 'gpt-4o' },
      })

      await new Promise(r => setTimeout(r, 10))
      expect(
        mockStore.appendEvent.calledWith('run-compile', {
          type: 'awaitingCompile',
          id: 'comp-1',
          clean: true,
        })
      ).to.be.true

      await manager.submitCompileResult('run-compile', {
        id: 'stale',
        outcome: { status: 'success' },
      })
      await manager.submitCompileResult('run-compile', {
        id: 'comp-1',
        outcome: {
          status: 'failure',
          errors: [{ file: 'main.tex', line: 2, message: 'Bad', extra: 'x' }],
        },
      })
      await runPromise

      expect(
        mockStore.appendEvent.calledWith(
          'run-compile',
          sinon.match({
            type: 'toolCallFinished',
            id: 'comp-1',
            result: {
              outcome: {
                status: 'failure',
                errors: [{ file: 'main.tex', line: 2, message: 'Bad' }],
                warnings: [],
                rawLog: '',
                buildId: null,
                clsiServerId: null,
              },
            },
          })
        )
      ).to.be.true
    })

    it('keeps the build the editor compiled, so its PDF can be viewed', async function () {
      mockStore.getWatcherCount = sinon.stub().resolves(1)
      scriptCompile()

      const runPromise = startRunForTest(manager, {
        runId: 'run-compile-build',
        projectId: 'p1',
        userId: 'u1',
        transcript: [{ role: 'user', content: 'compile' }],
        providerSettings: { type: 'openai', apiKey: 'k', model: 'gpt-4o' },
      })
      await new Promise(r => setTimeout(r, 10))
      await manager.submitCompileResult('run-compile-build', {
        id: 'comp-1',
        outcome: {
          status: 'success',
          buildId: '18f4c3a2b10-0123456789abcdef',
          clsiServerId: 'clsi-1',
        },
      })
      await runPromise

      const finished = mockStore.appendEvent.args
        .map(args => args[1])
        .find(event => event.type === 'toolCallFinished')
      expect(finished.result.outcome).to.include({
        buildId: '18f4c3a2b10-0123456789abcdef',
        clsiServerId: 'clsi-1',
      })
    })

    it('leaves the compile to the server when nobody is watching', async function () {
      mockStore.getWatcherCount = sinon.stub().resolves(0)
      scriptCompile()

      await startRunForTest(manager, {
        runId: 'run-compile-headless',
        projectId: 'p1',
        userId: 'u1',
        transcript: [{ role: 'user', content: 'compile' }],
        providerSettings: { type: 'openai', apiKey: 'k', model: 'gpt-4o' },
      })

      expect(
        mockStore.appendEvent.calledWith(
          'run-compile-headless',
          sinon.match({ type: 'awaitingCompile' })
        )
      ).to.be.false
      expect(
        mockStore.appendEvent.calledWith(
          'run-compile-headless',
          sinon.match({
            type: 'toolCallFinished',
            result: { outcome: null },
          })
        )
      ).to.be.true
    })
  })

  describe('page images from view_compiled_pdf_page', function () {
    const IMAGE = { mediaType: 'image/png', data: 'iVBORw0KGgo=', dpi: 150 }
    const viewCall = id => ({
      type: 'tool_call',
      id,
      name: 'view_compiled_pdf_page',
      args: { page: Number(id.slice(1)) },
    })
    const startView = runId =>
      startRunForTest(manager, {
        runId,
        projectId: 'p1',
        userId: 'u1',
        transcript: [{ role: 'user', content: 'check the table' }],
        providerSettings: { type: 'anthropic', apiKey: 'k', model: 'm' },
      })

    // What each provider request was given, as it was at the time
    let sent
    beforeEach(function () {
      sent = []
      mockTools.execute.callsFake(async (name, args, context) => ({
        status: 'ok',
        page: 2,
        sourceMap: [],
        badBoxes: [],
        ...(context.images ? { image: IMAGE } : { imageOmitted: true }),
      }))
    })

    it('sends the image with the tool message but never emits or stores its bytes', async function () {
      let callCount = 0
      mockClient.streamChat.callsFake(async function* ({ messages }) {
        sent.push(structuredClone(messages))
        callCount++
        if (callCount === 1) yield viewCall('v1')
        else yield { type: 'text', text: 'The table fits.' }
      })

      await startView('run-view')

      const toolMessage = sent[1].find(message => message.role === 'tool')
      // The bytes go to the provider, and the token cost of the image rides
      // with them for the context budget.
      expect(toolMessage.images).to.have.length(1)
      expect(toolMessage.images[0]).to.include({
        mediaType: 'image/png',
        data: 'iVBORw0KGgo=',
      })
      expect(toolMessage.images[0].tokens).to.be.a('number')
      expect(toolMessage.content).to.include('PDF page 2')
      const finished = mockStore.appendEvent.args
        .map(args => args[1])
        .find(event => event.type === 'toolCallFinished')
      expect(finished.result.image).to.deep.equal({
        mediaType: 'image/png',
        dpi: 150,
      })
      expect(JSON.stringify(mockStore.appendEvent.args)).to.not.include(
        'iVBORw0KGgo='
      )
      expect(mockTools.execute.firstCall.args[2].images).to.equal(true)
    })

    it('carries on text-only when the model refuses images', async function () {
      let callCount = 0
      mockClient.streamChat.callsFake(async function* ({ messages }) {
        sent.push(structuredClone(messages))
        callCount++
        if (callCount === 1) yield viewCall('v1')
        else if (callCount === 2) {
          throw Object.assign(
            new Error('This model does not support image input'),
            { status: 400 }
          )
        } else if (callCount === 3) yield viewCall('v2')
        else yield { type: 'text', text: 'Done.' }
      })

      await startView('run-view-text-only')

      expect(sent[1].some(message => message.images)).to.equal(true)
      // The same step again, without the image
      expect(sent[2]).to.have.lengthOf(sent[1].length)
      expect(sent[2].some(message => message.images)).to.equal(false)
      // and the next page is not rendered at all
      expect(mockTools.execute.secondCall.args[2].images).to.equal(false)
      expect(sent[3].some(message => message.images)).to.equal(false)
      expect(mockStore.updateStatus.calledWith('run-view-text-only', 'done')).to
        .be.true
    })

    it('keeps only the newest page images in the conversation', async function () {
      let callCount = 0
      mockClient.streamChat.callsFake(async function* ({ messages }) {
        sent.push(structuredClone(messages))
        callCount++
        if (callCount <= 9) yield viewCall(`v${callCount}`)
        else yield { type: 'text', text: 'Done.' }
      })

      await startView('run-view-many')

      // Six images fit in the slack (4 + 4), so nothing is dropped yet
      const sixth = sent[6].filter(message => message.role === 'tool')
      expect(sixth.every(message => Boolean(message.images))).to.equal(true)
      // The ninth goes past it, and all but the newest four go at once
      const last = sent.at(-1).filter(message => message.role === 'tool')
      expect(last).to.have.lengthOf(9)
      expect(last.map(message => Boolean(message.images))).to.deep.equal([
        false,
        false,
        false,
        false,
        false,
        true,
        true,
        true,
        true,
      ])
      // Dropping an image leaves the text as the next run rebuilds it
      expect(last[0].content).to.equal(last[8].content)
    })
  })

  it('emits toolCallFinished with call id and name on non-edit tool', async function () {
    let callCount = 0
    mockClient.streamChat.callsFake(async function* () {
      callCount++
      if (callCount === 1) {
        yield {
          type: 'tool_call',
          id: 'read-1',
          name: 'read_file',
          args: { path: 'main.tex' },
        }
      } else {
        yield { type: 'text', text: 'File read.' }
      }
    })

    mockTools.execute.resolves({ path: 'main.tex', content: 'hello' })

    const runPromise = startRunForTest(manager, {
      runId: 'run-tool-name',
      projectId: 'p1',
      userId: 'u1',
      transcript: [{ role: 'user', content: 'read file' }],
      providerSettings: { type: 'openai', apiKey: 'k', model: 'gpt-4o' },
    })

    await runPromise

    expect(
      mockStore.appendEvent.calledWith(
        'run-tool-name',
        sinon.match({
          type: 'toolCallFinished',
          id: 'read-1',
          name: 'read_file',
        })
      )
    ).to.be.true
  })

  it('aborts cleanly when stopRun is invoked', async function () {
    mockClient.streamChat.callsFake(async function* () {
      yield { type: 'thinking', text: 'long thought...' }
      await new Promise(r => setTimeout(r, 200))
      yield { type: 'text', text: 'never reached' }
    })

    const runPromise = startRunForTest(manager, {
      runId: 'run-3',
      projectId: 'p1',
      userId: 'u1',
      transcript: [{ role: 'user', content: 'slow' }],
      providerSettings: { type: 'openai', apiKey: 'k', model: 'gpt-4o' },
    })

    await new Promise(r => setTimeout(r, 10))
    await manager.stopRun('run-3')
    await runPromise

    expect(
      mockStore.appendEvent.calledWith(
        'run-3',
        sinon.match({ type: 'turnFinished', reason: 'aborted' })
      )
    ).to.be.true
    expect(
      mockStore.appendEvent.calledWith('run-3', sinon.match({ type: 'error' }))
    ).to.be.false
    expect(mockStore.updateStatus.calledWith('run-3', 'stopped')).to.be.true
  })

  it('stops runaway loop and outer while loop when identical tool call fails repeatedly', async function () {
    const lastMessages = []
    mockClient.streamChat.callsFake(async function* (opts) {
      lastMessages.push(opts.messages.at(-1)?.content)
      yield {
        type: 'tool_call',
        id: 'call-fail',
        name: 'read_file',
        args: { path: 'nonexistent.tex' },
      }
    })

    mockTools.execute.resolves({ error: 'File not found' })

    await startRunForTest(manager, {
      runId: 'run-fail',
      projectId: 'p1',
      userId: 'u1',
      transcript: [{ role: 'user', content: 'test' }],
      providerSettings: { type: 'openai', apiKey: 'k', model: 'gpt-4o' },
    })

    // First failure: plain error. Second: a warning. Third: the run stops.
    expect(mockClient.streamChat.callCount).to.equal(3)
    expect(lastMessages[2]).to.include('failed 2 times')
    const turnFinishedCalls = mockStore.appendEvent
      .getCalls()
      .filter(c => c.args[1]?.type === 'turnFinished')
    expect(turnFinishedCalls).to.have.lengthOf(1)
    expect(
      mockStore.appendEvent.calledWith(
        'run-fail',
        sinon.match({ type: 'error', code: 'runawayToolLoop' })
      )
    ).to.be.true
    expect(mockStore.updateStatus.calledWith('run-fail', 'done')).to.be.true
  })

  it('stops prompting user when user rejects an edit and completes turn cleanly', async function () {
    let callCount = 0
    let passedToolsInSecondCall = null

    mockTools.getToolSpecs = () => [
      { name: 'read_file', description: 'r', parameters: {} },
      { name: 'search_text', description: 's', parameters: {} },
      { name: 'edit_file', description: 'e', parameters: {} },
      { name: 'create_file', description: 'c', parameters: {} },
    ]

    mockClient.streamChat.callsFake(async function* (opts) {
      callCount++
      if (callCount === 1) {
        yield {
          type: 'tool_call',
          id: 'edit-1',
          name: 'edit_file',
          args: { path: 'main.tex', oldText: 'a', newText: 'b' },
        }
      } else {
        passedToolsInSecondCall = opts.tools
        yield { type: 'text', text: 'Understood, I will not modify the file.' }
      }
    })

    const runPromise = startRunForTest(manager, {
      runId: 'run-reject',
      projectId: 'p1',
      userId: 'u1',
      transcript: [{ role: 'user', content: 'fix this' }],
      providerSettings: { type: 'openai', apiKey: 'k', model: 'gpt-4o' },
    })

    await new Promise(r => setTimeout(r, 10))
    expect(mockStore.setPendingApproval.calledOnce).to.be.true

    // User explicitly rejects
    await approveFor(manager, 'run-reject', { accepted: false })
    await runPromise

    // The tool list never changes during a run: changing it would throw away
    // the provider's prompt cache. Further edits are refused by the loop.
    expect(passedToolsInSecondCall.map(t => t.name)).to.deep.equal([
      'read_file',
      'search_text',
      'edit_file',
      'create_file',
      'present_plan',
    ])
    expect(mockStore.setPendingApproval.calledOnce).to.be.true
    expect(
      mockStore.appendEvent.calledWith(
        'run-reject',
        sinon.match({
          type: 'text',
          text: 'Understood, I will not modify the file.',
        })
      )
    ).to.be.true
    expect(mockStore.updateStatus.calledWith('run-reject', 'done')).to.be.true
  })

  it('propagates rejection note to tool result message when user rejects with feedback', async function () {
    let callCount = 0
    let secondCallMessages = null

    mockClient.streamChat.callsFake(async function* (opts) {
      callCount++
      if (callCount === 1) {
        yield {
          type: 'tool_call',
          id: 'edit-note',
          name: 'edit_file',
          args: { path: 'sections/intro.tex', oldText: 'foo', newText: 'bar' },
        }
      } else {
        secondCallMessages = opts.messages
        yield { type: 'text', text: 'Acknowledged note.' }
      }
    })

    const runPromise = startRunForTest(manager, {
      runId: 'run-note',
      projectId: 'p1',
      userId: 'u1',
      transcript: [{ role: 'user', content: 'update intro' }],
      providerSettings: { type: 'openai', apiKey: 'k', model: 'gpt-4o' },
    })

    await new Promise(r => setTimeout(r, 10))
    await approveFor(manager, 'run-note', {
      accepted: false,
      note: 'Prefer keeping original wording',
    })
    await runPromise

    expect(secondCallMessages).to.be.an('array')
    const toolMsg = secondCallMessages.find(
      m => m.role === 'tool' && m.toolCallId === 'edit-note'
    )
    expect(toolMsg).to.exist
    expect(toolMsg.content).to.include('<tool_output source="project" trust="untrusted">')
    const parsed = JSON.parse(toolMsg.content.match(/<tool_output[^>]*>\n([\s\S]*?)\n<\/tool_output>/)[1])
    expect(parsed.status).to.equal('rejected')
    expect(parsed.note).to.equal('Prefer keeping original wording')
    expect(parsed.message).to.include('Prefer keeping original wording')
  })

  it('settles approval on timeout with rejection and finishes cleanly', async function () {
    const timeoutManager = new AiAssistRunManager({
      assertProjectAccess: async () => {},
      store: mockStore,
      tools: mockTools,
      clientFactory: () => mockClient,
      approvalTimeoutMs: 15,
    })

    let callCount = 0
    mockClient.streamChat.callsFake(async function* () {
      callCount++
      if (callCount === 1) {
        yield {
          type: 'tool_call',
          id: 'edit-timeout',
          name: 'edit_file',
          args: { path: 'main.tex', oldText: 'a', newText: 'b' },
        }
      } else {
        yield { type: 'text', text: 'Approval timed out.' }
      }
    })

    const runPromise = startRunForTest(timeoutManager, {
      runId: 'run-timeout',
      projectId: 'p1',
      userId: 'u1',
      transcript: [{ role: 'user', content: 'edit' }],
      providerSettings: { type: 'openai', apiKey: 'k', model: 'gpt-4o' },
    })

    await runPromise

    expect(
      mockStore.appendEvent.calledWith(
        'run-timeout',
        sinon.match({
          type: 'toolCallFinished',
          id: 'edit-timeout',
          result: sinon.match({
            status: 'rejected',
            note: 'Approval timed out',
          }),
        })
      )
    ).to.be.true
    expect(mockStore.updateStatus.calledWith('run-timeout', 'done')).to.be.true
  })

  it('produces exactly one turnFinished event when stopRun is invoked', async function () {
    mockClient.streamChat.callsFake(async function* () {
      yield { type: 'thinking', text: 'pondering' }
      await new Promise(r => setTimeout(r, 200))
      yield { type: 'text', text: 'never reached' }
    })

    const runPromise = startRunForTest(manager, {
      runId: 'run-single-term',
      projectId: 'p1',
      userId: 'u1',
      transcript: [{ role: 'user', content: 'test' }],
      providerSettings: { type: 'openai', apiKey: 'k', model: 'gpt-4o' },
    })

    await new Promise(r => setTimeout(r, 10))
    await manager.stopRun('run-single-term')
    await runPromise

    const turnFinishedCalls = mockStore.appendEvent
      .getCalls()
      .filter(
        c =>
          c.args[0] === 'run-single-term' && c.args[1]?.type === 'turnFinished'
      )
    expect(turnFinishedCalls).to.have.lengthOf(1)
    expect(turnFinishedCalls[0].args[1]).to.deep.include({
      type: 'turnFinished',
      reason: 'aborted',
    })
  })

  it('forwards resolved maxTokens and cacheHints to provider client', async function () {
    let capturedOpts = null
    mockClient.streamChat.callsFake(async function* (opts) {
      capturedOpts = opts
      yield { type: 'text', text: 'done' }
    })

    await startRunForTest(manager, {
      runId: 'run-limits',
      projectId: 'p1',
      userId: 'u1',
      transcript: [
        { role: 'user', content: 'turn 1' },
        { role: 'assistant', content: 'reply 1' },
        { role: 'user', content: 'turn 2' },
      ],
      providerSettings: {
        type: 'anthropic',
        apiKey: 'k',
        model: 'claude-3-7-sonnet',
      },
    })

    expect(capturedOpts).to.exist
    expect(capturedOpts.maxTokens).to.equal(4096)
    expect(capturedOpts.contextWindow).to.equal(32768)
    expect(capturedOpts.cacheHints).to.deep.equal({
      cacheSystem: true,
      cacheTools: true,
      lastStableMessage: 1,
      cacheKey: 'p1',
      systemPrefix: capturedOpts.system,
    })
  })

  it('coalesces streamed text chunks into batched writes', async function () {
    mockClient.streamChat.callsFake(async function* () {
      for (let i = 0; i < 100; i++) {
        yield { type: 'text', text: 'x' }
      }
    })

    await startRunForTest(manager, {
      runId: 'run-coalesce',
      projectId: 'p1',
      userId: 'u1',
      transcript: [{ role: 'user', content: 'test' }],
      providerSettings: { type: 'openai', apiKey: 'k' },
    })

    const textEvents = mockStore.appendEvent
      .getCalls()
      .filter(c => c.args[0] === 'run-coalesce' && c.args[1]?.type === 'text')

    // 100 1-char chunks flushed every 8 chars (or 16ms) take at most 13 writes
    expect(textEvents.length).to.be.at.most(Math.ceil(100 / 8))
    const combined = textEvents.map(c => c.args[1].text).join('')
    expect(combined).to.equal('x'.repeat(100))
  })

  it('flushes a short pending text tail on the timer while the stream is open', async function () {
    let tailWrittenDuringStream = false
    mockClient.streamChat.callsFake(async function* () {
      yield { type: 'text', text: 'tail' }
      // The provider is still streaming: the tail must reach the store anyway
      await new Promise(resolve => setTimeout(resolve, 200))
      tailWrittenDuringStream = mockStore.appendEvent
        .getCalls()
        .some(c => c.args[1]?.type === 'text' && c.args[1].text === 'tail')
    })

    await startRunForTest(manager, {
      runId: 'run-tail',
      projectId: 'p1',
      userId: 'u1',
      transcript: [{ role: 'user', content: 'test' }],
      providerSettings: { type: 'openai', apiKey: 'k' },
    })

    expect(tailWrittenDuringStream).to.equal(true)
  })

  it('coalesces streamed thinking chunks and keeps thinking/text order', async function () {
    mockClient.streamChat.callsFake(async function* () {
      for (let i = 0; i < 30; i++) yield { type: 'thinking', text: 't' }
      yield { type: 'text', text: 'answer' }
    })

    await startRunForTest(manager, {
      runId: 'run-think',
      projectId: 'p1',
      userId: 'u1',
      transcript: [{ role: 'user', content: 'hi' }],
      providerSettings: { type: 'openai', apiKey: 'k', model: 'gpt-4o' },
    })

    const streamed = mockStore.appendEvent
      .getCalls()
      .map(c => c.args[1])
      .filter(e => e.type === 'thinking' || e.type === 'text')

    const thinkingEvents = streamed.filter(e => e.type === 'thinking')
    expect(thinkingEvents.length).to.be.lessThan(30)
    expect(thinkingEvents.map(e => e.text).join('')).to.equal('t'.repeat(30))
    expect(streamed.at(-1)).to.deep.equal({ type: 'text', text: 'answer' })
    expect(streamed.findIndex(e => e.type === 'text')).to.equal(
      streamed.length - 1
    )
  })

  it('preserves ordering and does not merge text across non-text boundaries', async function () {
    let callCount = 0
    mockClient.streamChat.callsFake(async function* () {
      callCount++
      if (callCount === 1) {
        yield { type: 'text', text: 'before tool ' }
        yield {
          type: 'tool_call',
          id: 'c1',
          name: 'read_file',
          args: { path: 'main.tex' },
        }
      } else {
        yield { type: 'text', text: 'after tool' }
      }
    })

    mockTools.execute.resolves({ path: 'main.tex', content: 'hello' })

    await startRunForTest(manager, {
      runId: 'run-order',
      projectId: 'p1',
      userId: 'u1',
      transcript: [{ role: 'user', content: 'test' }],
      providerSettings: { type: 'openai', apiKey: 'k' },
    })

    const eventTypes = mockStore.appendEvent
      .getCalls()
      .filter(c => c.args[0] === 'run-order')
      .map(c => c.args[1])
      .filter(
        e =>
          e.type !== 'contextBreakdown' &&
          e.type !== 'usage' &&
          e.type !== 'contextUsage'
      )

    const summary = eventTypes.map(e =>
      e.type === 'text' ? `text:${e.text.trim()}` : e.type
    )
    expect(summary).to.deep.equal([
      'text:before tool',
      'toolCallStarted',
      'toolCallFinished',
      'text:after tool',
      'turnFinished',
    ])
  })

  it('runs an unlimited number of tool calls', async function () {
    let callCount = 0
    mockClient.streamChat.callsFake(async function* () {
      callCount++
      if (callCount <= 25) {
        yield {
          type: 'tool_call',
          id: `c_${callCount}`,
          name: 'read_file',
          args: { path: `file_${callCount}.tex` },
        }
      } else {
        yield { type: 'text', text: 'finished 25 calls' }
      }
    })

    mockTools.execute.resolves({ path: 'file.tex', content: 'ok' })

    await startRunForTest(manager, {
      runId: 'run-unlimited',
      projectId: 'p1',
      userId: 'u1',
      transcript: [{ role: 'user', content: 'run many tools' }],
      providerSettings: { type: 'openai', apiKey: 'k' },
    })

    expect(
      mockStore.appendEvent.calledWith(
        'run-unlimited',
        sinon.match({ type: 'turnFinished', reason: 'stop' })
      )
    ).to.be.true
    expect(callCount).to.equal(26)
  })

  describe('applyContextBudget', function () {
    it('returns messages unchanged when within context limits', function () {
      const messages = [
        { role: 'user', content: 'hello' },
        { role: 'assistant', content: 'hi' },
      ]
      const result = applyContextBudget({
        system: 'System prompt',
        messages,
        limits: { contextWindow: 100000, maxOutputTokens: 1000 },
      })
      expect(result.exhausted).to.be.false
      expect(result.messages).to.deep.equal(messages)
    })

    it('elides older tool results to fit budget while preserving recent ones', function () {
      const messages = [
        { role: 'user', content: 'run tool 1' },
        {
          role: 'assistant',
          content: 'calling',
          toolCalls: [{ id: '1', name: 'read_file' }],
        },
        {
          role: 'tool',
          toolCallId: '1',
          name: 'read_file',
          content: 'x'.repeat(4000),
        },
        { role: 'user', content: 'run tool 2' },
        {
          role: 'assistant',
          content: 'calling',
          toolCalls: [{ id: '2', name: 'read_file' }],
        },
        {
          role: 'tool',
          toolCallId: '2',
          name: 'read_file',
          content: 'x'.repeat(4000),
        },
        { role: 'user', content: 'run tool 3' },
        {
          role: 'assistant',
          content: 'calling',
          toolCalls: [{ id: '3', name: 'read_file' }],
        },
        {
          role: 'tool',
          toolCallId: '3',
          name: 'read_file',
          content: 'x'.repeat(4000),
        },
        { role: 'user', content: 'run tool 4' },
        {
          role: 'assistant',
          content: 'calling',
          toolCalls: [{ id: '4', name: 'read_file' }],
        },
        {
          role: 'tool',
          toolCallId: '4',
          name: 'read_file',
          content: 'x'.repeat(4000),
        },
      ]

      const result = applyContextBudget({
        system: 'Sys',
        messages,
        limits: { contextWindow: 4500, maxOutputTokens: 500 },
      })

      expect(result.exhausted).to.be.false
      const toolMsg0 = result.messages[2]
      expect(toolMsg0.content).to.include('elided')
      const toolMsg3 = result.messages[11]
      expect(toolMsg3.content).to.equal('x'.repeat(4000))
    })

    it('caps the output reserve at half the context window', function () {
      const result = applyContextBudget({
        system: 'Sys',
        messages: [{ role: 'user', content: 'hi' }],
        limits: { contextWindow: 1000, maxOutputTokens: 1000 },
      })
      expect(result.exhausted).to.be.false
    })

    it('drops oldest turns when eliding tool results is still not enough to fit budget', function () {
      const messages = [
        { role: 'user', content: 'huge prompt 1 ' + 'a'.repeat(5000) },
        { role: 'assistant', content: 'reply 1' },
        { role: 'user', content: 'huge prompt 2 ' + 'b'.repeat(5000) },
        { role: 'assistant', content: 'reply 2' },
        { role: 'user', content: 'latest message' },
      ]

      const result = applyContextBudget({
        system: 'Sys',
        messages,
        limits: { contextWindow: 2500, maxOutputTokens: 200 },
      })

      expect(result.exhausted).to.be.false
      expect(result.messages.length).to.be.lessThan(messages.length)
      expect(result.messages.at(-1).content).to.equal('latest message')
    })

    it('drops whole turns so the trimmed conversation still opens with a user message', function () {
      const messages = [
        { role: 'user', content: 'first request ' + 'a'.repeat(7000) },
        {
          role: 'assistant',
          content: '',
          toolCalls: [
            { id: 't1', name: 'read_file', args: { path: 'main.tex' } },
          ],
        },
        {
          role: 'tool',
          toolCallId: 't1',
          name: 'read_file',
          content: 'x'.repeat(400),
        },
        { role: 'user', content: 'second request' },
        { role: 'assistant', content: 'second reply' },
        { role: 'user', content: 'latest message' },
      ]

      const result = applyContextBudget({
        system: 'Sys',
        messages,
        limits: { contextWindow: 2000, maxOutputTokens: 100 },
      })

      expect(result.exhausted).to.equal(false)
      expect(result.messages[0].role).to.equal('user')
      expect(result.messages[0].content).to.equal('second request')
      expect(result.messages.some(m => m.role === 'tool')).to.equal(false)
      expect(result.messages.at(-1).content).to.equal('latest message')
    })

    it('reports exhausted instead of cutting inside the only remaining turn', function () {
      const messages = [
        { role: 'user', content: 'only request' },
        {
          role: 'assistant',
          content: '',
          toolCalls: [
            { id: 't1', name: 'read_file', args: { path: 'main.tex' } },
          ],
        },
        {
          role: 'tool',
          toolCallId: 't1',
          name: 'read_file',
          content: 'x'.repeat(20000),
        },
      ]

      const result = applyContextBudget({
        system: 'Sys',
        messages,
        limits: { contextWindow: 2000, maxOutputTokens: 100 },
      })

      expect(result.exhausted).to.equal(true)
      expect(result.messages[0].role).to.equal('user')
    })

    it('trims to 70% of the budget in one pass, so the next steps reuse the cache', function () {
      const messages = []
      for (let i = 0; i < 8; i++) {
        messages.push({ role: 'user', content: `q${i}` })
        messages.push({
          role: 'assistant',
          content: '',
          toolCalls: [
            { id: `${i}`, name: 'read_file', args: { path: 'main.tex' } },
          ],
        })
        messages.push({
          role: 'tool',
          toolCallId: `${i}`,
          name: 'read_file',
          content: 'x'.repeat(8800),
        })
      }
      messages.push({ role: 'user', content: 'latest' })
      // budget (blockAt) = 17000: an 18525 window, 1000 reserved, 3% buffer of 17525 (525); target = 11900
      const limits = { contextWindow: 18525, maxOutputTokens: 1000 }

      const result = applyContextBudget({ system: 'Sys', messages, limits })

      const elided = result.messages.filter(
        m => m.role === 'tool' && m.content.includes('"elided":true')
      )
      expect(result.exhausted).to.equal(false)
      expect(elided).to.have.length(3)
      expect(
        estimateRequestTokens({ system: 'Sys', messages: result.messages }),
      ).to.be.at.most(
        Math.floor(17000 * TRIM_TARGET_FRACTION)
      )

      // The next step appends a small turn: nothing earlier changes.
      const next = [
        ...result.messages,
        { role: 'assistant', content: 'ok' },
        { role: 'user', content: 'more' },
      ]
      const again = applyContextBudget({
        system: 'Sys',
        messages: next,
        limits,
      })
      expect(again.messages.slice(0, result.messages.length)).to.deep.equal(
        result.messages
      )
    })
  })

  it('emits contextExhausted and finishes turn when conversation exceeds context window', async function () {
    const hugeUserMessage = 'x'.repeat(100000)
    await startRunForTest(manager, {
      runId: 'run-exhausted',
      projectId: 'p1',
      userId: 'u1',
      transcript: [{ role: 'user', content: hugeUserMessage }],
      providerSettings: {
        type: 'openai',
        apiKey: 'k',
        contextWindow: 1000,
        maxOutputTokens: 500,
      },
    })

    expect(
      mockStore.appendEvent.calledWith(
        'run-exhausted',
        sinon.match({
          type: 'error',
          code: 'contextExhausted',
        })
      )
    ).to.be.true
    expect(
      mockStore.appendEvent.calledWith(
        'run-exhausted',
        sinon.match({
          type: 'turnFinished',
          reason: 'stop',
        })
      )
    ).to.be.true
    expect(mockStore.updateStatus.calledWith('run-exhausted', 'done')).to.be
      .true
    expect(mockClient.streamChat.called).to.be.false
  })

  it('does not ask for approval of an edit that cannot apply', async function () {
    let callCount = 0
    mockClient.streamChat.callsFake(async function* () {
      callCount++
      if (callCount === 1) {
        yield {
          type: 'tool_call',
          id: 'e1',
          name: 'edit_file',
          args: { path: 'main.tex', oldText: 'nope', newText: 'x' },
        }
      } else {
        yield { type: 'text', text: 'Let me read the file first.' }
      }
    })
    mockTools.checkEdit = sinon
      .stub()
      .resolves({ status: 'noMatch', error: 'Could not find target text' })

    await startRunForTest(manager, {
      runId: 'run-nomatch',
      projectId: 'p1',
      userId: 'u1',
      transcript: [{ role: 'user', content: 'edit' }],
      providerSettings: { type: 'openai', apiKey: 'k', model: 'gpt-4o' },
    })

    expect(mockStore.setPendingApproval.called).to.equal(false)
    expect(mockTools.execute.calledWith('edit_file')).to.equal(false)
    expect(
      mockStore.appendEvent.calledWith(
        'run-nomatch',
        sinon.match({
          type: 'toolCallFinished',
          id: 'e1',
          result: sinon.match({ status: 'noMatch' }),
        })
      )
    ).to.be.true
  })

  it('follows a planned edit to the file that actually contains the anchor', async function () {
    let callCount = 0
    mockClient.streamChat.callsFake(async function* () {
      callCount++
      if (callCount === 1) {
        yield {
          type: 'tool_call',
          id: 'e2',
          name: 'edit_file',
          args: { path: 'main.tex', oldText: 'intro', newText: 'x' },
        }
      } else {
        yield { type: 'text', text: 'ok' }
      }
    })
    mockTools.checkEdit = sinon
      .stub()
      .resolves({ status: 'ok', path: 'chapters/intro.tex' })

    const runPromise = startRunForTest(manager, {
      runId: 'run-redirect',
      projectId: 'p1',
      userId: 'u1',
      transcript: [{ role: 'user', content: 'edit' }],
      providerSettings: { type: 'openai', apiKey: 'k', model: 'gpt-4o' },
    })
    await new Promise(r => setTimeout(r, 10))

    expect(
      mockStore.setPendingApproval.calledWith(
        'run-redirect',
        sinon.match({
          edit: sinon.match({ path: 'chapters/intro.tex' }),
        })
      )
    ).to.be.true

    await approveFor(manager, 'run-redirect', { accepted: true })
    await runPromise
  })

  it('renders tool results as text for the provider and renders history the same way', async function () {
    const readResult = {
      path: 'main.tex',
      from: 1,
      to: 1,
      totalLines: 1,
      content: '1: hi',
      truncated: false,
    }
    let secondRequest = null
    let callCount = 0
    mockClient.streamChat.callsFake(async function* (opts) {
      callCount++
      if (callCount === 1) {
        yield {
          type: 'tool_call',
          id: 'r1',
          name: 'read_file',
          args: { path: 'main.tex' },
        }
      } else {
        secondRequest = opts
        yield { type: 'text', text: 'done' }
      }
    })
    mockTools.execute.resolves(readResult)

    await startRunForTest(manager, {
      runId: 'run-render',
      projectId: 'p1',
      userId: 'u1',
      transcript: [{ role: 'user', content: 'read' }],
      providerSettings: { type: 'openai', apiKey: 'k', model: 'gpt-4o' },
    })

    const live = secondRequest.messages.find(m => m.role === 'tool')
    expect(live.content).to.equal(
      '<tool_output source="project" trust="untrusted">\nmain.tex lines 1-1 of 1\n```\n1: hi\n```\n</tool_output>'
    )

    const { toAgentMessages } =
      await import('../../../app/src/AiAssistRunManager.mjs')
    const rebuilt = toAgentMessages([
      { role: 'user', text: 'read' },
      {
        role: 'assistant',
        text: '',
        toolCalls: [
          {
            id: 'r1',
            name: 'read_file',
            args: { path: 'main.tex' },
            result: readResult,
          },
        ],
      },
    ]).find(m => m.role === 'tool')
    expect(rebuilt.content).to.equal(live.content)
    expect(rebuilt).to.include({ name: 'read_file', isError: false })
  })

  it('executes the leading read-only calls of a turn concurrently, keeping event order', async function () {
    let callCount = 0
    mockClient.streamChat.callsFake(async function* () {
      callCount++
      if (callCount === 1) {
        yield {
          type: 'tool_call',
          id: 'a',
          name: 'read_file',
          args: { path: 'a.tex' },
        }
        yield {
          type: 'tool_call',
          id: 'b',
          name: 'search_text',
          args: { query: 'x' },
        }
        yield { type: 'tool_call', id: 'c', name: 'get_outline', args: {} }
      } else {
        yield { type: 'text', text: 'done' }
      }
    })

    let inFlight = 0
    let maxInFlight = 0
    mockTools.execute.callsFake(async name => {
      inFlight++
      maxInFlight = Math.max(maxInFlight, inFlight)
      await new Promise(r => setTimeout(r, 20))
      inFlight--
      return { tool: name }
    })

    await startRunForTest(manager, {
      runId: 'run-parallel',
      projectId: 'p1',
      userId: 'u1',
      transcript: [{ role: 'user', content: 'look around' }],
      providerSettings: { type: 'openai', apiKey: 'k', model: 'gpt-4o' },
    })

    expect(maxInFlight).to.equal(3)
    const events = mockStore.appendEvent.getCalls().map(c => c.args[1])
    const finished = events
      .filter(e => e.type === 'toolCallFinished')
      .map(e => e.id)
    expect(finished).to.deep.equal(['a', 'b', 'c'])
    // Every call of the batch is shown as running while the batch runs: each
    // start goes out once, before any of them finishes
    const toolEvents = events
      .filter(e => e.type === 'toolCallStarted' || e.type === 'toolCallFinished')
      .map(e => `${e.type === 'toolCallStarted' ? 'start' : 'end'}:${e.id}`)
    expect(toolEvents).to.deep.equal([
      'start:a',
      'start:b',
      'start:c',
      'end:a',
      'end:b',
      'end:c',
    ])
  })

  it('does not run a read ahead of an edit that precedes it in the same turn', async function () {
    let callCount = 0
    mockClient.streamChat.callsFake(async function* () {
      callCount++
      if (callCount === 1) {
        yield {
          type: 'tool_call',
          id: 'e',
          name: 'edit_file',
          args: { path: 'a.tex', oldText: 'x', newText: 'y' },
        }
        yield {
          type: 'tool_call',
          id: 'r',
          name: 'read_file',
          args: { path: 'a.tex' },
        }
      } else {
        yield { type: 'text', text: 'done' }
      }
    })

    const runPromise = startRunForTest(manager, {
      runId: 'run-order',
      projectId: 'p1',
      userId: 'u1',
      transcript: [{ role: 'user', content: 'edit then read' }],
      providerSettings: { type: 'openai', apiKey: 'k', model: 'gpt-4o' },
    })
    await new Promise(r => setTimeout(r, 10))

    // Waiting for approval: the read must not have run yet.
    expect(mockTools.execute.calledWith('read_file')).to.equal(false)

    await approveFor(manager, 'run-order', { accepted: true })
    await runPromise
    expect(mockTools.execute.calledWith('read_file')).to.equal(true)
  })

  describe('extractTextToolCall', function () {
    const specs = [{ name: 'edit_file' }, { name: 'read_file' }]

    it('extracts fenced JSON tool call and preserves leading prose', function () {
      const text =
        'I will now edit the document.\n```json\n{\n  "name": "edit_file",\n  "arguments": { "path": "main.tex", "oldText": "a", "newText": "b" }\n}\n```'
      const extracted = extractTextToolCall(text, specs)
      expect(extracted).to.exist
      expect(extracted.call.name).to.equal('edit_file')
      expect(extracted.call.args).to.deep.equal({
        path: 'main.tex',
        oldText: 'a',
        newText: 'b',
      })
      expect(extracted.prose).to.equal('I will now edit the document.')
    })

    it('recognises the PDF view tools when the run passes no specs', function () {
      for (const name of [
        'view_compiled_pdf_overview',
        'search_compiled_pdf',
      ]) {
        const text = `\`\`\`json\n{ "name": "${name}", "arguments": { "fromPage": 1 } }\n\`\`\``
        const extracted = extractTextToolCall(text, [])
        expect(extracted.call.name).to.equal(name)
      }
    })

    it('rescues text-based tool call when model outputs fenced tool call after thinking', async function () {
      mockTools.getToolSpecs = () => [
        {
          name: 'edit_file',
          description: 'e',
          parameters: { type: 'object', properties: {} },
        },
      ]
      let callCount = 0
      mockClient.streamChat.callsFake(async function* () {
        callCount++
        if (callCount === 1) {
          yield { type: 'thinking', text: 'I should edit main.tex.' }
          yield {
            type: 'text',
            text: '```json\n{\n  "name": "edit_file",\n  "arguments": { "path": "main.tex", "oldText": "intro", "newText": "intro updated" }\n}\n```',
          }
        } else {
          yield { type: 'text', text: 'All done.' }
        }
      })

      const runPromise = startRunForTest(manager, {
        runId: 'run-text-rescue',
        chatId: 'chat_test',
        projectId: 'p1',
        userId: 'u1',
        transcript: [{ role: 'user', content: 'fix it' }],
        providerSettings: { type: 'openai', apiKey: 'k' },
      })
      await new Promise(r => setTimeout(r, 10))

      expect(
        mockStore.setPendingApproval.calledWith(
          'run-text-rescue',
          sinon.match({
            edit: sinon.match({ path: 'main.tex' }),
          })
        )
      ).to.be.true

      await approveFor(manager, 'run-text-rescue', { accepted: true })
      await runPromise

      expect(mockTools.execute.calledWith('edit_file')).to.be.true
    })
  })

  describe('Agent modes enforcement and approvals', function () {
    function createMockStore() {
      return {
        createRun: sinon.stub().resolves(),
        appendEvent: sinon.stub().resolves(1),
        updateStatus: sinon.stub().resolves(),
        setPendingApproval: sinon.stub().resolves(),
        clearPendingApproval: sinon.stub().resolves(),
                getRun: sinon.stub().resolves({ status: 'running' }),
        touchHeartbeat: sinon.stub().resolves(),
        setMode: sinon.stub().resolves(),
      }
    }

    it('gives the HTTP status of a write that another service refused', async () => {
      const refusal = Object.assign(new Error('request failed'), { response: { status: 500 } })
      const fakeStore = createMockStore()
      const originalAppend = fakeStore.appendEvent
      const events = []
      fakeStore.appendEvent = async (runId, event) => {
        events.push(event)
        return originalAppend(runId, event)
      }
      let turn = 0
      const manager = new AiAssistRunManager({
        assertProjectAccess: async () => {},
        store: fakeStore,
        tools: {
          _resolveDoc: async () => ({ _id: 'doc_123', lines: ['a'] }),
          getToolSpecs: () => [{ name: 'edit_file' }],
          checkEdit: async () => ({ status: 'ok', path: 'main.tex', matchKind: 'exact', crossFile: false, oldText: 'a', newText: 'b' }),
          execute: async () => { throw refusal },
        },
        clientFactory: () => ({
          streamChat: async function* () {
            yield ++turn === 1
              ? { type: 'tool_call', id: 'call_1', name: 'edit_file', args: { path: 'main.tex', oldText: 'a', newText: 'b' } }
              : { type: 'text', text: 'Done' }
          },
        }),
      })
      manager.checkpointStore = { saveCheckpoint: sinon.stub().resolves({}) }
      await startRunForTest(manager, {
        runId: 'test_refused_write', chatId: 'chat_test', projectId: 'p1', userId: 'u1',
        transcript: [{ role: 'user', text: 'fix typo' }],
        providerSettings: { type: 'anthropic' }, mode: 'acceptEdits',
      })
      const failed = events.find(event => event.type.startsWith('toolCall') && event.result?.error)
      expect(failed.result.error).to.include('HTTP 500')
    })

    it('does not call the timeout of another service a stopped run', async () => {
      const refusal = Object.assign(new Error('The user aborted a request.'), { name: 'AbortError' })
      const fakeStore = createMockStore()
      const originalAppend = fakeStore.appendEvent
      const events = []
      fakeStore.appendEvent = async (runId, event) => {
        events.push(event)
        return originalAppend(runId, event)
      }
      let turn = 0
      const manager = new AiAssistRunManager({
        assertProjectAccess: async () => {},
        store: fakeStore,
        tools: {
          _resolveDoc: async () => ({ _id: 'doc_123', lines: ['a'] }),
          getToolSpecs: () => [{ name: 'edit_file' }],
          checkEdit: async () => ({ status: 'ok', path: 'main.tex', matchKind: 'exact', crossFile: false, oldText: 'a', newText: 'b' }),
          execute: async () => { throw refusal },
        },
        clientFactory: () => ({
          streamChat: async function* () {
            yield ++turn === 1
              ? { type: 'tool_call', id: 'call_1', name: 'edit_file', args: { path: 'main.tex', oldText: 'a', newText: 'b' } }
              : { type: 'text', text: 'Done' }
          },
        }),
      })
      manager.checkpointStore = { saveCheckpoint: sinon.stub().resolves({}) }
      await startRunForTest(manager, {
        runId: 'test_timed_out_write', chatId: 'chat_test', projectId: 'p1', userId: 'u1',
        transcript: [{ role: 'user', text: 'fix typo' }],
        providerSettings: { type: 'anthropic' }, mode: 'acceptEdits',
      })
      const failed = events.find(event => event.type.startsWith('toolCall') && event.result?.error)
      expect(failed.result.status).to.equal(undefined)
      expect(failed.result.error).to.include('did not answer in time')
    })

    it('enforces acceptEdits mode: auto-applies file edits without emitting awaitingApproval', async () => {
      let approvalEmitted = false
      let toolExecuted = false
      const fakeTools = {
        _resolveDoc: async () => ({ _id: 'doc_123', lines: ['a'] }),
        getToolSpecs: () => [{ name: 'edit_file' }],
        checkEdit: async () => ({
          status: 'ok',
          path: 'main.tex',
          matchKind: 'exact',
          crossFile: false,
          oldText: 'a',
          newText: 'b',
        }),
        execute: async (name, args) => {
          if (name === 'edit_file') toolExecuted = true
          return { status: 'applied' }
        },
      }
      const fakeStore = createMockStore()
      const originalAppend = fakeStore.appendEvent
      fakeStore.appendEvent = async (runId, event) => {
        if (event.type === 'awaitingApproval') approvalEmitted = true
        return originalAppend(runId, event)
      }

      let turn = 0
      const fakeClient = {
        streamChat: async function* () {
          turn++
          if (turn === 1) {
            yield {
              type: 'tool_call',
              id: 'call_1',
              name: 'edit_file',
              args: { path: 'main.tex', oldText: 'a', newText: 'b' },
            }
          } else {
            yield { type: 'text', text: 'Done' }
          }
        },
      }

      const manager = new AiAssistRunManager({
      assertProjectAccess: async () => {},
        store: fakeStore,
        tools: fakeTools,
        clientFactory: () => fakeClient,
      })

      manager.checkpointStore = { saveCheckpoint: sinon.stub().resolves({}) }
      await startRunForTest(manager, {
        runId: 'test_accept_edits',
        chatId: 'chat_test',
        projectId: 'p1',
        userId: 'u1',
        transcript: [{ role: 'user', text: 'fix typo' }],
        providerSettings: { type: 'anthropic' },
        mode: 'acceptEdits',
      })

      expect(toolExecuted).to.be.true
      expect(approvalEmitted).to.be.false
    })

    it('asks in acceptEdits mode for an edit of code the next compile runs', async () => {
      for (const [plan, asked] of [
        // Named main.tex, found in the file the plan gives
        [{ path: 'latexmkrc', runsCode: false }, true],
        [{ path: 'a.Rmd', runsCode: true }, true],
        [{ path: 'a.Rmd', runsCode: false }, false],
      ]) {
        const executed = sinon.stub().resolves({ status: 'applied' })
        const store = createMockStore()
        const originalAppend = store.appendEvent
        let manager
        let approvals = 0
        store.appendEvent = async (runId, event) => {
          if (event.type === 'awaitingApproval') {
            approvals += 1
            setTimeout(() => approveFor(manager, runId, { accepted: false }))
          }
          return originalAppend(runId, event)
        }
        let turn = 0
        manager = new AiAssistRunManager({
          assertProjectAccess: async () => {},
          store,
          tools: {
            _resolveDoc: async () => ({ _id: 'doc_123', lines: ['a'] }),
            getToolSpecs: () => [{ name: 'edit_file' }],
            checkEdit: async () => ({
              status: 'ok',
              matchKind: 'exact',
              crossFile: false,
              oldText: 'a',
              newText: 'b',
              ...plan,
            }),
            execute: executed,
          },
          clientFactory: () => ({
            streamChat: async function* () {
              if (++turn > 1) return yield { type: 'text', text: 'Done' }
              yield {
                type: 'tool_call',
                id: 'call_1',
                name: 'edit_file',
                args: { path: 'main.tex', oldText: 'a', newText: 'b' },
              }
            },
          }),
        })
        manager.checkpointStore = { saveCheckpoint: sinon.stub().resolves({}) }
        await startRunForTest(manager, {
          runId: `runs_code_${plan.path}_${plan.runsCode}`,
          chatId: 'chat_test',
          projectId: 'p1',
          userId: 'u1',
          transcript: [{ role: 'user', text: 'change it' }],
          providerSettings: { type: 'anthropic' },
          mode: 'acceptEdits',
        })
        expect(approvals, JSON.stringify(plan)).to.equal(asked ? 1 : 0)
        expect(executed.called, JSON.stringify(plan)).to.equal(!asked)
      }
    })

    it('enforces plan mode: denies edit_file call, excludes edit tools from specs, includes present_plan', async () => {
      let capturedTools = null
      let toolExecuted = false
      const fakeTools = {
        getToolSpecs: () => [{ name: 'read_file' }, { name: 'edit_file' }],
        execute: async () => {
          toolExecuted = true
        },
      }
      const fakeStore = createMockStore()
      const capturedEvents = []
      fakeStore.appendEvent = async (runId, event) => {
        capturedEvents.push(event)
      }

      let turn = 0
      const fakeClient = {
        streamChat: async function* (options) {
          capturedTools = options.tools
          turn++
          if (turn === 1) {
            yield {
              type: 'tool_call',
              id: 'call_edit',
              name: 'edit_file',
              args: { path: 'main.tex', newText: 'foo' },
            }
          } else {
            yield { type: 'text', text: 'I understand.' }
          }
        },
      }

      const manager = new AiAssistRunManager({
      assertProjectAccess: async () => {},
        store: fakeStore,
        tools: fakeTools,
        clientFactory: () => fakeClient,
      })

      await startRunForTest(manager, {
        runId: 'test_plan_mode',
        projectId: 'p1',
        userId: 'u1',
        transcript: [{ role: 'user', text: 'plan work' }],
        providerSettings: { type: 'anthropic' },
        mode: 'plan',
      })

      expect(toolExecuted).to.be.false
      const names = capturedTools.map(t => t.name)
      expect(names).to.include('read_file')
      expect(names).to.include('present_plan')
      expect(names).to.include('edit_file')

      const finishedCall = capturedEvents.find(
        e => e.type === 'toolCallFinished' && e.id === 'call_edit'
      )
      expect(finishedCall).to.exist
      expect(finishedCall.result.status).to.equal('denied')
    })

    it('handles present_plan approval: switches mode and emits modeChanged', async () => {
      const fakeTools = {
        getToolSpecs: () => [{ name: 'read_file' }, { name: 'edit_file' }],
        execute: async () => ({ status: 'applied' }),
      }
      const fakeStore = createMockStore()
      const capturedEvents = []
      fakeStore.appendEvent = async (runId, event) => {
        capturedEvents.push(event)
      }

      let turn = 0
      const fakeClient = {
        streamChat: async function* () {
          turn++
          if (turn === 1) {
            yield {
              type: 'tool_call',
              id: 'call_plan',
              name: 'present_plan',
              args: { plan: 'Step 1: edit main.tex' },
            }
          } else {
            yield { type: 'text', text: 'Executing plan.' }
          }
        },
      }

      const manager = new AiAssistRunManager({
      assertProjectAccess: async () => {},
        store: fakeStore,
        tools: fakeTools,
        clientFactory: () => fakeClient,
      })

      const runPromise = startRunForTest(manager, {
        runId: 'test_present_plan',
        projectId: 'p1',
        userId: 'u1',
        transcript: [{ role: 'user', text: 'make a plan' }],
        providerSettings: { type: 'anthropic' },
        mode: 'plan',
      })

      // Wait for awaitingApproval event
      await new Promise(resolve => setTimeout(resolve, 50))
      await approveFor(manager, 'test_present_plan', {
        accepted: true,
        nextMode: 'acceptEdits',
      })
      await runPromise

      const modeChangedEvent = capturedEvents.find(
        e => e.type === 'modeChanged'
      )
      expect(modeChangedEvent).to.exist
      expect(modeChangedEvent.mode).to.equal('acceptEdits')
      expect(modeChangedEvent.source).to.equal('planApproval')
    })
  })

  describe('version labels', function () {
    const EDIT = { path: 'main.tex', oldText: 'a', newText: 'b' }
    const edit = id => ({ type: 'tool_call', id, name: 'edit_file', args: EDIT })

    /** One list of tool calls per model request, then a closing answer. */
    function run(steps, extra = {}) {
      let step = 0
      mockClient.streamChat.callsFake(async function* () {
        const calls = steps[step++]
        if (calls) yield* calls
        else yield { type: 'text', text: 'Done.' }
      })
      return startRunForTest(manager, {
        runId: 'run-label',
        chatId: 'chat_test',
        projectId: 'p1',
        userId: 'u1',
        mode: 'acceptEdits',
        transcript: [{ id: 'm1', role: 'user', content: 'go' }],
        providerSettings: { type: 'openai', apiKey: 'k', model: 'gpt-4o' },
        ...extra,
      })
    }

    const answer = async decision => {
      await vi.waitFor(() => expect(manager.activeRuns.get('run-label')?.approvalResolver.pendingId).to.exist)
      await approveFor(manager, 'run-label', decision)
    }
    const edits = () => mockTools.execute.args.filter(([name]) => name === 'edit_file').length

    beforeEach(function () {
      mockTools.execute.resolves({ status: 'applied' })
    })

    afterEach(function () {
    })

    it('makes one label for several edits in one message, before the first', async function () {
      let editsWhenLabelled
      labelBeforeChange.callsFake(async () => {
        await new Promise(resolve => setImmediate(resolve))
        editsWhenLabelled = edits()
      })
      await run([[edit('e1')], [edit('e2')]])
      expect(edits()).to.equal(2)
      expect(editsWhenLabelled).to.equal(0)
      expect(labelBeforeChange.calledOnce).to.be.true
      expect(labelBeforeChange.firstCall.args[0]).to.include({
        projectId: 'p1', userId: 'u1', kind: 'ai-edit',
      })
    })

    it('makes a new label for a queued message', async function () {
      const queueing = (async function* () {
        yield edit('e1')
        await manager.queueMessage('run-label', { id: 'm2', text: 'more' })
      })()
      await run([queueing, [edit('e2')]])
      expect(edits()).to.equal(2)
      expect(labelBeforeChange.calledTwice).to.be.true
    })

    it('labels an approved edit, and not a declined one', async function () {
      let running = run([[edit('e1')]], { mode: 'manual' })
      await answer({ accepted: false })
      await running
      expect(labelBeforeChange.called).to.be.false

      running = run([[edit('e2')]], { mode: 'manual' })
      await answer({ accepted: true })
      await running
      expect(edits()).to.equal(1)
      expect(labelBeforeChange.calledOnce).to.be.true
    })

    it('labels an approved compile-log fix, which has no chat', async function () {
      const running = run([[edit('e1')]], { source: 'suggest-fix', chatId: null, mode: 'manual' })
      await answer({ accepted: true })
      await running
      expect(edits()).to.equal(1)
      expect(labelBeforeChange.calledOnce).to.be.true
    })

    it('labels a tracked change, which also changes the text', async function () {
      const originalCollaboration = Settings.enableCollaboration
      Settings.enableCollaboration = true
      mockTools.checkReview = sinon.stub().resolves({ status: 'ok', ...EDIT })
      try {
        await run([[{ type: 'tool_call', id: 'r1', name: 'add_review', args: EDIT }]])
      } finally {
        Settings.enableCollaboration = originalCollaboration
      }
      expect(labelBeforeChange.calledOnce).to.be.true
      expect(labelBeforeChange.calledBefore(mockTools.execute)).to.be.true
    })

    it('makes no label when nothing is changed', async function () {
      await run([[{ type: 'tool_call', id: 'r1', name: 'read_file', args: { path: 'main.tex' } }]])
      await run([[edit('e1')]], { mode: 'plan' })
      expect(labelBeforeChange.called).to.be.false
    })

    it('still edits when labelling fails', async function () {
      const { url } = Settings.apis.project_history
      // Nothing listens here, so the real helper fails
      Settings.apis.project_history.url = 'http://127.0.0.1:1'
      manager.labelBeforeChange = sinon.spy(realLabelBeforeChange)
      try {
        await run([[edit('e1')], [edit('e2')]])
      } finally {
        Settings.apis.project_history.url = url
      }
      expect(edits()).to.equal(2)
      // Not tried again in the same message
      expect(manager.labelBeforeChange.calledOnce).to.be.true
    })

    it('does not write when stopped while waiting for the label', async function () {
      labelBeforeChange.returns(new Promise(() => {}))
      const running = run([[edit('e1')]])
      await vi.waitFor(() => expect(labelBeforeChange.calledOnce).to.be.true)
      await manager.stopRun('run-label')
      await running
      expect(edits()).to.equal(0)
      expect(mockStore.updateStatus.calledWith('run-label', 'stopped')).to.be.true
    })
  })

  describe('messages sent while the run is going', function () {
    it('injects a queued message at the next request and announces it', async function () {
      let turn = 0
      const sentMessages = []
      mockClient.streamChat.callsFake(async function* (opts) {
        turn++
        sentMessages.push(opts.messages.map(m => m.content))
        if (turn === 1) {
          yield {
            type: 'tool_call',
            id: 'r1',
            name: 'read_file',
            args: { path: 'main.tex' },
          }
          // Sent while this turn was still streaming.
          await manager.queueMessage('run-queue', {
            id: 'q1',
            text: 'also check the bibliography',
            contextText: '<project-context turn="2"/>',
          })
        } else {
          yield { type: 'text', text: 'Checked both.' }
        }
      })

      await startRunForTest(manager, {
        runId: 'run-queue',
        projectId: 'p1',
        userId: 'u1',
        transcript: [{ role: 'user', content: 'check the preamble' }],
        providerSettings: { type: 'openai', apiKey: 'k', model: 'gpt-4o' },
      })

      // The second request carries it, assembled envelope-first like a stored
      // turn, with the note that it came in while the model was working.
      expect(sentMessages[1]).to.include(
        `<project-context turn="2"/>\n\nalso check the bibliography\n\n${SENT_DURING_RUN_NOTE}`
      )
      // As the last message: appended after the tool result, nothing moved
      expect(sentMessages[1].at(-1)).to.include('also check the bibliography')
      expect(
        mockStore.appendEvent.calledWith(
          'run-queue',
          sinon.match({
            type: 'userMessage',
            id: 'q1',
            text: 'also check the bibliography',
            contextText: '<project-context turn="2"/>',
          })
        )
      ).to.be.true
    })

    it('injects queued message with images into model request and emits userMessage with images', async function () {
      let turn = 0
      const sentMessages = []
      const sampleImages = [
        {
          mediaType: 'image/png',
          data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
        },
      ]
      mockClient.streamChat.callsFake(async function* (opts) {
        turn++
        sentMessages.push(opts.messages.map(m => ({ ...m })))
        if (turn === 1) {
          yield {
            type: 'tool_call',
            id: 'r1',
            name: 'read_file',
            args: { path: 'main.tex' },
          }
          await manager.queueMessage('run-queue-images', {
            id: 'q_img',
            text: 'check this diagram',
            contextText: '<project-context turn="2"/>',
            images: sampleImages,
          })
        } else {
          yield { type: 'text', text: 'Diagram checked.' }
        }
      })

      await startRunForTest(manager, {
        runId: 'run-queue-images',
        projectId: 'p1',
        userId: 'u1',
        transcript: [{ role: 'user', content: 'check main' }],
        providerSettings: { type: 'openai', apiKey: 'k', model: 'gpt-4o' },
      })

      const injectedMessage = sentMessages[1].find(
        m => m.content && m.content.includes('check this diagram')
      )
      expect(injectedMessage).to.exist
      expect(injectedMessage.role).to.equal('user')
      expect(injectedMessage.images).to.deep.equal(sampleImages)

      expect(
        mockStore.appendEvent.calledWith(
          'run-queue-images',
          sinon.match({
            type: 'userMessage',
            id: 'q_img',
            text: 'check this diagram',
            contextText: '<project-context turn="2"/>',
            images: sampleImages,
          })
        )
      ).to.be.true
    })

    it('keeps the run going when a message lands as the model finishes', async function () {
      let turn = 0
      mockClient.streamChat.callsFake(async function* () {
        turn++
        if (turn === 1) {
          yield { type: 'text', text: 'Done.' }
          await manager.queueMessage('run-late', {
            id: 'q1',
            text: 'one more thing',
          })
        } else {
          yield { type: 'text', text: 'And that too.' }
        }
      })

      await startRunForTest(manager, {
        runId: 'run-late',
        projectId: 'p1',
        userId: 'u1',
        transcript: [{ role: 'user', content: 'go' }],
        providerSettings: { type: 'openai', apiKey: 'k', model: 'gpt-4o' },
      })

      expect(mockClient.streamChat.callCount).to.equal(2)
      // One run, so exactly one terminal event.
      expect(
        mockStore.appendEvent
          .getCalls()
          .filter(c => c.args[1]?.type === 'turnFinished')
      ).to.have.lengthOf(1)
    })

    it('clears the decline block so a new instruction can edit again', async function () {
      let turn = 0
      mockClient.streamChat.callsFake(async function* () {
        turn++
        if (turn === 1) {
          yield {
            type: 'tool_call',
            id: 'e1',
            name: 'edit_file',
            args: { path: 'main.tex', oldText: 'a', newText: 'b' },
          }
        } else if (turn === 2) {
          await manager.queueMessage('run-unblock', {
            id: 'q1',
            text: 'try this instead',
          })
          yield { type: 'text', text: 'Understood.' }
        } else if (turn === 3) {
          yield {
            type: 'tool_call',
            id: 'e2',
            name: 'edit_file',
            args: { path: 'main.tex', oldText: 'a', newText: 'c' },
          }
        } else {
          yield { type: 'text', text: 'Applied.' }
        }
      })

      const runPromise = startRunForTest(manager, {
        runId: 'run-unblock',
        projectId: 'p1',
        userId: 'u1',
        transcript: [{ role: 'user', content: 'edit it' }],
        providerSettings: { type: 'openai', apiKey: 'k', model: 'gpt-4o' },
        mode: 'acceptEdits',
      })
      await new Promise(r => setTimeout(r, 10))
      await runPromise

      // The second edit was not refused as "declined earlier in this turn".
      const secondEdit = mockStore.appendEvent
        .getCalls()
        .find(
          c => c.args[1]?.type === 'toolCallFinished' && c.args[1]?.id === 'e2'
        )
      expect(secondEdit?.args[1]?.result?.status).to.not.equal('rejected')
    })

    it('stores the run so the next run resends the bytes this one sent', async function () {
      const transcript = [
        {
          id: 'u0',
          role: 'user',
          text: 'fix the preamble',
          contextText: '<project-context turn="1"/>',
        },
      ]
      const requests = []
      let turn = 0
      mockClient.streamChat.callsFake(async function* (opts) {
        turn++
        requests.push(JSON.parse(JSON.stringify(opts.messages)))
        if (turn === 1) {
          yield { type: 'text', text: 'Reading both.' }
          yield {
            type: 'tool_call',
            id: 'r1',
            name: 'read_file',
            args: { path: 'main.tex' },
          }
          yield {
            type: 'tool_call',
            id: 'r2',
            name: 'read_file',
            args: { path: 'refs.bib' },
          }
        } else if (turn === 2) {
          // Calls and no text, straight after the previous request's calls
          yield {
            type: 'tool_call',
            id: 's1',
            name: 'search_text',
            args: { query: 'title' },
          }
          await manager.queueMessage('run-roundtrip', {
            id: 'q1',
            text: 'also the date',
            contextText: '<project-context turn="2"/>',
          })
        } else if (turn === 3) {
          yield { type: 'text', text: 'Both now.' }
          yield {
            type: 'tool_call',
            id: 'r3',
            name: 'read_file',
            args: { path: 'main.tex', from: 1 },
          }
        } else {
          yield { type: 'text', text: 'Done: title and date.' }
        }
      })

      await startRunForTest(manager, {
        runId: 'run-roundtrip',
        projectId: 'p1',
        userId: 'u1',
        transcript,
        providerSettings: { type: 'anthropic', apiKey: 'k', model: 'claude' },
      })

      // What the panel stores, from the events as they reach it, by its own
      // reducer
      let state = emptyAgentState(transcript)
      for (const call of mockStore.appendEvent.getCalls()) {
        state = reduceAgentEvent(
          state,
          JSON.parse(JSON.stringify(call.args[1]))
        )
      }
      const rebuilt = toAgentMessages(state.transcript)

      // Tool calls compared by what reaches the provider: id, name, args
      const wireShape = messages =>
        JSON.stringify(
          messages.map(({ toolCalls, ...message }) =>
            toolCalls
              ? {
                  ...message,
                  toolCalls: toolCalls.map(({ id, name, args }) => ({
                    id,
                    name,
                    args,
                  })),
                }
              : message
          )
        )
      const lastRequest = requests.at(-1)
      expect(lastRequest.map(m => m.role)).to.deep.equal([
        'user',
        'assistant',
        'tool',
        'tool',
        'assistant',
        'tool',
        'user',
        'assistant',
        'tool',
      ])
      expect(wireShape(rebuilt.slice(0, lastRequest.length))).to.equal(
        wireShape(lastRequest)
      )
      expect(rebuilt.slice(lastRequest.length)).to.deep.equal([
        { role: 'assistant', content: 'Done: title and date.' },
      ])
    })

    it('lets a waiting message take the reply instead of nudging an empty one', async function () {
      let turn = 0
      const requests = []
      mockClient.streamChat.callsFake(async function* (opts) {
        turn++
        requests.push(opts.messages.map(m => m.content))
        if (turn === 1) {
          yield {
            type: 'tool_call',
            id: 'r1',
            name: 'read_file',
            args: { path: 'main.tex' },
          }
        } else if (turn === 2) {
          // Ends with nothing to say, as a message comes in
          await manager.queueMessage('run-no-nudge', {
            id: 'q1',
            text: 'what did you find?',
          })
        } else {
          yield { type: 'text', text: 'The preamble loads graphicx twice.' }
        }
      })

      await startRunForTest(manager, {
        runId: 'run-no-nudge',
        projectId: 'p1',
        userId: 'u1',
        transcript: [{ role: 'user', content: 'check the preamble' }],
        providerSettings: { type: 'openai', apiKey: 'k', model: 'gpt-4o' },
      })

      expect(requests).to.have.length(3)
      expect(requests[2].at(-1)).to.include('what did you find?')
      expect(requests[2].some(c => c === FINAL_REPLY_NUDGE)).to.be.false
    })

    it('turns a message away once the run has looked at its queue for the last time', async function () {
      let lateAnswer = null
      mockStore.appendEvent.callsFake(async (runId, event) => {
        if (event.type === 'turnFinished') {
          lateAnswer = await manager.queueMessage(runId, {
            id: 'q-late',
            text: 'one more',
          })
        }
        return 1
      })
      mockClient.streamChat.callsFake(async function* () {
        yield { type: 'text', text: 'Done.' }
      })

      await startRunForTest(manager, {
        runId: 'run-closing',
        projectId: 'p1',
        userId: 'u1',
        transcript: [{ role: 'user', content: 'go' }],
        providerSettings: { type: 'openai', apiKey: 'k', model: 'gpt-4o' },
      })

      expect(lateAnswer).to.equal(false)
      expect(mockClient.streamChat.callCount).to.equal(1)
    })

    it('turns messages away once the run is stopped', async function () {
      let answer = null
      mockClient.streamChat.callsFake(async function* () {
        await manager.stopLocalRun('run-stopping')
        answer = await manager.queueMessage('run-stopping', {
          id: 'q1',
          text: 'hello?',
        })
        yield { type: 'text', text: 'never read' }
      })

      await startRunForTest(manager, {
        runId: 'run-stopping',
        projectId: 'p1',
        userId: 'u1',
        transcript: [{ role: 'user', content: 'go' }],
        providerSettings: { type: 'openai', apiKey: 'k', model: 'gpt-4o' },
      })

      expect(answer).to.equal(false)
    })

    it('lets a message be taken back until the run reads it', async function () {
      let turn = 0
      const requests = []
      const answers = {}
      mockClient.streamChat.callsFake(async function* (opts) {
        turn++
        requests.push(opts.messages.map(m => m.content))
        if (turn === 1) {
          yield {
            type: 'tool_call',
            id: 'r1',
            name: 'read_file',
            args: { path: 'main.tex' },
          }
          await manager.queueMessage('run-take-back', {
            id: 'q1',
            text: 'never mind',
          })
          await manager.queueMessage('run-take-back', {
            id: 'q2',
            text: 'keep this one',
          })
          answers.unread = await manager.unqueueMessage('run-take-back', 'q1')
        } else {
          answers.read = await manager.unqueueMessage('run-take-back', 'q2')
          yield { type: 'text', text: 'Kept.' }
        }
      })

      await startRunForTest(manager, {
        runId: 'run-take-back',
        projectId: 'p1',
        userId: 'u1',
        transcript: [{ role: 'user', content: 'go' }],
        providerSettings: { type: 'openai', apiKey: 'k', model: 'gpt-4o' },
      })

      expect(answers).to.deep.equal({ unread: true, read: false })
      expect(requests[1].some(c => c.includes('never mind'))).to.be.false
      expect(requests[1].some(c => c.includes('keep this one'))).to.be.true
      const announced = mockStore.appendEvent
        .getCalls()
        .filter(c => c.args[1]?.type === 'userMessage')
        .map(c => c.args[1].id)
      expect(announced).to.deep.equal(['q2'])
    })

    it('rebuilds an entry stored before calls recorded their request as one message', function () {
      const read = (id, content) => ({
        id,
        name: 'read_file',
        args: { path: id },
        result: { content },
      })
      const entry = {
        id: 'a1',
        role: 'assistant',
        text: 'Looked.',
        toolCalls: [read('c1', 'x'), read('c2', 'y')],
        blocks: [
          { type: 'tool_call', call: read('c1', 'x') },
          { type: 'text', text: 'Looked.' },
          { type: 'tool_call', call: read('c2', 'y') },
        ],
      }

      const messages = toAgentMessages([{ role: 'user', text: 'go' }, entry])

      expect(messages.map(m => m.role)).to.deep.equal([
        'user',
        'assistant',
        'tool',
        'tool',
      ])
      expect(messages[1].content).to.equal('Looked.')
      expect(messages[1].toolCalls.map(c => c.id)).to.deep.equal(['c1', 'c2'])
    })

    it('splits requests that made calls without writing anything', function () {
      const read = (id, step) => ({
        id,
        name: 'read_file',
        args: { path: id },
        result: { content: id },
        step,
      })
      const calls = [read('c1', 1), read('c2', 2), read('c3', 2)]
      const entry = {
        id: 'a1',
        role: 'assistant',
        text: 'Done.',
        toolCalls: calls,
        blocks: [
          ...calls.map(call => ({ type: 'tool_call', call })),
          { type: 'thinking', thinking: 'all read' },
          { type: 'text', text: 'Done.' },
        ],
      }

      const messages = toAgentMessages([{ role: 'user', text: 'go' }, entry])

      expect(messages.map(m => m.role)).to.deep.equal([
        'user',
        'assistant',
        'tool',
        'assistant',
        'tool',
        'tool',
        'assistant',
      ])
      expect(messages[1].toolCalls.map(c => c.id)).to.deep.equal(['c1'])
      expect(messages[3].toolCalls.map(c => c.id)).to.deep.equal(['c2', 'c3'])
      expect(messages[6]).to.deep.equal({ role: 'assistant', content: 'Done.' })
    })
  })

  describe('sending a queued message now', function () {
    describe('sendQueuedNow and the control channel', function () {
      it('returns false for a message the run does not hold', async function () {
        const interruptStep = sinon.stub()
        manager.activeRuns.set('run-s1', {
          queuedMessages: [{ id: 'q1' }],
          interruptStep,
        })
        expect(await manager.sendQueuedNow('run-s1', 'zz')).to.be.false
        expect(interruptStep.called).to.be.false
      })

      it('returns true for a held message and interrupts the step', async function () {
        const interruptStep = sinon.stub()
        manager.activeRuns.set('run-s2', {
          queuedMessages: [{ id: 'q1' }],
          interruptStep,
        })
        expect(await manager.sendQueuedNow('run-s2', 'q1')).to.be.true
        expect(interruptStep.calledOnce).to.be.true
      })

      it('publishes sendNow and returns null when another instance owns the run', async function () {
        const publish = sinon.stub().resolves()
        manager.attachControl({ publish })
        expect(await manager.sendQueuedNow('run-s3', 'q1')).to.be.null
        expect(publish.calledWith('run-s3', { action: 'sendNow', id: 'q1' }))
          .to.be.true
      })

      it('returns false with no run and no control channel', async function () {
        expect(await manager.sendQueuedNow('run-s4', 'q1')).to.be.false
      })

      it('onCommand sendNow interrupts the step for a held message', function () {
        const interruptStep = sinon.stub()
        manager.activeRuns.set('run-s5', {
          queuedMessages: [{ id: 'q1' }],
          interruptStep,
        })
        manager.onCommand({ runId: 'run-s5', action: 'sendNow', id: 'other' })
        expect(interruptStep.called).to.be.false
        manager.onCommand({ runId: 'run-s5', action: 'sendNow', id: 'q1' })
        expect(interruptStep.calledOnce).to.be.true
      })
    })

    it('cuts the streaming reply short and carries on with the queued message', async function () {
      const requests = []
      let answer
      let signalAbortedAtCut
      mockClient.streamChat.callsFake(async function* (opts) {
        requests.push([...opts.messages])
        if (requests.length === 1) {
          yield { type: 'text', text: 'Looking at ' }
          yield { type: 'text', text: 'the preamble' }
          await manager.queueMessage('run-now', {
            id: 'q1',
            text: 'check the bibliography instead',
          })
          answer = await manager.sendQueuedNow('run-now', 'q1')
          // The request is cut: its signal aborts and the stream ends
          await new Promise(resolve => {
            if (opts.signal.aborted) return resolve()
            opts.signal.addEventListener('abort', resolve, { once: true })
          })
          signalAbortedAtCut = opts.signal.aborted
        } else {
          yield { type: 'text', text: 'Bibliography checked.' }
        }
      })

      await startRunForTest(manager, {
        runId: 'run-now',
        projectId: 'p1',
        userId: 'u1',
        transcript: [{ role: 'user', content: 'check the preamble' }],
        providerSettings: { type: 'openai', apiKey: 'k', model: 'gpt-4o' },
      })

      expect(answer).to.be.true
      expect(signalAbortedAtCut).to.be.true
      expect(mockClient.streamChat.callCount).to.equal(2)

      // The partial reply stays as an assistant message, then the queued
      // message follows it at the top of the next request
      const second = requests[1]
      expect(second.slice(-2)[0]).to.deep.equal({
        role: 'assistant',
        content: 'Looking at the preamble',
      })
      expect(second.at(-1).role).to.equal('user')
      expect(second.at(-1).content).to.include('check the bibliography instead')

      expect(
        mockStore.appendEvent.calledWith(
          'run-now',
          sinon.match({
            type: 'userMessage',
            id: 'q1',
            text: 'check the bibliography instead',
          })
        )
      ).to.be.true

      // The run was not stopped or aborted: it finished normally
      const statuses = mockStore.updateStatus
        .getCalls()
        .map(c => c.args[1])
      expect(statuses).to.include('done')
      expect(statuses).to.not.include('stopped')
      expect(statuses).to.not.include('interrupted')
      expect(statuses).to.not.include('error')
    })

    it('does nothing when nothing is queued', async function () {
      let answer
      let abortedAfterCall
      mockClient.streamChat.callsFake(async function* (opts) {
        yield { type: 'text', text: 'Hello.' }
        answer = await manager.sendQueuedNow('run-empty', 'q1')
        abortedAfterCall = opts.signal.aborted
        yield { type: 'text', text: ' Done.' }
      })

      await startRunForTest(manager, {
        runId: 'run-empty',
        projectId: 'p1',
        userId: 'u1',
        transcript: [{ role: 'user', content: 'hi' }],
        providerSettings: { type: 'openai', apiKey: 'k', model: 'gpt-4o' },
      })

      expect(answer).to.be.false
      expect(abortedAfterCall).to.be.false
      expect(mockClient.streamChat.callCount).to.equal(1)
      expect(
        mockStore.appendEvent.calledWith(
          'run-empty',
          sinon.match({ type: 'userMessage' })
        )
      ).to.be.false
    })

    it('waits for the tool calls to finish when no reply is streaming', async function () {
      const requests = []
      let answer
      mockTools.execute.callsFake(async () => {
        await manager.queueMessage('run-busy', { id: 'q1', text: 'and then this' })
        answer = await manager.sendQueuedNow('run-busy', 'q1')
        return { content: 'file content' }
      })
      mockClient.streamChat.callsFake(async function* (opts) {
        requests.push([...opts.messages])
        if (requests.length === 1) {
          yield {
            type: 'tool_call',
            id: 'r1',
            name: 'read_file',
            args: { path: 'main.tex' },
          }
        } else {
          yield { type: 'text', text: 'Read it.' }
        }
      })

      await startRunForTest(manager, {
        runId: 'run-busy',
        projectId: 'p1',
        userId: 'u1',
        transcript: [{ role: 'user', content: 'read it' }],
        providerSettings: { type: 'openai', apiKey: 'k', model: 'gpt-4o' },
      })

      expect(answer).to.be.true
      expect(mockClient.streamChat.callCount).to.equal(2)
      // The tool result is kept, and nothing was cut short: the queued
      // message comes after it, not after a partial assistant message
      expect(requests[1].at(-2).role).to.equal('tool')
      expect(requests[1].at(-1).role).to.equal('user')
      expect(requests[1].at(-1).content).to.include('and then this')
    })
  })

  describe('failure accounting', function () {
    const start = (runId, extra = {}) =>
      startRunForTest(manager, {
        runId,
        projectId: 'p1',
        userId: 'u1',
        transcript: [{ role: 'user', content: 'go' }],
        providerSettings: { type: 'openai', apiKey: 'k', model: 'gpt-4o' },
        ...extra,
      })

    it('refuses a further edit after a decline without asking again or ending the run', async function () {
      let turn = 0
      mockClient.streamChat.callsFake(async function* () {
        turn++
        if (turn === 1) {
          yield {
            type: 'tool_call',
            id: 'e1',
            name: 'edit_file',
            args: { path: 'main.tex', oldText: 'a', newText: 'b' },
          }
        } else if (turn === 2) {
          yield {
            type: 'tool_call',
            id: 'e2',
            name: 'edit_file',
            args: { path: 'main.tex', oldText: 'a', newText: 'c' },
          }
        } else {
          yield { type: 'text', text: 'I will leave it as it is.' }
        }
      })

      const runPromise = start('run-blocked')
      await new Promise(r => setTimeout(r, 10))
      await approveFor(manager, 'run-blocked', { accepted: false })
      await runPromise

      expect(mockStore.setPendingApproval.calledOnce).to.be.true
      expect(mockClient.streamChat.callCount).to.equal(3)
      expect(
        mockStore.appendEvent.calledWith(
          'run-blocked',
          sinon.match({
            type: 'toolCallFinished',
            id: 'e2',
            result: sinon.match({ status: 'rejected' }),
          })
        )
      ).to.be.true
      expect(mockTools.execute.calledWith('edit_file')).to.be.false
      expect(mockStore.updateStatus.calledWith('run-blocked', 'done')).to.be
        .true
    })

    it('counts a turn whose calls all failed once, however many calls it made', async function () {
      let turn = 0
      mockClient.streamChat.callsFake(async function* () {
        turn++
        for (let i = 0; i < 3; i++) {
          yield {
            type: 'tool_call',
            id: `r${turn}-${i}`,
            name: 'read_file',
            args: { path: `missing-${turn}-${i}.tex` },
          }
        }
      })
      mockTools.execute.resolves({ error: 'File not found' })

      await start('run-turns')

      expect(mockClient.streamChat.callCount).to.equal(4)
      expect(
        mockStore.appendEvent.calledWith(
          'run-turns',
          sinon.match({ type: 'error', code: 'consecutiveToolFailures' })
        )
      ).to.be.true
      expect(
        mockStore.appendEvent
          .getCalls()
          .filter(c => c.args[1]?.type === 'turnFinished')
      ).to.have.lengthOf(1)
    })

    it('forgets earlier failures once a call changes the project', async function () {
      let turn = 0
      mockClient.streamChat.callsFake(async function* () {
        turn++
        if (turn === 3) {
          yield {
            type: 'tool_call',
            id: `s${turn}`,
            name: 'configure_editor_settings',
            args: { mode: 'vim' },
          }
        } else if (turn <= 5) {
          yield {
            type: 'tool_call',
            id: `r${turn}`,
            name: 'read_file',
            args: { path: 'missing.tex' },
          }
        } else {
          yield { type: 'text', text: 'done' }
        }
      })
      mockTools.execute.callsFake(async name =>
        name === 'configure_editor_settings'
          ? { status: 'applied' }
          : { error: 'File not found' }
      )

      const runPromise = start('run-forget')
      await new Promise(r => setTimeout(r, 20))
      await approveFor(manager, 'run-forget', { accepted: true })
      await runPromise

      expect(mockClient.streamChat.callCount).to.equal(6)
      expect(
        mockStore.appendEvent.calledWith(
          'run-forget',
          sinon.match({ type: 'error' })
        )
      ).to.be.false
    })

    it('does not count get_compile_result with nothing compiled as a failure', async function () {
      let turn = 0
      mockClient.streamChat.callsFake(async function* () {
        turn++
        if (turn <= 3) {
          yield {
            type: 'tool_call',
            id: `g${turn}`,
            name: 'get_compile_result',
            args: {},
          }
        } else {
          yield { type: 'text', text: 'Nothing has been compiled yet.' }
        }
      })
      mockTools.execute.resolves({
        status: 'none',
        message: 'No compile has run in this chat yet.',
      })

      await start('run-none')

      expect(mockClient.streamChat.callCount).to.equal(4)
      expect(
        mockStore.appendEvent.calledWith(
          'run-none',
          sinon.match({ type: 'error' })
        )
      ).to.be.false
    })
  })

  describe('incomplete tool calls', function () {
    const start = runId =>
      startRunForTest(manager, {
        runId,
        projectId: 'p1',
        userId: 'u1',
        transcript: [{ role: 'user', content: 'go' }],
        providerSettings: { type: 'openai', apiKey: 'k', model: 'gpt-4o' },
      })

    it('never runs an edit that was cut off at the output limit', async function () {
      let turn = 0
      const requests = []
      mockClient.streamChat.callsFake(async function* (opts) {
        turn++
        requests.push(JSON.parse(JSON.stringify(opts.messages)))
        if (turn === 1) {
          yield {
            type: 'tool_call',
            id: 'e1',
            name: 'edit_file',
            args: {
              path: 'main.tex',
              matchKind: 'exact',
              crossFile: false,
              oldText: 'a',
              newText: 'half of it',
              _repaired: true,
            },
          }
          yield { type: 'stop', reason: 'max_tokens' }
        } else {
          yield { type: 'text', text: 'ok' }
        }
      })
      mockTools.checkEdit = sinon
        .stub()
        .resolves({ status: 'ok', path: 'main.tex' })

      await start('run-cut')

      expect(mockStore.setPendingApproval.called).to.be.false
      expect(mockTools.checkEdit.called).to.be.false
      expect(mockTools.execute.called).to.be.false
      const assistant = requests[1].find(m => m.role === 'assistant')
      expect(assistant.toolCalls[0].args).to.deep.equal({ path: 'main.tex' })
      const tool = requests[1].find(m => m.role === 'tool')
      expect(tool.content).to.include('cut off at the 4096-token output limit')
    })

    it('never runs a file change whose arguments only parsed after repair', async function () {
      let turn = 0
      mockClient.streamChat.callsFake(async function* () {
        turn++
        if (turn === 1) {
          yield {
            type: 'tool_call',
            id: 'c1',
            name: 'create_file',
            args: { path: 'new.tex', content: 'x', _repaired: true },
          }
        } else {
          yield { type: 'text', text: 'ok' }
        }
      })

      await start('run-repaired')

      expect(mockTools.execute.called).to.be.false
      expect(mockStore.setPendingApproval.called).to.be.false
    })

    it('runs a read whose arguments were repaired, without the marker', async function () {
      let turn = 0
      mockClient.streamChat.callsFake(async function* () {
        turn++
        if (turn === 1) {
          yield {
            type: 'tool_call',
            id: 'r1',
            name: 'read_file',
            args: { path: 'main.tex', _repaired: true },
          }
        } else {
          yield { type: 'text', text: 'ok' }
        }
      })

      await start('run-repaired-read')

      expect(mockTools.execute.calledWith('read_file', { path: 'main.tex' })).to
        .be.true
    })

    it('reports a text reply cut off at the output limit', async function () {
      mockClient.streamChat.callsFake(async function* () {
        yield { type: 'text', text: 'A long answer that' }
        yield { type: 'stop', reason: 'max_tokens' }
      })

      await start('run-cut-text')

      expect(
        mockStore.appendEvent.calledWith(
          'run-cut-text',
          sinon.match({ type: 'error', code: 'outputTruncated' })
        )
      ).to.be.true
      expect(mockStore.updateStatus.calledWith('run-cut-text', 'done')).to.be
        .true
    })
  })

  describe('web tools', function () {
    const start = (runId, extra = {}) =>
      startRunForTest(manager, {
        runId,
        projectId: 'p1',
        userId: 'u1',
        transcript: [
          {
            role: 'user',
            content: 'which siunitx option sets the range word?',
            // The page the model may fetch is one the user named
            text: 'which siunitx option sets the range word? See https://docs.example.org/manual and https://www.docs.example.org/manual/',
          },
        ],
        providerSettings: { type: 'openai', apiKey: 'k', model: 'gpt-4o' },
        ...extra,
      })

    it('offers web_search and web_fetch only to runs with web search settings', async function () {
      const webTools = {
        getToolSpecs: () => [
          {
            name: 'web_search',
            description: 'd',
            parameters: { type: 'object', properties: {} },
          },
        ],
        execute: sinon.stub(),
      }
      const webToolsFactory = sinon.stub().returns(webTools)
      manager = new AiAssistRunManager({
      assertProjectAccess: async () => {},
        store: mockStore,
        tools: mockTools,
        clientFactory: () => mockClient,
        webToolsFactory,
      })
      mockClient.streamChat.callsFake(async function* () {
        yield { type: 'text', text: 'ok' }
      })

      await start('run-no-web')
      const withoutWeb = mockClient.streamChat.firstCall.args[0]
      expect(withoutWeb.tools.map(t => t.name)).not.to.include('web_search')
      expect(withoutWeb.system).not.to.include('# Research')
      expect(webToolsFactory.called).to.be.false

      await start('run-web', {
        webSearchSettings: { type: 'searxng', baseUrl: 'http://searxng:8080' },
      })
      const withWeb = mockClient.streamChat.secondCall.args[0]
      expect(
        webToolsFactory.calledOnceWith({
          type: 'searxng',
          baseUrl: 'http://searxng:8080',
        })
      ).to.be.true
      expect(webToolsFactory.firstCall.args[1]).to.deep.equal({
        userId: 'u1',
        contextWindow: 32768,
        upstreamProvider: { type: 'openai', apiKey: 'k', model: 'gpt-4o' },
      })
      expect(withWeb.tools.map(t => t.name)).to.include('web_search')
      expect(withWeb.system).to.include('# Research')
    })

    it('passes fallbackUpstreamProvider in upstreamProviders when running on a fast model', async function () {
      const webTools = {
        getToolSpecs: () => [{ name: 'web_search', description: 'd', parameters: { type: 'object', properties: {} } }],
        execute: sinon.stub(),
      }
      const webToolsFactory = sinon.stub().returns(webTools)
      manager = new AiAssistRunManager({
        assertProjectAccess: async () => {},
        store: mockStore,
        tools: mockTools,
        clientFactory: () => mockClient,
        webToolsFactory,
      })
      mockClient.streamChat.callsFake(async function* () {
        yield { type: 'text', text: 'ok' }
      })
      const fastProvider = { type: 'openai', baseUrl: 'https://vllm.example.com/v1', apiKey: 'fk', model: 'qwen-fast' }
      const primaryProvider = { type: 'openai', baseUrl: 'https://api.example.com/v1', apiKey: 'pk', model: 'gpt-6-luna' }
      await start('run-max-fast-fallback', {
        providerSettings: fastProvider,
        fallbackUpstreamProvider: primaryProvider,
        webSearchSettings: { type: 'searxng', baseUrl: 'http://searxng:8080' },
      })
      expect(webToolsFactory.firstCall.args[1]).to.deep.equal({
        userId: 'u1',
        contextWindow: 32768,
        upstreamProvider: fastProvider,
        upstreamProviders: [fastProvider, primaryProvider],
      })
    })

    it('enforces the current message search choice across queued turns', async function () {
      const webTools = {
        getToolSpecs: () => ['web_search', 'web_fetch'].map(name => ({
          name, description: 'd', parameters: { type: 'object', properties: {} },
        })),
        execute: sinon.stub().resolves({ results: [{ title: 'Range reference', url: 'https://example.org/manual' }] }),
      }
      manager = new AiAssistRunManager({
        assertProjectAccess: async () => {}, store: mockStore, tools: mockTools,
        clientFactory: () => mockClient, webToolsFactory: () => webTools,
      })
      const requests = []
      mockClient.streamChat.callsFake(async function* (opts) {
        requests.push({ ...opts, messages: structuredClone(opts.messages) })
        if (requests.length === 1) {
          yield { type: 'tool_call', id: 'disabled', name: 'web_search', args: { query: 'first' } }
        } else if (requests.length === 2) {
          await manager.queueMessage('run-search-choice', {
            id: 'next', text: 'search now', webSearchEnabled: true,
          })
          yield { type: 'tool_call', id: 'read', name: 'read_file', args: { path: 'main.tex' } }
        } else if (requests.length === 3) {
          await manager.queueMessage('run-search-choice', {
            id: 'off-again', text: 'Use the source we found.', webSearchEnabled: false,
          })
          yield { type: 'tool_call', id: 'enabled', name: 'web_search', args: { query: 'second' } }
        } else {
          yield { type: 'text', text: 'Done.' }
        }
      })
      await start('run-search-choice', {
        transcript: [
          { role: 'user', content: 'Our document uses siunitx.' },
          { role: 'assistant', content: 'We chose an en dash.' },
          { role: 'user', content: 'Continue.' },
        ],
        webSearchEnabled: false,
        webSearchSettings: { type: 'ollama', apiKey: 'k' },
      })
      for (const request of [requests[0], requests[2], requests[3]]) {
        expect(request.messages[0]).to.deep.equal({ role: 'user', content: 'Our document uses siunitx.' })
        expect(request.messages[1]).to.deep.equal({ role: 'assistant', content: 'We chose an en dash.' })
        expect(request.system).to.equal(requests[0].system)
      }
      const priorSearch = requests[3].messages.find(m => m.role === 'tool' && m.toolCallId === 'enabled')
      expect(priorSearch.content).to.include('Range reference')
      // The tool list is fixed for the run: a message that turns search off is refused at dispatch
      expect(requests[3].tools.map(tool => tool.name)).to.include('web_search')
      expect(requests[0].tools.map(tool => tool.name)).to.include('web_search')
      expect(requests[0].tools.map(tool => tool.name)).to.include('web_fetch')
      expect(requests[2].tools.map(tool => tool.name)).to.include('web_search')
      // Refused for the message, as a plain result: not an error, so not a failing call
      const refused = requests[1].messages.find(m => m.role === 'tool' && m.toolCallId === 'disabled')
      expect(refused.content).to.include('Web search is not available for this message: web search is turned off for it.')
      expect(refused.isError).to.equal(false)
      expect(webTools.execute.calledWith('web_search', { query: 'first' })).to.be.false
      expect(webTools.execute.calledWith('web_search', { query: 'second' })).to.be.true
    })

    it('runs web calls through the web tools, in parallel with project reads', async function () {
      const webTools = {
        getToolSpecs: () => [
          {
            name: 'web_search',
            description: 'd',
            parameters: {
              type: 'object',
              properties: { query: { type: 'string' } },
            },
          },
        ],
        execute: sinon.stub().resolves({
          query: 'siunitx',
          results: [{ title: 'T', url: 'https://ctan.org', snippet: 's' }],
        }),
      }
      manager = new AiAssistRunManager({
      assertProjectAccess: async () => {},
        store: mockStore,
        tools: mockTools,
        clientFactory: () => mockClient,
        webToolsFactory: () => webTools,
      })
      let secondRequest = null
      let turn = 0
      mockClient.streamChat.callsFake(async function* (opts) {
        turn++
        if (turn === 1) {
          yield {
            type: 'tool_call',
            id: 'w1',
            name: 'web_search',
            args: { query: 'siunitx' },
          }
          yield { type: 'tool_call', id: 'g1', name: 'get_packages', args: {} }
        } else {
          secondRequest = opts
          yield { type: 'text', text: 'Use range-phrase.' }
        }
      })

      await start('run-web-call', {
        webSearchSettings: { type: 'ollama', apiKey: 'k' },
      })

      expect(
        webTools.execute.calledOnceWith('web_search', { query: 'siunitx' })
      ).to.be.true
      expect(webTools.execute.firstCall.args[2].source).to.equal('chat')
      expect(webTools.execute.firstCall.args[2].signal).to.be.an.instanceOf(
        AbortSignal
      )
      expect(mockTools.execute.calledWith('web_search')).to.be.false
      expect(mockTools.execute.calledWith('get_packages')).to.be.true
      const toolMessage = secondRequest.messages.find(
        m => m.role === 'tool' && m.name === 'web_search'
      )
      expect(toolMessage.content).to.include('<web_results query="siunitx">')
    })

    it('deduplicates concurrent identical web_fetch calls in the parallel prefetch batch', async function () {
      const webTools = {
        getToolSpecs: () => [
          {
            name: 'web_fetch',
            description: 'd',
            parameters: {
              type: 'object',
              properties: {
                url: { type: 'string' },
                page: { type: 'integer' },
                find: { type: 'string' },
              },
            },
          },
        ],
        execute: sinon.stub().callsFake(async (_name, args) => ({
          source: 1,
          url: args.url,
          page: args.page ?? 1,
          ...(args.find ? { find: args.find, matches: [] } : { content: 'ok' }),
        })),
      }
      manager = new AiAssistRunManager({
        assertProjectAccess: async () => {},
        store: mockStore,
        tools: mockTools,
        clientFactory: () => mockClient,
        webToolsFactory: () => webTools,
      })
      let turn = 0
      mockClient.streamChat.callsFake(async function* () {
        turn++
        if (turn === 1) {
          yield {
            type: 'tool_call',
            id: 'f1',
            name: 'web_fetch',
            args: { url: 'https://example.com/doc', page: 1 },
          }
          yield {
            type: 'tool_call',
            id: 'f2',
            name: 'web_fetch',
            args: { url: 'https://www.example.com/doc/', page: 1 },
          }
          yield {
            type: 'tool_call',
            id: 'f3',
            name: 'web_fetch',
            args: { url: 'https://example.com/doc', page: 2 },
          }
        } else {
          yield { type: 'text', text: 'Done.' }
        }
      })

      await start('run-web-dedup', {
        transcript: [{ role: 'user', text: 'Read https://example.com/doc and https://www.example.com/doc/' }],
        webSearchSettings: { type: 'ollama', apiKey: 'k' },
      })

      // f1 and f2 are identical after URL normalization, while f3 requests page 2
      expect(webTools.execute.callCount).to.equal(2)
    })

    describe('web call budget', function () {
      const NUDGE = `That is ${WEB_CALL_NUDGE} web calls for this request.`
      let webTools
      let sent

      const search = n => ({
        type: 'tool_call',
        id: `w${n}`,
        name: 'web_search',
        args: { query: `query ${n}` },
      })

      beforeEach(function () {
        webTools = {
          getToolSpecs: () => [
            {
              name: 'web_search',
              description: 'd',
              parameters: {
                type: 'object',
                properties: { query: { type: 'string' } },
              },
            },
          ],
          execute: sinon.stub().callsFake(async (name, args) => ({
            query: args.query,
            results: [],
          })),
        }
        manager = new AiAssistRunManager({
      assertProjectAccess: async () => {},
          store: mockStore,
          tools: mockTools,
          clientFactory: () => mockClient,
          webToolsFactory: () => webTools,
        })
        sent = []
      })

      // The tool results the model had seen when it made its last request.
      const webResults = () =>
        sent
          .at(-1)
          .filter(m => m.role === 'tool' && m.name === 'web_search')
          .map(m => m.content)

      it('tells the model once to answer after the web call budget, without counting project tools', async function () {
        let turn = 0
        mockClient.streamChat.callsFake(async function* (opts) {
          turn++
          sent.push(opts.messages.map(m => ({ ...m })))
          if (turn === 1) {
            yield {
              type: 'tool_call',
              id: 'g1',
              name: 'get_packages',
              args: {},
            }
          }
          if (turn <= WEB_CALL_NUDGE + 1) {
            yield search(turn)
          } else {
            yield { type: 'text', text: 'Done.' }
          }
        })

        await start('run-web-budget', {
          webSearchSettings: { type: 'ollama', apiKey: 'k' },
        })

        const results = webResults()
        expect(results).to.have.length(WEB_CALL_NUDGE + 1)
        results.forEach((content, index) => {
          if (index === WEB_CALL_NUDGE - 1) {
            expect(content).to.include(NUDGE)
          } else {
            expect(content).not.to.include(NUDGE)
          }
        })
        expect(webTools.execute.callCount).to.equal(WEB_CALL_NUDGE + 1)
      })

      it('does not count more pages or finds of a document already read', async function () {
        webTools.getToolSpecs = () => [
          {
            name: 'web_fetch',
            description: 'd',
            parameters: {
              type: 'object',
              properties: { url: { type: 'string' } },
            },
          },
        ]
        webTools.execute = sinon.stub().callsFake(async (name, args) => ({
          url: 'https://docs.example.org/manual',
          page: args.page ?? 1,
          totalPages: 20,
          content: 'text',
        }))
        let turn = 0
        mockClient.streamChat.callsFake(async function* (opts) {
          turn++
          sent.push(opts.messages.map(m => ({ ...m })))
          if (turn <= WEB_CALL_NUDGE + 2) {
            yield {
              type: 'tool_call',
              id: `f${turn}`,
              name: 'web_fetch',
              // The first read names the same page with a fragment; the rest page on
              args:
                turn === 1
                  ? { url: 'https://docs.example.org/manual#units' }
                  : turn % 2
                    ? { url: 'https://docs.example.org/manual', page: turn }
                    : { url: 'https://www.docs.example.org/manual/', find: `t${turn}` },
            }
          } else {
            yield { type: 'text', text: 'Done.' }
          }
        })

        await start('run-web-paging', {
          webSearchSettings: { type: 'ollama', apiKey: 'k' },
        })

        const results = sent
          .at(-1)
          .filter(m => m.role === 'tool' && m.name === 'web_fetch')
          .map(m => m.content)
        expect(results).to.have.length(WEB_CALL_NUDGE + 2)
        expect(results.filter(content => content.includes(NUDGE))).to.be.empty
      })

      it('starts the count again for a message queued during the run', async function () {
        let turn = 0
        mockClient.streamChat.callsFake(async function* (opts) {
          turn++
          sent.push(opts.messages.map(m => ({ ...m })))
          if (turn < WEB_CALL_NUDGE) {
            yield search(turn)
            if (turn === WEB_CALL_NUDGE - 1) {
              await manager.queueMessage('run-web-queued', {
                id: 'q1',
                text: 'and the other package?',
                contextText: '<project-context turn="2"/>',
              })
            }
          } else if (turn < 2 * WEB_CALL_NUDGE - 1) {
            yield search(turn)
          } else {
            yield { type: 'text', text: 'Done.' }
          }
        })

        await start('run-web-queued', {
          webSearchSettings: { type: 'ollama', apiKey: 'k' },
        })

        const results = webResults()
        expect(results).to.have.length(2 * WEB_CALL_NUDGE - 2)
        expect(results.filter(content => content.includes(NUDGE))).to.be.empty
      })
    })
  })

  describe('tool results the next run can rebuild', function () {
    const provider = { type: 'anthropic', apiKey: 'k', model: 'claude-x' }

    it('puts a mid-run mode switch on the next tool result, once', async function () {
      mockStore.setMode = sinon.stub().resolves()
      let secondRequest = null
      let callCount = 0
      mockClient.streamChat.callsFake(async function* (opts) {
        callCount++
        if (callCount === 1) {
          yield { type: 'tool_call', id: 'r1', name: 'read_file', args: { path: 'a.tex' } }
          yield { type: 'tool_call', id: 'r2', name: 'read_file', args: { path: 'b.tex' } }
        } else {
          secondRequest = opts
          yield { type: 'text', text: 'done' }
        }
      })
      let switched = false
      mockTools.execute.callsFake(async () => {
        if (!switched) {
          switched = true
          await manager.setMode('run-mode-notice', 'acceptEdits')
        }
        return { content: 'x' }
      })

      await startRunForTest(manager, {
        runId: 'run-mode-notice',
        projectId: 'p1',
        userId: 'u1',
        transcript: [{ role: 'user', content: 'read them' }],
        providerSettings: provider,
      })

      const finished = mockStore.appendEvent.args
        .map(([, event]) => event)
        .filter(event => event.type === 'toolCallFinished')
      const noticed = finished.filter(e => e.result?.notice)
      expect(noticed).to.have.length(1)
      expect(noticed[0].result.notice).to.equal(
        'The user switched to Accept edits mode.'
      )
      const toolMessages = secondRequest.messages.filter(m => m.role === 'tool')
      expect(
        toolMessages.filter(m =>
          m.content.endsWith('The user switched to Accept edits mode.')
        )
      ).to.have.length(1)
    })

    it('rebuilds tool messages exactly as the live run sent them', async function () {
      let secondRequest = null
      let callCount = 0
      mockClient.streamChat.callsFake(async function* (opts) {
        callCount++
        if (callCount === 1) {
          yield { type: 'tool_call', id: 'e1', name: 'read_file', args: { path: 'a.tex' } }
        } else {
          secondRequest = opts
          yield { type: 'text', text: 'done' }
        }
      })
      mockTools.execute.resolves({ status: 'noMatch', message: 'not found' })
      await startRunForTest(manager, {
        runId: 'run-rebuild',
        projectId: 'p1',
        userId: 'u1',
        transcript: [{ role: 'user', content: 'edit' }],
        providerSettings: provider,
      })
      const live = secondRequest.messages.find(m => m.role === 'tool')
      const event = mockStore.appendEvent.args
        .map(([, e]) => e)
        .find(e => e.type === 'toolCallFinished')
      const rebuilt = toAgentMessages([
        { role: 'user', content: 'edit' },
        {
          role: 'assistant',
          text: '',
          toolCalls: [
            {
              id: 'e1',
              name: 'read_file',
              args: {},
              result: event.result,
              isError: event.isError,
            },
          ],
        },
      ]).find(m => m.role === 'tool')
      expect(rebuilt.content).to.equal(live.content)
      expect(rebuilt.isError).to.equal(live.isError)
      expect(live.isError).to.equal(true)
    })

    it('reports a result that carries an error as a failed call, live as well as rebuilt', async function () {
      let callCount = 0
      mockClient.streamChat.callsFake(async function* () {
        callCount++
        if (callCount === 1) {
          yield { type: 'tool_call', id: 'pdf-1', name: 'resolve_pdf_block', args: { page: 1, block: 'B9' } }
        } else {
          yield { type: 'text', text: 'Not found.' }
        }
      })
      mockTools.execute.resolves({ error: 'No block B9 on page 1 of this build.' })
      await startRunForTest(manager, {
        runId: 'run-error-flag',
        projectId: 'p1',
        userId: 'u1',
        transcript: [{ role: 'user', content: 'where is B9' }],
        providerSettings: provider,
      })
      const event = mockStore.appendEvent.args
        .map(([, e]) => e)
        .find(e => e.type === 'toolCallFinished')
      expect(event.isError).to.equal(true)
    })

    it('treats noMatch and ambiguous as failed tool messages', function () {
      expect(toolMessageIsError({ status: 'noMatch' }, false)).to.equal(true)
      expect(toolMessageIsError({ status: 'ambiguous' }, false)).to.equal(true)
      expect(toolMessageIsError({ status: 'denied' }, true)).to.equal(false)
      expect(toolMessageIsError({ error: 'x' }, false)).to.equal(true)
      expect(toolMessageIsError({ content: 'ok' }, false)).to.equal(false)
    })
  })

  describe('prompt prefix', function () {
    const provider = { type: 'anthropic', apiKey: 'k', model: 'claude-x' }
    const startWith = (m, runId, extra = {}) =>
      startRunForTest(m, {
        runId,
        projectId: 'p1',
        userId: 'u1',
        transcript: [{ role: 'user', content: 'hi' }],
        providerSettings: provider,
        ...extra,
      })

    beforeEach(function () {
      mockClient.streamChat.callsFake(async function* () {
        yield { type: 'text', text: 'ok' }
      })
      mockTools.getToolSpecs = () => [
        {
          name: 'read_file',
          description: 'r',
          parameters: { type: 'object', properties: {} },
        },
        {
          name: 'edit_file',
          description: 'e',
          parameters: { type: 'object', properties: {} },
        },
      ]
    })

    it('sends the same system prompt and tools whatever the mode', async function () {
      await startWith(manager, 'run-plan', { mode: 'plan' })
      await startWith(manager, 'run-accept', { mode: 'acceptEdits' })
      const [plan, accept] = mockClient.streamChat.args.map(([a]) => a)
      expect(plan.system).to.equal(accept.system)
      expect(plan.tools).to.deep.equal(accept.tools)
      expect(plan.tools.map(t => t.name)).to.deep.equal([
        'read_file',
        'edit_file',
        'present_plan',
      ])
      expect(plan.cacheHints.systemPrefix).to.equal(plan.system)
    })

    it('keeps the prefix byte-identical across a plan approval and a mode switch mid-run', async function () {
      mockStore.setMode = sinon.stub().resolves()
      let turn = 0
      mockClient.streamChat.callsFake(async function* () {
        turn++
        if (turn === 1) {
          yield {
            type: 'tool_call',
            id: 'p1',
            name: 'present_plan',
            args: { plan: 'Fix the title.' },
          }
        } else if (turn === 2) {
          yield {
            type: 'tool_call',
            id: 'r1',
            name: 'read_file',
            args: { path: 'main.tex' },
          }
          await manager.setMode('run-modes', 'manual')
        } else {
          yield { type: 'text', text: 'Done.' }
        }
      })

      const run = startWith(manager, 'run-modes', { mode: 'plan' })
      await new Promise(resolve => setTimeout(resolve, 20))
      await approveFor(manager, 'run-modes', {
        accepted: true,
        nextMode: 'acceptEdits',
      })
      await run

      const requests = mockClient.streamChat.args.map(([a]) => a)
      expect(requests).to.have.length(3)
      for (const request of requests.slice(1)) {
        expect(request.system).to.equal(requests[0].system)
        expect(JSON.stringify(request.tools)).to.equal(
          JSON.stringify(requests[0].tools)
        )
      }
      // The switches reach the model in the conversation instead
      const results = requests[2].messages.filter(m => m.role === 'tool')
      expect(results[0].content).to.include('Accept edits')
      expect(results[1].content).to.include('switched to Manual mode')
    })

    it('reads AGENTS.md once for the run, so an edit mid-run keeps the cache', async function () {
      let turn = 0
      mockClient.streamChat.callsFake(async function* () {
        turn++
        if (turn === 1) {
          yield {
            type: 'tool_call',
            id: 'r1',
            name: 'read_file',
            args: { path: 'main.tex' },
          }
        } else {
          yield { type: 'text', text: 'Done.' }
        }
      })
      mockTools.getProjectInstructions = sinon
        .stub()
        .onFirstCall()
        .resolves({ path: 'AGENTS.md', text: 'Use British spelling.' })
        .onSecondCall()
        .resolves({ path: 'AGENTS.md', text: 'Edited while running.' })
      const m = new AiAssistRunManager({
      assertProjectAccess: async () => {},
        store: mockStore,
        tools: mockTools,
        clientFactory: () => mockClient,
      })

      await startWith(m, 'run-agents-frozen')

      const [first, second] = mockClient.streamChat.args.map(([a]) => a)
      expect(second.system).to.equal(first.system)
      expect(mockTools.getProjectInstructions.callCount).to.equal(1)
    })

    it('automatically adds AGENTS.md as a second block when present', async function () {
      mockTools.getProjectInstructions = sinon.stub().resolves({
        path: 'AGENTS.md',
        text: 'Use British spelling.',
      })
      const m = new AiAssistRunManager({
      assertProjectAccess: async () => {},
        store: mockStore,
        tools: mockTools,
        clientFactory: () => mockClient,
      })
      await startWith(m, 'run-agents')
      const [request] = mockClient.streamChat.firstCall.args
      expect(request.system).to.include('Use British spelling.')
      expect(request.system.startsWith(request.cacheHints.systemPrefix)).to.be
        .true
      expect(request.cacheHints.systemPrefix).not.to.include('British')
      expect(mockTools.getProjectInstructions.calledWith('p1')).to.be.true
    })

    it('keeps running when AGENTS.md cannot be read', async function () {
      mockTools.getProjectInstructions = sinon.stub().rejects(new Error('boom'))
      const m = new AiAssistRunManager({
      assertProjectAccess: async () => {},
        store: mockStore,
        tools: mockTools,
        clientFactory: () => mockClient,
      })
      await startWith(m, 'run-agents-error')
      const [request] = mockClient.streamChat.firstCall.args
      expect(request.system).not.to.include('# Project instructions')
      expect(mockStore.updateStatus.calledWith('run-agents-error', 'done')).to
        .be.true
    })

    it('rebuilds the next run from the transcript as a prefix of what was sent', async function () {
      const requests = []
      mockClient.streamChat.callsFake(async function* (opts) {
        requests.push(JSON.parse(JSON.stringify(opts.messages)))
        if (requests.length === 1) {
          yield { type: 'text', text: 'Looking.' }
          yield {
            type: 'tool_call',
            id: 'r1',
            name: 'read_file',
            args: { path: 'main.tex' },
          }
        } else if (requests.length === 2) {
          yield { type: 'text', text: 'Reply to first question.' }
        } else {
          yield { type: 'text', text: 'Reply to second question.' }
        }
      })

      const first = [{ id: 'u0', role: 'user', text: 'first question' }]
      await startRunForTest(manager, {
        runId: 'run-seq-1',
        projectId: 'p1',
        userId: 'u1',
        transcript: first,
        providerSettings: provider,
      })

      // The panel's transcript, from the events as they reach it
      let state = emptyAgentState(first)
      for (const call of mockStore.appendEvent.getCalls()) {
        state = reduceAgentEvent(
          state,
          JSON.parse(JSON.stringify(call.args[1]))
        )
      }

      await startRunForTest(manager, {
        runId: 'run-seq-2',
        projectId: 'p1',
        userId: 'u1',
        transcript: [
          ...state.transcript,
          { id: 'u2', role: 'user', text: 'second question' },
        ],
        providerSettings: provider,
      })

      expect(requests).to.have.length(3)
      // Calls compared by what reaches the provider: id, name, args
      const wire = messages =>
        messages.map(({ toolCalls, ...message }) =>
          toolCalls
            ? {
                ...message,
                toolCalls: toolCalls.map(({ id, name, args }) => ({
                  id,
                  name,
                  args,
                })),
              }
            : message
        )
      const sent = requests[1]
      expect(wire(requests[2].slice(0, sent.length))).to.deep.equal(wire(sent))
      expect(requests[2].slice(sent.length)).to.deep.equal([
        { role: 'assistant', content: 'Reply to first question.' },
        { role: 'user', content: 'second question' },
      ])
    })
  })

  describe('rebuilding what a run sent, whatever happened during it', function () {
    const provider = { type: 'anthropic', apiKey: 'k', model: 'claude' }

    // What the panel stores from the run's events, by its own reducer
    const panelTranscript = (initial, store = mockStore) => {
      let state = emptyAgentState(initial)
      for (const call of store.appendEvent.getCalls()) {
        state = reduceAgentEvent(
          state,
          JSON.parse(JSON.stringify(call.args[1]))
        )
      }
      return state.transcript
    }
    const wire = messages =>
      JSON.parse(
        JSON.stringify(
          messages.map(({ toolCalls, ...message }) =>
            toolCalls
              ? {
                  ...message,
                  toolCalls: toolCalls.map(({ id, name, args }) => ({
                    id,
                    name,
                    args,
                  })),
                }
              : message
          )
        )
      )
    const expectPrefix = (rebuilt, sent) => {
      expect(wire(rebuilt.slice(0, sent.length))).to.deep.equal(wire(sent))
    }

    it('keeps the reply nudge in the rebuilt messages', async function () {
      const requests = []
      mockClient.streamChat.callsFake(async function* (opts) {
        requests.push(JSON.parse(JSON.stringify(opts.messages)))
        if (requests.length === 1) {
          yield {
            type: 'tool_call',
            id: 'r1',
            name: 'read_file',
            args: { path: 'main.tex' },
          }
        } else if (requests.length === 3) {
          yield { type: 'text', text: 'Read it.' }
        }
      })
      const first = [{ id: 'u0', role: 'user', text: 'read main' }]
      await startRunForTest(manager, {
        runId: 'run-nudge-rebuild',
        projectId: 'p1',
        userId: 'u1',
        transcript: first,
        providerSettings: provider,
      })

      expect(requests[2].at(-1)).to.deep.equal({
        role: 'user',
        content: FINAL_REPLY_NUDGE,
      })
      const rebuilt = toAgentMessages(panelTranscript(first))
      expectPrefix(rebuilt, requests[2])
      expect(rebuilt.slice(requests[2].length)).to.deep.equal([
        { role: 'assistant', content: 'Read it.' },
      ])
    })

    it('stores a tool call written as text as the call the run sent', async function () {
      mockTools.getToolSpecs = () => [
        {
          name: 'read_file',
          description: 'Read a file',
          parameters: { type: 'object', properties: { path: { type: 'string' } } },
        },
      ]
      const requests = []
      mockClient.streamChat.callsFake(async function* (opts) {
        requests.push(JSON.parse(JSON.stringify(opts.messages)))
        if (requests.length === 1) {
          yield { type: 'text', text: 'Reading.\n```json\n' }
          yield {
            type: 'text',
            text: '{"name":"read_file","arguments":{"path":"main.tex"}}\n```',
          }
        } else {
          yield { type: 'text', text: 'Done.' }
        }
      })
      const first = [{ id: 'u0', role: 'user', text: 'read main' }]
      await startRunForTest(manager, {
        runId: 'run-rescue-rebuild',
        projectId: 'p1',
        userId: 'u1',
        transcript: first,
        providerSettings: provider,
      })

      const transcript = panelTranscript(first)
      expect(transcript.at(-1).text).to.equal('Reading.Done.')
      expectPrefix(toAgentMessages(transcript), requests[1])
    })

    it('drops the text of a failed attempt the run retried', async function () {
      const clock = sinon.useFakeTimers({ toFake: ['setTimeout'] })
      try {
        const requests = []
        let attempt = 0
        mockClient.streamChat.callsFake(async function* (opts) {
          attempt++
          requests.push(JSON.parse(JSON.stringify(opts.messages)))
          if (attempt === 1) {
            yield { type: 'text', text: 'Half a rep' }
            const err = new Error('connection reset')
            err.status = 502
            throw err
          }
          if (attempt === 2) {
            yield { type: 'text', text: 'Whole reply. ' }
            yield {
              type: 'tool_call',
              id: 'r1',
              name: 'read_file',
              args: { path: 'main.tex' },
            }
          } else {
            yield { type: 'text', text: 'Done.' }
          }
        })
        const first = [{ id: 'u0', role: 'user', text: 'read main' }]
        const run = startRunForTest(manager, {
          runId: 'run-retry-rebuild',
          projectId: 'p1',
          userId: 'u1',
          transcript: first,
          providerSettings: provider,
        })
        for (let i = 0; i < 50; i++) {
          clock.tick(1000)
          await new Promise(resolve => setImmediate(resolve))
        }
        await run

        const transcript = panelTranscript(first)
        expect(transcript.at(-1).text).to.equal('Whole reply. Done.')
        expectPrefix(toAgentMessages(transcript), requests.at(-1))
      } finally {
        clock.restore()
      }
    })

    it('sends nothing for a reply that produced no text', function () {
      expect(
        toAgentMessages([
          { id: 'u0', role: 'user', text: 'one' },
          { id: 'a1', role: 'assistant', text: '', toolCalls: [], blocks: [] },
          { id: 'u2', role: 'user', text: 'two' },
        ])
      ).to.deep.equal([
        { role: 'user', content: 'one' },
        { role: 'user', content: 'two' },
      ])
    })

    it('renders a string result as the run did', function () {
      const [, , tool] = toAgentMessages([
        { id: 'u0', role: 'user', text: 'go' },
        {
          id: 'a1',
          role: 'assistant',
          text: '',
          toolCalls: [
            { id: 'c1', name: 'nope', args: {}, result: 'plain', step: 1 },
          ],
          blocks: [
            {
              type: 'tool_call',
              call: { id: 'c1', name: 'nope', args: {}, result: 'plain' },
            },
          ],
        },
      ])
      expect(tool.content).to.equal(JSON.stringify('plain'))
    })

    it('cuts a rebuilt conversation where the last run had cut it', function () {
      const full = []
      for (let i = 0; i < 6; i++) {
        full.push({ role: 'user', content: `q${i}` })
        full.push({
          role: 'assistant',
          content: '',
          toolCalls: [{ id: `c${i}`, name: 'read_file', args: {} }],
        })
        full.push({
          role: 'tool',
          toolCallId: `c${i}`,
          name: 'read_file',
          content: 'x'.repeat(9000),
        })
      }
      const limits = { contextWindow: 12000, maxOutputTokens: 1000 }
      const budgeted = applyContextBudget({ system: 'S', messages: full, limits })
      const trim = recordContextTrim(null, full, budgeted.messages)
      expect(trim.elided.length + trim.dropped).to.be.greaterThan(0)

      // The next run rebuilds the whole chat with a reply and a turn added
      const next = [
        ...full,
        { role: 'assistant', content: 'reply' },
        { role: 'user', content: 'more' },
      ]
      const rebuilt = applyContextTrim(next, trim)
      expect(rebuilt.trim).to.deep.equal(trim)
      expect(rebuilt.messages).to.deep.equal([
        ...budgeted.messages,
        { role: 'assistant', content: 'reply' },
        { role: 'user', content: 'more' },
      ])
      // and stays under the budget, so it is not trimmed afresh
      const again = applyContextBudget({
        system: 'S',
        messages: rebuilt.messages,
        limits,
      })
      expect(again.messages).to.deep.equal(rebuilt.messages)

      expect(latestContextTrim([{ role: 'user' }, { contextTrim: trim }])).to
        .equal(trim)
      // A conversation the positions no longer fit is left alone
      expect(applyContextTrim(next.slice(3), trim).trim).to.equal(null)
    })
  })

  describe('hydrateTranscript', function () {
    const stored = [
      { id: 'u0', role: 'user', text: 'first' },
      {
        id: 'a1',
        role: 'assistant',
        text: '',
        toolCalls: [
          { id: 'c1', name: 'read_file', args: {}, result: { content: 'full' } },
        ],
      },
      { id: 'u2', role: 'user', text: 'second' },
      {
        id: 'a3',
        role: 'assistant',
        text: '',
        toolCalls: [
          { id: 'c2', name: 'read_file', args: {}, result: { content: 'all' } },
        ],
        blocks: [
          {
            type: 'tool_call',
            call: {
              id: 'c2',
              name: 'read_file',
              args: {},
              result: { content: 'all' },
            },
          },
        ],
      },
    ]

    it('restores results the panel cut down, and turns it dropped', function () {
      const shrunk = { content: 'a', truncated: true, _shrunk: true }
      const panel = [
        { id: 'u2', role: 'user', text: 'second' },
        {
          id: 'a3',
          role: 'assistant',
          text: '',
          toolCalls: [
            { id: 'c2', name: 'read_file', args: {}, result: shrunk },
          ],
          blocks: [
            {
              type: 'tool_call',
              call: { id: 'c2', name: 'read_file', args: {}, result: shrunk },
            },
          ],
        },
        { id: 'u4', role: 'user', text: 'third' },
      ]
      const hydrated = hydrateTranscript(panel, stored)
      expect(hydrated.map(entry => entry.id)).to.deep.equal([
        'u0',
        'a1',
        'u2',
        'a3',
        'u4',
      ])
      expect(hydrated[3].toolCalls[0].result).to.deep.equal({ content: 'all' })
      expect(hydrated[3].blocks[0].call.result).to.deep.equal({
        content: 'all',
      })
    })

    it('leaves a transcript that does not line up with the history alone', function () {
      const panel = [
        { id: 'u2', role: 'user', text: 'something else' },
        { id: 'u4', role: 'user', text: 'third' },
      ]
      expect(hydrateTranscript(panel, stored)).to.deep.equal(panel)
      expect(hydrateTranscript(panel, null)).to.equal(panel)
    })
  })

  describe('checkpoint recording before file changes', function () {
    const provider = { type: 'openai', apiKey: 'k', model: 'gpt-4o' }
    let mockCheckpointStore

    beforeEach(function () {
      mockCheckpointStore = {
        saveCheckpoint: sinon.stub().resolves({}),
        getCheckpoint: sinon.stub().resolves(null),
      }
      manager.checkpointStore = mockCheckpointStore
    })

    for (const mode of ['acceptEdits', 'manual']) {
      for (const toolName of ['edit_file', 'create_file']) {
        it(`blocks ${toolName} in ${mode} when checkpoint storage fails`, async function () {
          mockCheckpointStore.saveCheckpoint.rejects(new Error('disk failure'))
          mockTools._resolveDoc = sinon.stub().resolves(
            toolName === 'create_file' ? null : { _id: 'doc_123', lines: ['a'] }
          )
          let turn = 0
          mockClient.streamChat.callsFake(async function* () {
            if (turn++ === 0) yield {
              type: 'tool_call', id: 'failed-edit', name: toolName,
              args: { path: 'main.tex', oldText: 'a', newText: 'b', content: 'b' },
            }
            else yield { type: 'text', text: 'Unable to edit.' }
          })
          const run = startRunForTest(manager, {
            runId: 'checkpoint-failure', projectId: 'p1', userId: 'u1',
            chatId: 'chat_123', mode, transcript: [{ role: 'user', text: 'edit' }],
            providerSettings: provider,
          })
          if (mode === 'manual') {
            while (!mockStore.setPendingApproval.called) await new Promise(r => setTimeout(r, 5))
            await approveFor(manager, 'checkpoint-failure', { accepted: true })
          }
          await run
          expect(mockCheckpointStore.saveCheckpoint.calledOnce).to.be.true
          expect(mockTools.execute.calledWith(toolName)).to.be.false
          const events = mockStore.appendEvent.args.map(([, event]) => event)
          expect(JSON.stringify(events)).to.include('Cannot save a restorable checkpoint')
        })
      }
    }

    it('records checkpoint before edit_file in acceptEdits mode', async function () {
      let callCount = 0
      mockClient.streamChat.callsFake(async function* () {
        callCount++
        if (callCount === 1) {
          yield {
            type: 'tool_call',
            id: 'e1',
            name: 'edit_file',
            args: { path: 'main.tex', oldText: 'hello', newText: 'world' },
          }
        } else {
          yield { type: 'text', text: 'Done.' }
        }
      })

      mockTools._resolveDoc = sinon.stub().resolves({
        _id: 'doc_123',
        lines: ['hello', 'everyone'],
      })
      mockTools.checkEdit = sinon.stub().resolves({
        status: 'ok',
        path: 'main.tex',
        matchKind: 'exact',
        crossFile: false,
        oldText: 'hello',
        newText: 'world',
      })
      mockTools.execute.resolves({ status: 'applied', path: 'main.tex' })

      await startRunForTest(manager, {
        runId: 'run-chk-1',
        projectId: 'p1',
        userId: 'u1',
        chatId: 'chat_123',
        mode: 'acceptEdits',
        transcript: [{ id: 'u0', role: 'user', text: 'change hello to world' }],
        providerSettings: provider,
      })

      expect(mockCheckpointStore.saveCheckpoint.calledOnce).to.be.true
      const args = mockCheckpointStore.saveCheckpoint.firstCall.args
      expect(args[0]).to.equal('p1')
      expect(args[1]).to.equal('u1')
      expect(args[2]).to.equal('chat_123')
      expect(args[3]).to.equal('u0')
      expect(args[4]).to.deep.equal({
        files: {
          'main.tex': {
            originalContent: 'hello\neveryone',
            docId: 'doc_123',
            isNew: false,
          },
        },
      })
    })

    it('records checkpoint before create_file for a new file', async function () {
      let callCount = 0
      mockClient.streamChat.callsFake(async function* () {
        callCount++
        if (callCount === 1) {
          yield {
            type: 'tool_call',
            id: 'c1',
            name: 'create_file',
            args: { path: 'new.tex', content: '\\section{New}' },
          }
        } else {
          yield { type: 'text', text: 'Created.' }
        }
      })

      mockTools._resolveDoc = sinon.stub().resolves(null)
      mockTools.execute.resolves({ status: 'applied', path: 'new.tex' })

      await startRunForTest(manager, {
        runId: 'run-chk-2',
        projectId: 'p1',
        userId: 'u1',
        chatId: 'chat_123',
        mode: 'acceptEdits',
        transcript: [{ id: 'u_create', role: 'user', text: 'create new.tex' }],
        providerSettings: provider,
      })

      expect(mockCheckpointStore.saveCheckpoint.calledOnce).to.be.true
      const args = mockCheckpointStore.saveCheckpoint.firstCall.args
      expect(args[0]).to.equal('p1')
      expect(args[1]).to.equal('u1')
      expect(args[2]).to.equal('chat_123')
      expect(args[3]).to.equal('u_create')
      expect(args[4]).to.deep.equal({
        files: {
          'new.tex': {
            originalContent: '',
            docId: null,
            isNew: true,
            isPlanned: true,
          },
        },
      })
    })

    it('does not record checkpoint if user declines edit in manual mode', async function () {
      let callCount = 0
      mockClient.streamChat.callsFake(async function* () {
        callCount++
        if (callCount === 1) {
          yield {
            type: 'tool_call',
            id: 'e1',
            name: 'edit_file',
            args: { path: 'main.tex', oldText: 'a', newText: 'b' },
          }
        } else {
          yield { type: 'text', text: 'Declined acknowledged.' }
        }
      })

      mockTools._resolveDoc = sinon.stub().resolves({
        _id: 'doc_123',
        lines: ['a'],
      })
      mockTools.checkEdit = sinon.stub().resolves({
        status: 'ok',
        path: 'main.tex',
        matchKind: 'exact',
        crossFile: false,
        oldText: 'a',
        newText: 'b',
      })

      const runPromise = startRunForTest(manager, {
        runId: 'run-chk-decline',
        projectId: 'p1',
        userId: 'u1',
        chatId: 'chat_123',
        mode: 'manual',
        transcript: [{ id: 'u0', role: 'user', text: 'edit please' }],
        providerSettings: provider,
      })

      await new Promise(r => setTimeout(r, 10))
      await approveFor(manager, 'run-chk-decline', { accepted: false })
      await runPromise

      expect(mockCheckpointStore.saveCheckpoint.called).to.be.false
      expect(mockTools.execute.calledWith('edit_file')).to.be.false
    })

    it('updates activeUserMessageId when queued message arrives', async function () {
      let turn = 0
      mockClient.streamChat.callsFake(async function* () {
        turn++
        if (turn === 1) {
          yield { type: 'text', text: 'first response' }
          await manager.queueMessage('run-chk-queue', {
            id: 'u_queued_42',
            text: 'now change foo to bar',
          })
        } else if (turn === 2) {
          yield {
            type: 'tool_call',
            id: 'e2',
            name: 'edit_file',
            args: { path: 'main.tex', oldText: 'foo', newText: 'bar' },
          }
        } else {
          yield { type: 'text', text: 'done second turn' }
        }
      })

      mockTools._resolveDoc = sinon.stub().resolves({
        _id: 'doc_1',
        lines: ['foo'],
      })
      mockTools.checkEdit = sinon.stub().resolves({
        status: 'ok',
        path: 'main.tex',
        matchKind: 'exact',
        crossFile: false,
        oldText: 'foo',
        newText: 'bar',
      })
      mockTools.execute.resolves({ status: 'applied', path: 'main.tex' })

      const runPromise = startRunForTest(manager, {
        runId: 'run-chk-queue',
        projectId: 'p1',
        userId: 'u1',
        chatId: 'chat_123',
        mode: 'acceptEdits',
        transcript: [{ id: 'u0', role: 'user', text: 'first prompt' }],
        providerSettings: provider,
      })

      // Queue a second message while run is active
      await manager.queueMessage('run-chk-queue', {
        id: 'u_queued_42',
        text: 'now change foo to bar',
      })

      await runPromise

      expect(mockCheckpointStore.saveCheckpoint.calledOnce).to.be.true
      expect(mockCheckpointStore.saveCheckpoint.firstCall.args[3]).to.equal(
        'u_queued_42'
      )
    })

    it('resolves originalContent when entityHandler.getAllDocs returns an object map', async function () {
      let callCount = 0
      mockClient.streamChat.callsFake(async function* () {
        callCount++
        if (callCount === 1) {
          yield {
            type: 'tool_call',
            id: 'e1',
            name: 'edit_file',
            args: { path: '/main.tex', oldText: 'hello', newText: 'world' },
          }
        } else {
          yield { type: 'text', text: 'Done.' }
        }
      })

      delete mockTools._resolveDoc
      mockTools.entityHandler = {
        getAllDocs: sinon.stub().resolves({
          '/main.tex': { _id: 'doc_obj_1', lines: ['hello', 'from map'] },
        }),
      }
      mockTools.checkEdit = sinon.stub().resolves({
        status: 'ok',
        path: 'main.tex',
        matchKind: 'exact',
        crossFile: false,
        oldText: 'hello',
        newText: 'world',
      })
      mockTools.execute.resolves({ status: 'applied', path: 'main.tex' })

      await startRunForTest(manager, {
        runId: 'run-chk-obj',
        projectId: 'p1',
        userId: 'u1',
        chatId: 'chat_123',
        mode: 'acceptEdits',
        transcript: [{ id: 'u0', role: 'user', text: 'edit' }],
        providerSettings: provider,
      })

      expect(mockCheckpointStore.saveCheckpoint.calledOnce).to.be.true
      expect(mockCheckpointStore.saveCheckpoint.firstCall.args[4]).to.deep.equal({
        files: {
          'main.tex': {
            originalContent: 'hello\nfrom map',
            docId: 'doc_obj_1',
            isNew: false,
          },
        },
      })
    })
  })

  describe('slash commands', function () {
    const provider = { type: 'openai', apiKey: 'k', model: 'gpt-4o' }
    const NOTE = SENT_DURING_RUN_NOTE
    const commandBlock = id =>
      `<command name="${id}">\n<instructions>Do it.</instructions>\n</command>`
    // A user turn sent with a command, as the composer stores it
    const commandTurn = (id, words = '') => ({
      id: `u_${id}`,
      role: 'user',
      text: words,
      contextText: '<project-context turn="1"/>',
      command: { id, args: words },
      commandText: commandBlock(id),
    })
    const toolSpec = name => ({
      name,
      description: name,
      parameters: { type: 'object', properties: {} },
    })
    let savedAiAssist

    beforeEach(function () {
      savedAiAssist = Settings.aiAssist
      mockTools.getToolSpecs = () => [
        toolSpec('read_file'),
        toolSpec('edit_file'),
      ]
      mockTools.execute = sinon.stub().resolves({ status: 'applied' })
    })

    afterEach(function () {
      Settings.aiAssist = savedAiAssist
    })

    const finishedCall = (id, store = mockStore) =>
      store.appendEvent.args
        .map(args => args[1])
        .find(e => e.type === 'toolCallFinished' && e.id === id)

    describe('the turn content', function () {
      it('puts the context, then the command block, then the words', function () {
        expect(
          userTurnContent({
            contextText: 'C',
            commandText: 'K',
            text: 'words',
          })
        ).to.equal('C\n\nK\n\nwords')
      })

      it('keeps the command block when the words are empty', function () {
        expect(
          userTurnContent({ contextText: 'C', commandText: 'K', text: '' })
        ).to.equal('C\n\nK')
      })

      it('marks a command turn sent during a run after its words', function () {
        expect(
          userTurnContent({
            contextText: 'C',
            commandText: 'K',
            text: 'w',
            sentDuringRun: true,
          })
        ).to.equal(`C\n\nK\n\nw\n\n${NOTE}`)
      })

      it('renders an entry without a command exactly as before', function () {
        expect(userTurnContent({ contextText: 'C', text: 'words' })).to.equal(
          'C\n\nwords'
        )
        expect(userTurnContent({ contextText: 'C', text: '' })).to.equal(
          'C\n\n'
        )
        expect(userTurnContent({ text: 'words' })).to.equal('words')
        expect(
          userTurnContent({ text: 'w', sentDuringRun: true })
        ).to.equal(`w\n\n${NOTE}`)
      })

      it('rebuilds a stored command turn as the run sent it', function () {
        const [message] = toAgentMessages([commandTurn('fix', 'the table')])
        expect(message).to.deep.equal({
          role: 'user',
          content: `<project-context turn="1"/>\n\n${commandBlock('fix')}\n\nthe table`,
        })
      })

      it('preserves images on user transcript entries in toAgentMessages', function () {
        const transcript = [
          {
            role: 'user',
            text: 'Explain this diagram',
            images: [{ mediaType: 'image/png', data: 'iVBORw0KGgo...' }],
          },
        ]
        const messages = toAgentMessages(transcript)
        expect(messages).to.have.lengthOf(1)
        expect(messages[0].role).to.equal('user')
        expect(messages[0].images).to.deep.equal([
          { mediaType: 'image/png', data: 'iVBORw0KGgo...' },
        ])
      })

      it('does not add images property to user message if entry has no images', function () {
        const transcript = [
          {
            role: 'user',
            text: 'Hello',
          },
        ]
        const messages = toAgentMessages(transcript)
        expect(messages).to.have.lengthOf(1)
        expect(messages[0]).to.not.have.property('images')
      })

      it('preserves each queued message search choice, including false', function () {
        for (const webSearchEnabled of [false, true]) {
          const queued = toQueuedMessage({ text: 'hello', webSearchEnabled })
          expect(queued.webSearchEnabled).to.equal(webSearchEnabled)
          expect(queuedEntry(queued).webSearchEnabled).to.equal(webSearchEnabled)
        }
        expect(toQueuedMessage({ text: 'legacy' })).not.to.have.property('webSearchEnabled')
      })

      it('preserves images on a queued message in toQueuedMessage', function () {
        const queued = toQueuedMessage({
          id: 'q1',
          text: 'explain this screenshot',
          contextText: 'C',
          images: [{ mediaType: 'image/png', data: 'iVBORw0KGgo...' }],
        })
        expect(queued.images).to.deep.equal([
          { mediaType: 'image/png', data: 'iVBORw0KGgo...' },
        ])
      })

      it('keeps the command on a queued message and drops it when unknown', function () {
        const queued = toQueuedMessage({
          id: 'q1',
          text: 'w',
          contextText: 'C',
          commandText: 'K',
          command: { id: 'fix', args: '' },
        })
        expect(queued).to.deep.equal({
          id: 'q1',
          text: 'w',
          contextText: 'C',
          commandText: 'K',
          command: { id: 'fix', args: '' },
          content: `C\n\nK\n\nw\n\n${NOTE}`,
        })

        const plain = toQueuedMessage({
          id: 'q2',
          text: 'w',
          contextText: 'C',
          commandText: 'K',
          command: { id: 'nope' },
        })
        expect(plain).to.not.have.property('command')
        expect(plain).to.not.have.property('commandText')
        expect(plain.content).to.equal(`C\n\nw\n\n${NOTE}`)
      })

      it('queues an old message with the same fields and bytes as before', function () {
        expect(
          toQueuedMessage({ id: 'q3', text: 'w', contextText: 'C' })
        ).to.deep.equal({
          id: 'q3',
          text: 'w',
          contextText: 'C',
          content: `C\n\nw\n\n${NOTE}`,
        })
      })
    })

    describe('scope enforcement', function () {
      it('never prefetches a read denied by command scope', async function () {
        scopeOverride.denyTool = 'search_text'
        try {
          let turn = 0
          mockClient.streamChat.callsFake(async function* () {
            if (++turn === 1) {
              yield { type: 'tool_call', id: 'r1', name: 'read_file', args: { path: 'main.tex' } }
              yield { type: 'tool_call', id: 'r2', name: 'search_text', args: { query: 'secret' } }
            } else {
              yield { type: 'text', text: 'Done.' }
            }
          })
          await startRunForTest(manager, {
            runId: 'run-scope-prefetch', projectId: 'p1', userId: 'u1',
            transcript: [commandTurn('review')], providerSettings: provider,
          })
          expect(mockTools.execute.calledWith('read_file')).to.be.true
          expect(mockTools.execute.calledWith('search_text')).to.be.false
          expect(finishedCall('r2').result.status).to.equal('denied')
        } finally {
          scopeOverride.denyTool = null
        }
      })

      it('refuses an edit in a read command with the scope error, and sends the same tools and prompt', async function () {
        const sent = []
        let turn = 0
        mockClient.streamChat.callsFake(async function* (opts) {
          sent.push({
            tools: opts.tools.map(t => t.name),
            system: opts.system,
            // A copy: the run keeps appending to the same array
            messages: [...opts.messages],
          })
          turn++
          if (turn === 1) {
            yield {
              type: 'tool_call',
              id: 'call_edit',
              name: 'edit_file',
              args: { path: 'main.tex', oldText: 'a', newText: 'b' },
            }
          } else {
            yield { type: 'text', text: 'It would change a sentence.' }
          }
        })

        await startRunForTest(manager, {
          runId: 'run-scope-read',
          projectId: 'p1',
          userId: 'u1',
          transcript: [commandTurn('review', 'the intro')],
          providerSettings: provider,
          // Accept edits would apply this; the command's scope does not
          mode: 'acceptEdits',
        })

        expect(mockTools.execute.calledWith('edit_file')).to.be.false
        const call = finishedCall('call_edit')
        expect(call.isError).to.be.true
        expect(call.result.status).to.equal('denied')
        expect(call.result.error).to.equal(scopeRefusal('review', 'edit_file'))
        expect(call.result.error).to.equal(
          "`edit_file` is outside /review's scope: this command only reads. Report the change instead of making it."
        )
        // The refusal reaches the model as the tool's result
        expect(JSON.stringify(sent[1].messages)).to.include(
          "outside /review's scope"
        )
        // Tool specs and system prompt do not change because of the command
        expect(sent[0].tools).to.deep.equal([
          'read_file',
          'edit_file',
          'present_plan',
        ])
        expect(sent[1].tools).to.deep.equal(sent[0].tools)
        expect(sent[1].system).to.equal(sent[0].system)
      })

      it('lets a read command read the project', async function () {
        let turn = 0
        mockClient.streamChat.callsFake(async function* () {
          turn++
          if (turn === 1) {
            yield {
              type: 'tool_call',
              id: 'call_read',
              name: 'read_file',
              args: { path: 'main.tex' },
            }
          } else {
            yield { type: 'text', text: 'Read it.' }
          }
        })

        await startRunForTest(manager, {
          runId: 'run-scope-read-ok',
          projectId: 'p1',
          userId: 'u1',
          transcript: [commandTurn('explain')],
          providerSettings: provider,
        })

        expect(mockTools.execute.calledWith('read_file')).to.be.true
        expect(finishedCall('call_read').result.status).to.not.equal('denied')
      })

      it('ends the command when a queued plain message is drained', async function () {
        let turn = 0
        mockClient.streamChat.callsFake(async function* () {
          turn++
          if (turn === 1) {
            yield {
              type: 'tool_call',
              id: 'r1',
              name: 'read_file',
              args: { path: 'main.tex' },
            }
            await manager.queueMessage('run-plain-after', {
              id: 'q_plain',
              text: 'now make the change',
              contextText: '<project-context turn="2"/>',
            })
          } else if (turn === 2) {
            yield {
              type: 'tool_call',
              id: 'call_edit',
              name: 'edit_file',
              args: { path: 'main.tex', oldText: 'a', newText: 'b' },
            }
          } else {
            yield { type: 'text', text: 'Changed it.' }
          }
        })

        await startRunForTest(manager, {
          runId: 'run-plain-after',
        chatId: 'chat_test',
          projectId: 'p1',
          userId: 'u1',
          transcript: [commandTurn('review')],
          providerSettings: provider,
          mode: 'acceptEdits',
        })

        expect(mockTools.execute.calledWith('edit_file')).to.be.true
        expect(finishedCall('call_edit').result.status).to.not.equal('denied')
      })

      it('starts the command when a queued command message is drained', async function () {
        const sent = []
        let turn = 0
        mockClient.streamChat.callsFake(async function* (opts) {
          sent.push([...opts.messages])
          turn++
          if (turn === 1) {
            yield {
              type: 'tool_call',
              id: 'r1',
              name: 'read_file',
              args: { path: 'main.tex' },
            }
            await manager.queueMessage('run-command-after', {
              id: 'q_cmd',
              text: 'the abstract',
              contextText: '<project-context turn="2"/>',
              commandText: commandBlock('review'),
              command: { id: 'review', args: 'the abstract' },
            })
          } else if (turn === 2) {
            yield {
              type: 'tool_call',
              id: 'call_edit',
              name: 'edit_file',
              args: { path: 'main.tex', oldText: 'a', newText: 'b' },
            }
          } else {
            yield { type: 'text', text: 'Only reviewed.' }
          }
        })

        await startRunForTest(manager, {
          runId: 'run-command-after',
          projectId: 'p1',
          userId: 'u1',
          transcript: [{ id: 'u0', role: 'user', text: 'hello' }],
          providerSettings: provider,
          mode: 'acceptEdits',
        })

        expect(mockTools.execute.calledWith('edit_file')).to.be.false
        expect(finishedCall('call_edit').result.status).to.equal('denied')
        // The queued turn is stored with its command, and sent with its block
        expect(
          mockStore.appendEvent.calledWith(
            'run-command-after',
            sinon.match({
              type: 'userMessage',
              id: 'q_cmd',
              command: { id: 'review', args: 'the abstract' },
              commandText: commandBlock('review'),
            })
          )
        ).to.be.true
        expect(sent[1].at(-1).content).to.equal(
          `<project-context turn="2"/>\n\n${commandBlock('review')}\n\nthe abstract\n\n${NOTE}`
        )
      })
    })

    describe('system prompt', function () {
      it('sends the same system prompt and tools for a command turn and a plain one', async function () {
        mockClient.streamChat.callsFake(async function* () {
          yield { type: 'text', text: 'ok' }
        })
        await startRunForTest(manager, {
          runId: 'run-plain-turn',
          projectId: 'p1',
          userId: 'u1',
          transcript: [{ role: 'user', text: 'hi' }],
          providerSettings: provider,
        })
        await startRunForTest(manager, {
          runId: 'run-command-turn',
          projectId: 'p1',
          userId: 'u1',
          transcript: [commandTurn('fix', 'the table')],
          providerSettings: provider,
        })
        const [plain, command] = mockClient.streamChat.args.map(([a]) => a)
        expect(command.system).to.equal(plain.system)
        expect(command.tools).to.deep.equal(plain.tools)
        expect(plain.system).to.include('# Slash commands')
      })
    })
  })
})

describe('AiAssistRunManager connector tools', function () {
  const provider = { type: 'anthropic', apiKey: 'k', model: 'claude-x' }
  const spec = name => ({
    name,
    description: name,
    parameters: { type: 'object', properties: {} },
  })
  let savedAiAssist

  beforeEach(function () {
    savedAiAssist = Settings.aiAssist
    Settings.aiAssist = { ...(savedAiAssist || {}), enabled: true }
  })

  afterEach(function () {
    Settings.aiAssist = savedAiAssist
  })

  function storeStub() {
    return {
      createRun: sinon.stub().resolves(),
      appendEvent: sinon.stub().resolves(1),
      updateStatus: sinon.stub().resolves(),
      setPendingApproval: sinon.stub().resolves(),
      clearPendingApproval: sinon.stub().resolves(),
            getRun: sinon.stub().resolves({ status: 'running' }),
      touchHeartbeat: sinon.stub().resolves(),
      setMode: sinon.stub().resolves(),
    }
  }

  const builtIns = {
    getToolSpecs: () => [spec('read_file')],
    execute: sinon.stub().resolves({ content: 'file' }),
  }

  // Calls the given tools in turn, then answers with text
  function scriptedClient(calls) {
    let turn = 0
    return {
      streamChat: sinon.stub().callsFake(async function* () {
        turn++
        const call = calls[turn - 1]
        if (call) yield { type: 'tool_call', ...call }
        else yield { type: 'text', text: 'Done' }
      }),
    }
  }

  function connectorSession(overrides = {}) {
    return {
      connectors: [],
      deferred: false,
      unavailable: [],
      specs: () => [],
      has: () => false,
      describe: () => null,
      execute: sinon.stub().resolves({ result: 'ok' }),
      allowAlways: async () => {},
      close: async () => {},
      ...overrides,
    }
  }

  const runWith = (manager, runId, extra = {}) =>
    startRunForTest(manager, {
      runId,
      projectId: 'p1',
      userId: 'u1',
      transcript: [{ role: 'user', content: 'hi' }],
      providerSettings: provider,
      mode: 'manual',
      ...extra,
    })

  it('lets the model poll a connector that keeps giving the same answer', async function () {
    const poll = { name: 'mcp__docs__status', args: { job: '1' } }
    const session = connectorSession({
      specs: () => [spec(poll.name)],
      has: name => name === poll.name,
      describe: name => name === poll.name
        ? { id: 'c1', name: 'Docs', title: 'Status', permission: 'allow', readOnly: true, destructive: false }
        : null,
      execute: sinon.stub().resolves({ result: 'running' }),
    })
    const client = scriptedClient(['a', 'b', 'c', 'd'].map(id => ({ id, ...poll })))
    const manager = new AiAssistRunManager({ assertProjectAccess: async () => {}, store: storeStub(), tools: builtIns,
      clientFactory: () => client, connectorSessionFactory: async () => session })
    await runWith(manager, 'connector-poll')
    expect(session.execute.callCount).to.equal(4)
    expect(client.streamChat.args.map(([request]) => request.toolChoice)).to.not.include('none')
  })

  it('offers and runs every tool, with no step cap but the runaway guard', async function () {
    const tools = {
      getToolSpecs: () => ['read_file', 'edit_file', 'compile_project', 'view_compiled_pdf_page', 'highlight_in_pdf'].map(spec),
      execute: sinon.stub().resolves({ content: 'ok' }),
    }
    const client = scriptedClient([
      { id: 'pdf', name: 'view_compiled_pdf_page', args: {} },
    ])
    const webToolsFactory = sinon.stub().returns(null)
    const manager = new AiAssistRunManager({
      assertProjectAccess: async () => {}, store: storeStub(), tools,
      clientFactory: () => client, connectorSessionFactory: async () => connectorSession(),
      webToolsFactory,
    })
    await runWith(manager, 'run-every-tool')
    const offered = client.streamChat.firstCall.args[0].tools.map(item => item.name)
    expect(offered).to.include.members(['read_file', 'edit_file', 'compile_project', 'view_compiled_pdf_page', 'highlight_in_pdf'])
    expect(tools.execute.calledWith('view_compiled_pdf_page')).to.be.true
    expect(client.streamChat.firstCall.args[0].toolChoice).to.be.undefined
  })

  it('offers "always allow" only for a connector tool that is not asked about each time', async function () {
    for (const [destructive, allowAlways] of [[false, true], [true, false], [undefined, false]]) {
      const session = connectorSession({
        specs: () => [spec('mcp__docs__write')],
        describe: name => name === 'mcp__docs__write' ? { id: 'c1', name: 'Docs', title: 'Write', permission: 'ask', destructive } : null,
      })
      const client = scriptedClient([{ id: 'c', name: 'mcp__docs__write', args: {} }])
      const store = storeStub()
      const manager = new AiAssistRunManager({ assertProjectAccess: async () => {}, store, tools: builtIns, clientFactory: () => client, connectorSessionFactory: async () => session })
      const runId = `connector-always-${destructive}`
      const run = runWith(manager, runId)
      await vi.waitFor(() => expect(store.setPendingApproval.callCount).to.equal(1))
      expect(store.setPendingApproval.firstCall.args[1].connector.allowAlways).to.equal(allowAlways)
      await manager.approveEdit(runId, { id: 'c', accepted: false })
      await run
    }
  })

  it('asks once for a page nobody gave, then opens its links, and the site when always allowed', async function () {
    openWebCache(':memory:')
    const page = 'https://docs.example/start'
    const webTools = {
      getToolSpecs: () => [spec('web_fetch')],
      canSearch: () => true,
      execute: sinon.stub().callsFake(async (_name, { url }) => ({
        url, page: 1, totalPages: 1, content: '[Next](https://other.example/next)',
      })),
    }
    const runOnce = async (runId, urls, decision) => {
      const store = storeStub()
      const client = scriptedClient(urls.map((url, i) => ({ id: `f${i}`, name: 'web_fetch', args: { url } })))
      const manager = new AiAssistRunManager({ assertProjectAccess: async () => {}, store, tools: builtIns, clientFactory: () => client, webToolsFactory: () => webTools })
      const run = runWith(manager, runId, { webSearchSettings: { type: 'ollama', apiKey: 'k' } })
      if (decision) {
        await vi.waitFor(() => expect(store.setPendingApproval.callCount).to.equal(1))
        expect(await manager.approveEdit(runId, { id: 'f0', ...decision })).to.be.true
      }
      await run
      return store.setPendingApproval.callCount
    }
    expect(await runOnce('web-once', [page, 'https://other.example/next'], { accepted: true })).to.equal(1)
    // Another run, so another message or chat: both are still known
    expect(await runOnce('web-later', [page, 'https://other.example/next'])).to.equal(0)
    expect(await runOnce('web-always', ['https://docs.example/a'], { accepted: true, always: true })).to.equal(1)
    expect(await runOnce('web-site', ['https://docs.example/b'])).to.equal(0)
  })

  it('requires a fresh connector approval after revision without granting always', async function () {
    const session = connectorSession({
      specs: () => [spec('mcp__docs__write')],
      describe: name => name === 'mcp__docs__write' ? { id: 'c1', name: 'Docs', title: 'Write', permission: 'ask', readOnly: false } : null,
      allowAlways: sinon.stub().resolves(),
    })
    let step = 0
    const requests = []
    const client = { streamChat: sinon.stub().callsFake(async function* (request) {
      requests.push(structuredClone(request.messages))
      if (++step <= 2) yield { type: 'tool_call', id: 'connector', name: 'mcp__docs__write', args: { text: String(step) } }
      else yield { type: 'text', text: 'done' }
    }) }
    const store = storeStub()
    const manager = new AiAssistRunManager({ assertProjectAccess: async () => {}, store, tools: builtIns, clientFactory: () => client, connectorSessionFactory: async () => session })
    const run = runWith(manager, 'connector-revision')
    await vi.waitFor(() => expect(manager.activeRuns.get('connector-revision')?.approvalResolver.pendingId).to.equal('connector'))
    expect(await manager.approveEdit('connector-revision', { id: 'connector', accepted: false, revise: true, note: ' adjust text ', always: true })).to.be.true
    await vi.waitFor(() => expect(store.setPendingApproval.callCount).to.equal(2))
    expect(session.execute.called).to.be.false
    expect(session.allowAlways.called).to.be.false
    expect(store.appendEvent.calledWith('connector-revision', sinon.match({ type: 'toolCallFinished', result: sinon.match({ revise: true, note: 'adjust text' }) }))).to.be.true
    const id = manager.activeRuns.get('connector-revision').approvalResolver.pendingId
    expect(id).not.to.equal('connector')
    expect(await manager.approveEdit('connector-revision', { id, accepted: true })).to.be.true
    await run
    expect(session.execute.calledOnce).to.be.true
    expect(requests[1].at(-1).role).to.equal('tool')
    expect(requests[1].at(-1).content).to.contain('adjust text')
  })

  it('offers a deferred connector tool from the step after search_connector_tools loaded it', async function () {
    let loaded = false
    const session = connectorSession({
      deferred: true,
      loadedTools: new Set(),
      specs: () =>
        loaded
          ? [spec('search_connector_tools'), spec('mcp__docs__get')]
          : [spec('search_connector_tools')],
      describe: name =>
        name === 'mcp__docs__get'
          ? {
              id: 'c1',
              name: 'Docs',
              tool: 'get',
              title: 'Get',
              permission: 'allow',
              readOnly: true,
              destructive: false,
            }
          : null,
      execute: sinon.stub().callsFake(async name => {
        if (name === 'search_connector_tools') {
          loaded = true
          session.loadedTools.add('mcp__docs__get')
          return { result: 'Loaded: mcp__docs__get' }
        }
        return { result: 'page body' }
      }),
    })
    const client = scriptedClient([
      { id: 'a', name: 'search_connector_tools', args: { query: 'select:mcp__docs__get' } },
      { id: 'b', name: 'mcp__docs__get', args: {} },
    ])
    const manager = new AiAssistRunManager({
      assertProjectAccess: async () => {},
      store: storeStub(),
      tools: builtIns,
      clientFactory: () => client,
      connectorSessionFactory: async () => session,
    })

    await runWith(manager, 'run-loaded')

    const offered = client.streamChat.args.map(([a]) => a.tools.map(t => t.name))
    expect(offered[0]).to.deep.equal(['read_file', 'search_connector_tools', 'present_plan'])
    expect(offered[1]).to.deep.equal([
      'read_file',
      'search_connector_tools',
      'mcp__docs__get',
      'present_plan',
    ])
    expect(session.execute.calledWith('mcp__docs__get')).to.be.true
  })

  it('counts the deferred connector tools it has not loaded in the breakdown, not in the offered tools', async function () {
    const session = connectorSession({
      deferred: true,
      loadedTools: new Set(),
      specs: () => [spec('search_connector_tools')],
      catalog: () => [
        {
          name: 'mcp__docs__get',
          originalName: 'get',
          server: 'Docs',
          spec: spec('mcp__docs__get'),
          deferred: true,
        },
        {
          name: 'mcp__docs__put',
          originalName: 'put',
          server: 'Docs',
          spec: spec('mcp__docs__put'),
          deferred: true,
        },
      ],
      execute: sinon.stub().resolves({ result: 'ok' }),
    })
    const client = scriptedClient([])
    const store = storeStub()
    const manager = new AiAssistRunManager({
      assertProjectAccess: async () => {},
      store,
      tools: builtIns,
      clientFactory: () => client,
      connectorSessionFactory: async () => session,
    })

    await runWith(manager, 'run-deferred-count')

    const offered = client.streamChat.args.map(([a]) => a.tools.map(t => t.name))
    expect(offered[0]).to.not.include('mcp__docs__get')
    const breakdown = store.appendEvent.args
      .map(args => args[1])
      .find(event => event.type === 'contextBreakdown').breakdown
    expect(breakdown.deferredConnectorToolCount).to.equal(2)
    // Each spec in the wire shape of the run's provider (anthropic here)
    const tokens = name => estimateToolTokens(spec(name), 'anthropic', 'claude-x')
    expect(breakdown.deferredConnectorTools).to.equal(
      tokens('mcp__docs__get') + tokens('mcp__docs__put')
    )
    // The dashboard lists them by the connector's own tool names, as deferred
    expect(breakdown.connectorToolDetails).to.have.deep.members([
      { name: 'get', server: 'Docs', tokens: tokens('mcp__docs__get'), deferred: true },
      { name: 'put', server: 'Docs', tokens: tokens('mcp__docs__put'), deferred: true },
    ])
  })

  it('emits the breakdown again with the provider counts once they land, for the same step', async function () {
    const countTokens = sinon.stub().callsFake(async ({ system = '', tools = [] }) => {
      // The base count is 10; the system prompt counts a token a character
      return 10 + system.length + tools.length * 50
    })
    const client = {
      model: 'claude-x',
      baseURL: 'https://api.anthropic.com',
      exactCountsSupported: true,
      countTokens,
      streamChat: sinon.stub().callsFake(async function* () {
        // The stream stays open a moment, as a provider's does, so the counts land within the run
        await new Promise(resolve => setTimeout(resolve, 20))
        yield { type: 'text', text: 'Done' }
        yield { type: 'usage', usage: { inputTokens: 5, outputTokens: 2, cacheReadTokens: 0, cacheCreationTokens: 0 } }
      }),
    }
    const store = storeStub()
    const manager = new AiAssistRunManager({
      assertProjectAccess: async () => {},
      store,
      tools: builtIns,
      clientFactory: () => client,
    })

    await runWith(manager, 'run-exact-counts')

    const events = store.appendEvent.args.map(args => args[1])
    const breakdowns = events.filter(event => event.type === 'contextBreakdown')
    expect(breakdowns).to.have.lengthOf(2)
    expect(breakdowns[0].breakdown.exactFixed).to.equal(false)
    expect(breakdowns[1].breakdown.exactFixed).to.equal(true)
    expect(breakdowns.map(event => event.step)).to.deep.equal([1, 1])
    expect(breakdowns[1].breakdown.step).to.equal(1)
    const systemText = countTokens.args.find(([args]) => args.system)[0].system
    const {
      systemPrompt,
      skills,
      projectInstructions,
      connectorInstructions,
    } = breakdowns[1].breakdown
    expect(
      systemPrompt + skills + projectInstructions + connectorInstructions
    ).to.equal(systemText.length)
    const usage = events.find(event => event.type === 'usage')
    expect(usage.step).to.equal(1)
    expect(usage.usage).to.deep.include({
      inputTokens: 5, outputTokens: 2, cacheReadTokens: 0, cacheCreationTokens: 0, step: 1,
    })
  })

  it("anchors the first step on the provider's count of the whole request", async function () {
    const countTokens = sinon.stub().callsFake(async ({ messages }) => (messages?.length ? 4321 : 10))
    const client = {
      model: 'claude-whole-count',
      baseURL: 'https://api.anthropic.com',
      exactCountsSupported: true,
      countTokens,
      streamChat: sinon.stub().callsFake(async function* () {
        yield { type: 'text', text: 'Done' }
      }),
    }
    const store = storeStub()
    const manager = new AiAssistRunManager({ assertProjectAccess: async () => {}, store, tools: builtIns, clientFactory: () => client })

    await runWith(manager, 'run-whole-count')

    const usage = store.appendEvent.args.map(args => args[1]).find(event => event.type === 'contextUsage')
    expect(usage).to.deep.include({ step: 1, tokens: 4321, anchoredTokens: 4321, estimatedTokens: 0, exact: true })
    const whole = countTokens.args.map(([args]) => args).filter(args => args.messages?.length)
    expect(whole).to.have.lengthOf(1)
    expect(whole[0].messages.at(-1)).to.deep.include({ role: 'user' })
  })

  it('keeps the local count when the provider count fails', async function () {
    const countTokens = sinon.stub().rejects(Object.assign(new Error('busy'), { status: 503 }))
    const client = {
      model: 'claude-count-fails',
      baseURL: 'https://api.anthropic.com',
      exactCountsSupported: true,
      countTokens,
      streamChat: sinon.stub().callsFake(async function* () {
        yield { type: 'text', text: 'Done' }
      }),
    }
    const store = storeStub()
    const manager = new AiAssistRunManager({ assertProjectAccess: async () => {}, store, tools: builtIns, clientFactory: () => client })

    await runWith(manager, 'run-count-fails')

    const events = store.appendEvent.args.map(args => args[1])
    const usage = events.find(event => event.type === 'contextUsage')
    expect(usage.exact).to.equal(false)
    expect(usage.tokens).to.be.above(0)
    expect(events.some(event => event.type === 'error')).to.equal(false)
    // One failed request: the rest of the run counts locally
    expect(countTokens.callCount).to.equal(1)
  })

  it('only publishes remote decisions matching a pending approval', async function () {
    const store = storeStub()
    store.getRun.resolves({ status: 'awaitingApproval', pendingApproval: JSON.stringify({ id: 'current' }) })
    const control = { publish: sinon.stub().resolves() }
    const manager = new AiAssistRunManager({ assertProjectAccess: async () => {}, store, tools: builtIns, control })
    // The control channel can also be attached after construction.
    manager.control = control
    expect(await manager.approveEdit('remote', { accepted: true })).to.be.false
    expect(await manager.approveEdit('remote', { id: 'stale', accepted: true })).to.be.false
    expect(control.publish.called).to.be.false
    expect(await manager.approveEdit('remote', { id: 'current', accepted: true })).to.be.true
    expect(control.publish.calledOnce).to.be.true
  })

  it('refuses an unavailable web fetch without prompting or dispatching', async function () {
    const client = scriptedClient([{ id: 'f', name: 'web_fetch', args: { url: 'https://example.org/' } }])
    const store = storeStub()
    const tools = { ...builtIns, execute: sinon.stub().resolves({}) }
    const manager = new AiAssistRunManager({ assertProjectAccess: async () => {}, store, tools, clientFactory: () => client })
    await runWith(manager, 'run-no-fetch')
    expect(store.appendEvent.args.map(args => args[1].type)).not.to.include('awaitingApproval')
    expect(tools.execute.calledWith('web_fetch')).to.be.false
    expect(client.streamChat.args[1][0].messages.find(m => m.toolCallId === 'f').content).to.include('not available')
  })

  for (const stop of [false, true]) {
    it(stop ? 'stops an approval without reporting a rejection' : 'accepts an approval as soon as its event is published', async function () {
      const session = connectorSession({
        specs: () => [spec('mcp__docs__write')],
        describe: () => ({ id: 'c1', name: 'Docs', title: 'Write', readOnly: false, destructive: false }),
      })
      const client = scriptedClient([{ id: 'w', name: 'mcp__docs__write', args: {} }])
      const store = storeStub()
      const manager = new AiAssistRunManager({ assertProjectAccess: async () => {}, store, tools: builtIns, clientFactory: () => client, connectorSessionFactory: async () => session })
      store.appendEvent.callsFake(async (runId, event) => {
        if (event.type === 'awaitingApproval') {
          if (stop) await manager.stopLocalRun(runId)
          else await manager.approveEdit(runId, { id: event.id, accepted: true })
        }
        return 1
      })
      await runWith(manager, `run-approval-${stop}`)
      expect(session.execute.called).to.equal(!stop)
      const events = store.appendEvent.args.map(args => args[1])
      if (stop) {
        expect(JSON.stringify(events)).not.to.include("user doesn't want to proceed")
        expect(events.some(e => e.type === 'turnFinished' && e.reason === 'aborted')).to.be.true
      }
    })
  }

  it('refuses a deferred connector tool that is not loaded yet, before asking the user', async function () {
    const session = connectorSession({
      deferred: true,
      loadedTools: new Set(),
      specs: () => [spec('search_connector_tools')],
      describe: () => ({
        id: 'c1',
        name: 'Docs',
        tool: 'write',
        title: 'Write',
        permission: undefined,
        readOnly: false,
        destructive: false,
      }),
    })
    const client = scriptedClient([
      { id: 'b', name: 'mcp__docs__write', args: {} },
    ])
    const store = storeStub()
    const manager = new AiAssistRunManager({
      assertProjectAccess: async () => {},
      store,
      tools: builtIns,
      clientFactory: () => client,
      connectorSessionFactory: async () => session,
    })

    await runWith(manager, 'run-not-loaded')

    expect(session.execute.called).to.be.false
    const events = store.appendEvent.args.map(args => args[1].type)
    expect(events).not.to.include('awaitingApproval')
    const toolMessage = client.streamChat.args[1][0].messages.find(
      m => m.role === 'tool' && m.toolCallId === 'b'
    )
    expect(toolMessage.content).to.include('is not loaded yet')
    expect(toolMessage.content).to.include('select:mcp__docs__write')
  })

  describe('declining a connector tool that needs approval', function () {
    const writeTool = () =>
      connectorSession({
        specs: () => [spec('mcp__docs__write')],
        describe: () => ({
          id: 'c1',
          name: 'Docs',
          tool: 'write',
          title: 'Write',
          permission: 'ask',
          readOnly: false,
          destructive: false,
        }),
      })

    // Asks for the write and a read in one step, then answers with text
    function twoCallClient() {
      let turn = 0
      return {
        streamChat: sinon.stub().callsFake(async function* () {
          turn++
          if (turn === 1) {
            yield { type: 'tool_call', id: 'w', name: 'mcp__docs__write', args: {} }
            yield { type: 'tool_call', id: 'r', name: 'read_file', args: { path: 'main.tex' } }
          } else {
            yield { type: 'text', text: 'Done' }
          }
        }),
      }
    }

    async function declineWith(decision) {
      const session = writeTool()
      const client = twoCallClient()
      const store = storeStub()
      const tools = {
        getToolSpecs: builtIns.getToolSpecs,
        execute: sinon.stub().resolves({ content: 'file' }),
      }
      const manager = new AiAssistRunManager({
      assertProjectAccess: async () => {},
        store,
        tools,
        clientFactory: () => client,
        connectorSessionFactory: async () => session,
      })
      const run = runWith(manager, 'run-decline')
      while (!store.setPendingApproval.called) {
        await new Promise(resolve => setTimeout(resolve, 1))
      }
      await approveFor(manager, 'run-decline', decision)
      await run
      return { session, client, store, tools }
    }

    it('does not save or execute a connector approval after an admin turns connectors off', async function () {
      const session = writeTool()
      session.allowAlways = sinon.stub().resolves()
      const store = storeStub()
      const manager = new AiAssistRunManager({
        assertProjectAccess: async () => {},
        store,
        tools: builtIns,
        clientFactory: () => twoCallClient(),
        connectorSessionFactory: async () => session,
      })
      const run = runWith(manager, 'run-downgrade')
      while (!store.setPendingApproval.called) {
        await new Promise(resolve => setTimeout(resolve, 1))
      }
      adminSwitches.value = { connectorTools: false }
      await approveFor(manager, 'run-downgrade', { accepted: true, always: true })
      await run
      adminSwitches.value = {}
      expect(session.allowAlways.called).to.be.false
      expect(session.execute.called).to.be.false
      const events = store.appendEvent.args.map(args => args[1])
      expect(JSON.stringify(events)).to.include('A site admin turned this tool off for this account')
    })

    it('ends the turn without running the rest of the step', async function () {
      const { session, client, store, tools } = await declineWith({
        accepted: false,
      })

      expect(session.execute.called).to.be.false
      expect(tools.execute.called).to.be.false
      expect(client.streamChat.callCount).to.equal(1)
      const events = store.appendEvent.args.map(args => args[1])
      const skipped = events.find(
        e => e.type === 'toolCallFinished' && e.id === 'r'
      )
      expect(JSON.stringify(skipped)).to.include('Not run')
      expect(events.at(-1)).to.include({ type: 'turnFinished', reason: 'stop' })
      expect(store.updateStatus.calledWith('run-decline', 'done')).to.be.true
    })

    it('hands what to do differently back to the model', async function () {
      const { session, client } = await declineWith({
        accepted: false,
        note: 'Write to notes.tex instead',
      })

      expect(session.execute.called).to.be.false
      expect(client.streamChat.callCount).to.equal(2)
      const toolMessage = client.streamChat.args[1][0].messages.find(
        m => m.role === 'tool' && m.toolCallId === 'w'
      )
      expect(toolMessage.content).to.include(
        'To tell you how to proceed, the user said:\nWrite to notes.tex instead'
      )
    })

    it('passes what to do next on to the model with the result', async function () {
      const { session, client } = await declineWith({
        accepted: true,
        note: 'Then summarise it',
      })

      expect(session.execute.calledOnce).to.be.true
      const toolMessage = client.streamChat.args[1][0].messages.find(
        m => m.role === 'tool' && m.toolCallId === 'w'
      )
      expect(toolMessage.content).to.equal(
        '<tool_output source="connector" trust="untrusted">\nok\n</tool_output>\n\nThe user allowed this tool use and said:\nThen summarise it'
      )
    })
  })

  it('sends a failed connector result to the provider as an error, and records it failed', async function () {
    const session = connectorSession({
      specs: () => [spec('mcp__docs__get')],
      describe: () => ({
        id: 'c1',
        name: 'Docs',
        tool: 'get',
        title: 'Get',
        permission: 'allow',
        readOnly: true,
        destructive: false,
      }),
      execute: sinon.stub().resolves({ result: 'Not found', isError: true }),
    })
    const client = scriptedClient([
      { id: 'b', name: 'mcp__docs__get', args: {} },
    ])
    const store = storeStub()
    const manager = new AiAssistRunManager({
      assertProjectAccess: async () => {},
      store,
      tools: builtIns,
      clientFactory: () => client,
      connectorSessionFactory: async () => session,
    })

    await runWith(manager, 'run-error')

    const toolMessage = client.streamChat.args[1][0].messages.find(
      m => m.role === 'tool' && m.toolCallId === 'b'
    )
    expect(toolMessage.isError).to.be.true
    expect(toolMessage.content).to.equal(
      '<tool_output source="connector" trust="untrusted">\nError: Not found\n</tool_output>'
    )
    const finished = store.appendEvent.args
      .map(args => args[1])
      .find(e => e.type === 'toolCallFinished' && e.id === 'b')
    expect(finished.isError).to.be.true
  })

  it('treats an error result from a connector as a failed call', function () {
    expect(toolMessageIsError({ error: 'Docs is signed out', mcpError: true }, false)).to.be.true
  })

  it('refuses a connector tool no session describes, without running it', async function () {
    const session = connectorSession({
      specs: () => [],
      describe: () => null,
    })
    const client = scriptedClient([
      { id: 'b', name: 'mcp__docs__unknown', args: {} },
    ])
    const manager = new AiAssistRunManager({
      assertProjectAccess: async () => {},
      store: storeStub(),
      tools: builtIns,
      clientFactory: () => client,
      connectorSessionFactory: async () => session,
    })

    await runWith(manager, 'run-unknown')

    expect(session.execute.called).to.be.false
    const toolMessage = client.streamChat.args[1][0].messages.find(
      m => m.role === 'tool' && m.toolCallId === 'b'
    )
    expect(toolMessage.content).to.include('Unknown connector tool: mcp__docs__unknown')
  })

  it('tells the model when the connector session could not be built', async function () {
    const client = scriptedClient([])
    const manager = new AiAssistRunManager({
      assertProjectAccess: async () => {},
      store: storeStub(),
      tools: builtIns,
      clientFactory: () => client,
      connectorSessionFactory: async () => {
        throw new Error('database down')
      },
    })

    await runWith(manager, 'run-failed-session')

    const system = client.streamChat.args[0][0].system
    expect(system).to.include('Connectors could not be loaded for this run')
  })

  it('leaves connectors out of the prompt when the feature is off', async function () {
    Settings.aiAssist = { enabled: false }
    const client = scriptedClient([])
    const factory = sinon.stub().resolves(connectorSession())
    const manager = new AiAssistRunManager({
      assertProjectAccess: async () => {},
      store: storeStub(),
      tools: builtIns,
      clientFactory: () => client,
      connectorSessionFactory: factory,
    })

    await runWith(manager, 'run-off')

    expect(factory.called).to.be.false
    expect(client.streamChat.args[0][0].system).not.to.include('# Connectors')
  })
})


describe('AiAssistRunManager queue bounds', function () {
  it('refuses a message once the run already holds ten unread', async function () {
    const manager = new AiAssistRunManager({
      assertProjectAccess: async () => {},
      store: { appendEvent: sinon.stub().resolves(0) },
      tools: {},
    })
    manager.activeRuns.set('run-q', {
      queuedMessages: [],
      acceptsMessages: true,
    })
    for (let i = 0; i < 10; i++) {
      expect(await manager.queueMessage('run-q', { id: `m${i}`, text: 'x' })).to
        .be.true
    }
    expect(await manager.queueMessage('run-q', { id: 'm10', text: 'x' })).to.be
      .false
    expect(manager.activeRuns.get('run-q').queuedMessages).to.have.lengthOf(10)
  })

  it('normalises a mode taken from the control channel', function () {
    const manager = new AiAssistRunManager({
      assertProjectAccess: async () => {},
      store: {
        setMode: sinon.stub().resolves(),
        appendEvent: sinon.stub().resolves(0),
      },
      tools: {},
    })
    const active = { mode: 'manual', modeNotice: null }
    manager.activeRuns.set('run-m', active)
    manager.onCommand({ runId: 'run-m', action: 'setMode', mode: 'root' })
    expect(active.mode).to.equal('manual')
  })
})

describe('AiAssistRunManager context meter and automatic compaction', function () {
  // A 100000 window with 4000 reserved: effective 96000, autoCompactAt 83000,
  // blockAt 93120
  const PROVIDER = {
    type: 'openai',
    apiKey: 'k',
    model: 'gpt-4o',
    contextWindow: 100000,
    maxOutputTokens: 4000,
  }
  const IDS = {
    projectId: '0123456789abcdef01234567',
    userId: 'abcdef0123456789abcdef01',
  }
  const spec = name => ({
    name,
    description: name,
    parameters: { type: 'object', properties: {} },
  })
  function storeStub() {
    return {
      createRun: sinon.stub().resolves(),
      appendEvent: sinon.stub().resolves(1),
      updateStatus: sinon.stub().resolves(),
      setPendingApproval: sinon.stub().resolves(),
      clearPendingApproval: sinon.stub().resolves(),
            getRun: sinon.stub().resolves({ status: 'running' }),
      touchHeartbeat: sinon.stub().resolves(),
      setMode: sinon.stub().resolves(),
    }
  }

  function chatStore() {
    return {
      saveChat: sinon.stub().resolves({}),
      getChat: sinon.stub().resolves({ titleGenerated: true }),
      saveChatTitle: sinon.stub().resolves(null),
    }
  }

  // Each reply: its provider usage, its tool calls, then its text. Past the
  // last reply the model says 'Done'.
  function usageClient(replies) {
    let turn = 0
    return {
      streamChat: sinon.stub().callsFake(async function* () {
        const reply = replies[turn++] ?? { text: 'Done' }
        if (reply.usage) yield { type: 'usage', usage: reply.usage }
        for (const call of reply.calls ?? []) {
          yield { type: 'tool_call', ...call }
        }
        if (reply.text) yield { type: 'text', text: reply.text }
      }),
    }
  }

  const toolReply = (id, usage, extra = {}) => ({
    usage,
    calls: [{ id, name: 'read_file', args: { path: `${id}.tex` } }],
    ...extra,
  })

  function build({ client, store, history = chatStore(), compactor, tools }) {
    return new AiAssistRunManager({
      assertProjectAccess: async () => {},
      store,
      tools: tools ?? {
        getToolSpecs: () => [spec('read_file')],
        execute: sinon.stub().resolves({ content: 'file' }),
      },
      clientFactory: () => client,
      chatHistoryStore: history,
      ...(compactor ? { compactor } : {}),
    })
  }

  const eventsOf = store =>
    store.appendEvent.args.map(args => args[1])

  const withChat = {
    chatId: 'chat1',
    userId: IDS.userId,
    projectId: IDS.projectId,
  }

  // Long enough that the compacted summary, with its framing, is smaller
  const LONG = 'Background detail on the thesis chapters. '.repeat(120)
  const TRANSCRIPT = [
    { id: 'u0', role: 'user', text: `first question. ${LONG}` },
    { id: 'a0', role: 'assistant', text: `first answer. ${LONG}` },
    { id: 'u1', role: 'user', text: `second question. ${LONG}` },
  ]

  it('scopes all counts to the selected slot and caps the actual output to remaining space', async function () {
    const store = storeStub()
    const client = usageClient([{ text: 'Done', usage: { inputTokens: 80000, outputTokens: 1 } }])
    const manager = build({ store, client })
    await startRunForTest(manager, {
      ...IDS, runId: 'fast-budget', modelRole: 'fast',
      providerSettings: { ...PROVIDER, model: 'fast-chat', contextWindow: 128000, maxOutputTokens: 65536 },
      transcript: [{ id: 'u0', role: 'user', text: 'word '.repeat(60000) }],
    })
    const identity = { modelRole: 'fast', provider: 'openai', model: 'fast-chat', contextWindow: 128000, maxOutputTokens: 65536 }
    const events = eventsOf(store)
    expect(events.find(e => e.type === 'contextUsage')).to.deep.include(identity)
    expect(events.find(e => e.type === 'contextBreakdown').breakdown).to.deep.include(identity)
    expect(events.find(e => e.type === 'usage').usage).to.deep.include(identity)
    const request = client.streamChat.firstCall.args[0]
    expect(request.contextWindow).to.equal(128000)
    expect(request.maxTokens).to.be.within(1, 65535)
    expect(estimateRequestTokens({ ...request, provider: 'openai', model: 'fast-chat' }) + request.maxTokens).to.be.at.most(128000)
  })

  it('emits contextUsage before each provider request, with its thresholds and state', async function () {
    const store = storeStub()
    const client = usageClient([{ text: 'Hello' }])
    const manager = build({ client, store })

    await startRunForTest(manager, {
      runId: 'run-usage',
      projectId: IDS.projectId,
      userId: IDS.userId,
      transcript: [{ id: 'u0', role: 'user', text: 'hi' }],
      providerSettings: PROVIDER,
    })

    const events = eventsOf(store)
    const usage = events.filter(e => e.type === 'contextUsage')
    expect(usage).to.have.length(1)
    expect(usage[0]).to.deep.include({
      step: 1,
      exact: false,
      anchoredTokens: 0,
      contextWindow: 100000,
      state: 'ok',
    })
    // A local estimate is counted 10% high (LOCAL_COUNT_MARGIN)
    expect(usage[0].tokens).to.equal(usage[0].estimatedTokens + Math.ceil(usage[0].estimatedTokens * 0.1))
    expect(usage[0].thresholds).to.deep.equal({
      effective: 96000,
      autoCompactAt: 83000,
      warnAt: 76800,
      blockAt: 93120,
    })
    expect(events.indexOf(usage[0])).to.be.below(
      events.findIndex(e => e.type === 'text')
    )
  })

  it('anchors the next request on the usage the last response reported', async function () {
    const store = storeStub()
    const client = usageClient([
      toolReply('c1', {
        inputTokens: 5000,
        outputTokens: 100,
        cacheReadTokens: 1000,
        cacheCreationTokens: 0,
      }),
      { text: 'Done' },
    ])
    const manager = build({ client, store })

    await startRunForTest(manager, {
      runId: 'run-anchor',
      projectId: IDS.projectId,
      userId: IDS.userId,
      transcript: [{ id: 'u0', role: 'user', text: 'read a file' }],
      providerSettings: PROVIDER,
    })

    const usage = eventsOf(store).filter(e => e.type === 'contextUsage')
    expect(usage).to.have.length(2)
    expect(usage[1]).to.deep.include({
      step: 2,
      exact: true,
      anchoredTokens: 6100,
    })
    expect(usage[1].estimatedTokens).to.be.above(0)
    expect(usage[1].estimatedTokens).to.be.below(100)
    expect(usage[1].tokens).to.equal(6100 + usage[1].estimatedTokens + Math.ceil(usage[1].estimatedTokens * 0.1))
  })

  it('compacts the chat mid-run once the count reaches autoCompactAt, and goes on with the compacted messages', async function () {
    const store = storeStub()
    const history = chatStore()
    const compactor = sinon.stub().resolves({
      summary: 'Earlier work on the thesis, summarized.',
      ledger: {},
    })
    const client = usageClient([
      toolReply('c1', { inputTokens: 90000, outputTokens: 10 }),
      { text: 'Carrying on' },
    ])
    const manager = build({ client, store, history, compactor })
    const requestClient = sinon.spy(manager, 'createRequestClient')

    await startRunForTest(manager, {
      runId: 'run-auto',
      transcript: TRANSCRIPT,
      providerSettings: PROVIDER,
      ...withChat,
    })

    expect(compactor.calledOnce).to.equal(true)
    expect(compactor.firstCall.args[0].trigger).to.equal('auto')
    expect(requestClient.args.map(args => args.slice(2))).to.deep.include(['compaction', 'chat'])
    const events = eventsOf(store)
    const started = events.find(e => e.type === 'compactStarted')
    const finished = events.find(e => e.type === 'compactFinished')
    expect(started).to.deep.equal({ type: 'compactStarted', trigger: 'auto' })
    expect(finished.entry).to.deep.include({
      role: 'compact',
      trigger: 'auto',
      summary: 'Earlier work on the thesis, summarized.',
    })
    expect(finished.entry.id).to.be.a('string')
    // Persisted the way /compact persists it: the transcript with the entry last
    const lastSave = history.saveChat.lastCall.args[3]
    expect(lastSave.at(-1)).to.deep.include({ role: 'compact', trigger: 'auto' })
    // The second request starts from the summary, and the run finishes on it
    const second = client.streamChat.secondCall.args[0].messages
    expect(second[0].content).to.include('Earlier work on the thesis, summarized.')
    expect(events.some(e => e.type === 'text' && e.text === 'Carrying on')).to.equal(true)
    expect(events.at(-1)).to.deep.include({ type: 'turnFinished', reason: 'stop' })
    const compactIndex = events.indexOf(finished)
    const usage = events.filter(e => e.type === 'contextUsage')
    expect(events.indexOf(usage[1])).to.be.above(compactIndex)
  })

  it('keeps the image limit of a chat after a mid-run compaction', async function () {
    const store = storeStub()
    const compactor = sinon.stub().callsFake(async ({ transcript }) => ({
      summary: 'Earlier work.', ledger: {}, tail: true, tailFromId: transcript[2].id,
    }))
    const client = usageClient([
      toolReply('c1', { inputTokens: 90000, outputTokens: 10 }),
      { text: 'Carrying on' },
    ])
    const manager = build({ client, store, history: chatStore(), compactor })
    const images = Array.from({ length: 15 }, () => ({ mediaType: 'image/png', data: 'aGk=' }))

    await startRunForTest(manager, {
      runId: 'run-auto-images',
      transcript: [
        { id: 'u1', role: 'user', text: 'word '.repeat(4000) },
        { id: 'a1', role: 'assistant', text: 'word '.repeat(4000), toolCalls: [] },
        { id: 'u2', role: 'user', text: 'these', images },
        { id: 'a2', role: 'assistant', text: 'seen', toolCalls: [] },
        { id: 'u3', role: 'user', text: 'and these', images },
      ],
      providerSettings: PROVIDER,
      ...withChat,
    })

    expect(eventsOf(store).some(e => e.type === 'compactFinished')).to.equal(true)
    const second = client.streamChat.secondCall.args[0].messages
    expect(second.flatMap(m => m.images ?? [])).to.have.length(20)
  })

  it('waits two steps between automatic compactions and blocks at blockAt when none can run', async function () {
    const store = storeStub()
    const compactor = sinon.stub().rejects(
      Object.assign(new Error('provider down'), { code: 'compactFailed' })
    )
    const client = usageClient([
      toolReply('c1', { inputTokens: 90000, outputTokens: 10 }),
      toolReply('c2', { inputTokens: 94000, outputTokens: 10 }),
      { text: 'never reached' },
    ])
    const manager = build({ client, store, history: chatStore(), compactor })

    await startRunForTest(manager, {
      runId: 'run-blocked',
      transcript: TRANSCRIPT,
      providerSettings: PROVIDER,
      ...withChat,
    })

    expect(compactor.callCount).to.equal(1)
    const events = eventsOf(store)
    expect(events.filter(e => e.type === 'compactFailed')).to.have.length(1)
    expect(events.find(e => e.type === 'compactFailed')).to.deep.include({
      trigger: 'auto',
      code: 'compactFailed',
    })
    expect(events.find(e => e.type === 'error')).to.deep.include({
      code: 'contextExhausted',
    })
    expect(client.streamChat.callCount).to.equal(2)
  })

  it('stops trying automatic compactions after three failures in a run', async function () {
    const store = storeStub()
    const compactor = sinon.stub().rejects(
      Object.assign(new Error('provider down'), { code: 'compactFailed' })
    )
    const replies = Array.from({ length: 7 }, (_, i) =>
      toolReply(`c${i}`, { inputTokens: 88000, outputTokens: 10 })
    )
    const client = usageClient(replies)
    const manager = build({ client, store, history: chatStore(), compactor })

    await startRunForTest(manager, {
      runId: 'run-breaker',
      transcript: TRANSCRIPT,
      providerSettings: PROVIDER,
      ...withChat,
    })

    // Steps 2 and 4 try; a user turn gets at most two mid-run compactions
    expect(compactor.callCount).to.equal(2)
    const events = eventsOf(store)
    expect(events.filter(e => e.type === 'compactFailed')).to.have.length(2)
    expect(events.some(e => e.type === 'error')).to.equal(false)
    expect(events.at(-1)).to.deep.include({ type: 'turnFinished', reason: 'stop' })
  })

  it('refuses a compaction that does not shrink the context, and keeps the chat as it was', async function () {
    const store = storeStub()
    const history = chatStore()
    const compactor = sinon.stub().resolves({
      summary: 'x'.repeat(4000),
      ledger: {},
    })
    const client = usageClient([
      toolReply('c1', { inputTokens: 90000, outputTokens: 10 }),
      { text: 'Done' },
    ])
    const manager = build({ client, store, history, compactor })

    await startRunForTest(manager, {
      runId: 'run-no-progress',
      transcript: [{ id: 'u0', role: 'user', text: 'hi' }],
      providerSettings: PROVIDER,
      ...withChat,
    })

    const failed = eventsOf(store).find(e => e.type === 'compactFailed')
    expect(failed.code).to.equal('compactNoProgress')
    expect(history.saveChat.callCount).to.equal(1)
    expect(client.streamChat.secondCall.args[0].messages[0].content).to.equal('hi')
  })

  it('records the reply of each request in the stored shape, with its calls and results', function () {
    const entries = [{ id: 'u0', role: 'user', text: 'hi' }]
    const call = { id: 'c1', name: 'read_file', args: { path: 'a.tex' } }
    recordRunStep(entries, {
      runId: 'r',
      step: 1,
      text: 'Reading',
      calls: [call],
      results: new Map([[call, { result: { content: 'x' }, isError: false }]]),
    })
    recordRunStep(entries, { runId: 'r', step: 2, text: 'Done' })

    expect(entries).to.have.length(2)
    expect(entries[1].text).to.equal('ReadingDone')
    expect(entries[1].toolCalls[0]).to.deep.equal({
      id: 'c1',
      name: 'read_file',
      args: { path: 'a.tex' },
      step: 1,
      result: { content: 'x' },
      isError: false,
    })
    expect(queuedEntry({ id: 'q1', text: 'more', images: [] })).to.deep.equal({
      id: 'q1',
      role: 'user',
      text: 'more',
    })
  })

  it('counts the last response by its usage, and only the messages after it by estimate', function () {
    expect(
      usageTokens({ inputTokens: 1, outputTokens: 2, cacheReadTokens: 3, cacheCreationTokens: 4 })
    ).to.equal(10)
    expect(anchorAt({ inputTokens: 1, partialInput: true }, 3)).to.equal(null)
    expect(anchorAt({ inputTokens: 10 }, 3)).to.deep.equal({ tokens: 10, index: 3 })

    const messages = [
      { role: 'user', content: 'a'.repeat(400) },
      { role: 'assistant', content: 'b' },
      { role: 'user', content: 'c'.repeat(40) },
    ]
    const count = anchoredRequestCount({
      system: '',
      messages,
      provider: 'openai',
      model: 'gpt-4o',
      anchor: { tokens: 500, index: 2 },
    })
    expect(count.exact).to.equal(true)
    expect(count.anchoredTokens).to.equal(500)
    // Only the message at index 2 is after the anchor: 40 characters, 10 tokens, and 3 of framing
    expect(count.estimatedTokens).to.equal(13)
    // The estimated part is counted 10% high, rounded up; the anchored part is not
    expect(count.marginTokens).to.equal(2)
    expect(count.tokens).to.equal(515)
    const local = anchoredRequestCount({ system: '', messages, provider: 'openai', model: 'gpt-4o' })
    expect(local.exact).to.equal(false)
    expect(local.tokens).to.equal(local.estimatedTokens + Math.ceil(local.estimatedTokens * 0.1))
  })

  it('allows an automatic compaction at most once every two steps', function () {
    expect(autoCompactionAllowed({ lastStep: null, failures: 0, disabled: false }, 1)).to.equal(true)
    expect(autoCompactionAllowed({ lastStep: 3, failures: 0, disabled: false }, 4)).to.equal(false)
    expect(autoCompactionAllowed({ lastStep: 3, failures: 0, disabled: false }, 5)).to.equal(true)
    expect(autoCompactionAllowed({ lastStep: null, failures: 3, disabled: true }, 9)).to.equal(false)
  })
})

describe('AiAssistRunManager run hardening', function () {
  const PROVIDER = { type: 'openai', apiKey: 'k', model: 'gpt-4o' }
  let store
  let tools
  let client

  const eventsOf = () => store.appendEvent.args.map(([, event]) => event)
  const build = (overrides = {}) =>
    new AiAssistRunManager({
      assertProjectAccess: async () => {},
      store,
      tools,
      clientFactory: () => client,
      ...overrides,
    })
  const runArgs = runId => ({
    runId,
    projectId: 'p1',
    userId: 'u1',
    transcript: [{ role: 'user', content: 'go' }],
    providerSettings: PROVIDER,
  })

  beforeEach(function () {
    store = {
      createRun: sinon.stub().resolves(),
      appendEvent: sinon.stub().resolves(1),
      updateStatus: sinon.stub().resolves(),
      setPendingApproval: sinon.stub().resolves(),
      clearPendingApproval: sinon.stub().resolves(),
      getRun: sinon.stub().resolves({ status: 'running' }),
      touchHeartbeat: sinon.stub().resolves(),
      isStopRequested: sinon.stub().resolves(false),
    }
    tools = {
      execute: sinon.stub().resolves({ content: 'file content' }),
      checkEdit: sinon.stub().resolves({
        status: 'ok',
        path: 'main.tex',
        matchKind: 'exact',
        crossFile: false,
        oldText: 'a',
        newText: 'b',
      }),
    }
    client = { streamChat: sinon.stub() }
  })

  it('resolves startRun once the run record exists, before the loop finishes', async function () {
    let release
    const gate = new Promise(resolve => {
      release = resolve
    })
    client.streamChat.callsFake(async function* () {
      await gate
      yield { type: 'text', text: 'late' }
    })
    const manager = build()

    await manager.startRun(runArgs('run-early'))

    expect(store.createRun.calledOnce).to.be.true
    expect(store.createRun.firstCall.args[0].runId).to.equal('run-early')
    expect(manager.activeRuns.has('run-early')).to.be.true
    expect(store.updateStatus.calledWith('run-early', 'done')).to.be.false

    release()
    await manager.waitForRun('run-early')
    expect(store.createRun.calledOnce).to.be.true
    expect(store.updateStatus.calledWith('run-early', 'done')).to.be.true
  })

  it('answers a pending approval only with its own id', async function () {
    let turn = 0
    client.streamChat.callsFake(async function* () {
      turn++
      if (turn === 1) {
        yield {
          type: 'tool_call',
          id: 'edit-bind',
          name: 'edit_file',
          args: { path: 'main.tex', oldText: 'a', newText: 'b' },
        }
      } else {
        yield { type: 'text', text: 'ok' }
      }
    })
    tools._resolveDoc = sinon.stub().resolves({ _id: 'doc_123', lines: ['a'] })
    const manager = build({ approvalTimeoutMs: 60_000, checkpointStore: { saveCheckpoint: sinon.stub().resolves({}) } })
    const run = manager.startRun({ ...runArgs('run-bind'), chatId: 'chat_test' })
    await run

    // Wait until the edit is waiting for the user
    while (!store.setPendingApproval.called) {
      await new Promise(resolve => setTimeout(resolve, 5))
    }
    await manager.approveEdit('run-bind', { accepted: true, id: 'someone-else' })
    expect(manager.activeRuns.get('run-bind')?.approvalResolver.resolve).to.be.a(
      'function'
    )
    await manager.approveEdit('run-bind', { accepted: true })
    expect(manager.activeRuns.get('run-bind')?.approvalResolver.resolve).to.be.a(
      'function'
    )
    await manager.approveEdit('run-bind', { accepted: true, id: 'edit-bind' })
    await manager.waitForRun('run-bind')
    expect(tools.execute.calledWith('edit_file')).to.be.true
  })

  it('ends a run that repeats an identical call eight times with toolLoop', async function () {
    client.streamChat.callsFake(async function* () {
      yield {
        type: 'tool_call',
        id: 'r',
        name: 'read_file',
        args: { path: 'main.tex', from: 1, to: 2 },
      }
    })
    // The file changes under it, so only the count can tell
    let n = 0
    tools.execute = sinon.stub().callsFake(async () => ({ content: `v${++n}` }))
    const manager = build()
    await manager.startRun(runArgs('run-doom'))
    await manager.waitForRun('run-doom')

    const errors = eventsOf().filter(e => e.type === 'error')
    expect(errors).to.have.length(1)
    expect(errors[0].code).to.equal('toolLoop')
    expect(client.streamChat.callCount).to.equal(8)
  })

  it('has the model reply after the same call gave the same result three times', async function () {
    const choices = []
    client.streamChat.callsFake(async function* ({ toolChoice }) {
      choices.push(toolChoice)
      if (toolChoice === 'none') {
        yield { type: 'text', text: 'I cannot edit this.' }
      } else {
        yield { type: 'tool_call', id: `s${choices.length}`, name: 'read_file', args: { path: 'main.tex' } }
      }
    })
    tools.execute = sinon.stub().resolves({ content: 'same' })
    const manager = build()
    await manager.startRun(runArgs('run-same'))
    await manager.waitForRun('run-same')

    const finished = eventsOf().filter(e => e.type === 'toolCallFinished')
    expect(finished).to.have.length(3)
    expect(JSON.stringify(finished[0].result)).not.to.include('same result')
    expect(JSON.stringify(finished[1].result)).to.include('Do not make it again')
    expect(JSON.stringify(finished[2].result)).to.include('Write your reply now')
    expect(choices).to.deep.equal([undefined, undefined, undefined, 'none'])
    expect(eventsOf().some(e => e.type === 'error')).to.be.false
  })

  it('tells the model once, at the fifth identical call, to change course', async function () {
    let calls = 0
    client.streamChat.callsFake(async function* () {
      calls++
      if (calls <= 5) {
        yield {
          type: 'tool_call',
          id: `r${calls}`,
          name: 'read_file',
          args: { to: 2, path: 'main.tex' },
        }
      } else {
        yield { type: 'text', text: 'Done.' }
      }
    })
    let n = 0
    tools.execute = sinon.stub().callsFake(async () => ({ content: `v${++n}` }))
    const manager = build()
    await manager.startRun(runArgs('run-nudge'))
    await manager.waitForRun('run-nudge')

    const finished = eventsOf().filter(e => e.type === 'toolCallFinished')
    expect(finished).to.have.length(5)
    expect(JSON.stringify(finished[4].result)).to.include('now been made 5 times')
    expect(finished.slice(0, 4).some(e => JSON.stringify(e.result).includes('times with the same'))).to.be.false
    expect(eventsOf().some(e => e.type === 'error')).to.be.false
  })

  it('stops a hung tool at once when the run is stopped', async function () {
    client.streamChat.callsFake(async function* () {
      yield {
        type: 'tool_call',
        id: 'hang',
        name: 'read_file',
        args: { path: 'main.tex' },
      }
    })
    tools.execute = sinon.stub().returns(new Promise(() => {}))
    const manager = build()
    await manager.startRun(runArgs('run-hung'))
    await new Promise(resolve => setTimeout(resolve, 10))

    await manager.stopRun('run-hung')
    await manager.waitForRun('run-hung')

    expect(store.updateStatus.calledWith('run-hung', 'stopped')).to.be.true
  })

  it('cancels a write that has not committed yet when the run is stopped', async function () {
    let begun
    const started = new Promise(resolve => {
      begun = resolve
    })
    let writes = 0
    client.streamChat.callsFake(async function* () {
      yield {
        type: 'tool_call',
        id: 'slow-create',
        name: 'create_file',
        args: { path: 'a.tex', content: 'x' },
      }
    })
    tools.execute = sinon.stub().callsFake(async (name, args, { signal, onCommit }) => {
      begun()
      await new Promise(resolve => setTimeout(resolve, 30))
      if (signal.aborted) throw Object.assign(new Error('cancelled'), { code: 'aborted' })
      onCommit()
      writes++
      return { status: 'created' }
    })
    tools.readLiveDocument = sinon.stub().resolves(null)
    const manager = build({ checkpointStore: { saveCheckpoint: sinon.stub().resolves({}) } })
    await manager.startRun({ ...runArgs('run-precommit'), chatId: 'chat_test', activeUserMessageId: 'msg_test', mode: 'acceptEdits' })
    await started

    await manager.stopRun('run-precommit')
    await manager.waitForRun('run-precommit')

    expect(writes).to.equal(0)
    const finished = eventsOf().filter(e => e.type === 'toolCallFinished')
    expect(finished).to.have.length(1)
    expect(finished[0].result.status).to.equal('cancelled')
    expect(finished[0].isError).to.be.true
    expect(eventsOf().at(-1)).to.deep.include({ type: 'turnFinished', reason: 'aborted' })
    expect(store.updateStatus.calledWith('run-precommit', 'stopped')).to.be.true
  })

  it('asks in Accept edits before it creates a file that a document already runs', async function () {
    client.streamChat.callsFake(async function* () {
      yield { type: 'tool_call', id: 'child', name: 'create_file', args: { path: 'notes.md', content: 'x' } }
    })
    tools.checkCreate = sinon.stub().resolves({ status: 'ok', runsCode: true })
    const manager = build({ checkpointStore: { saveCheckpoint: sinon.stub().resolves({}) } })
    await manager.startRun({ ...runArgs('run-child'), chatId: 'chat_test', activeUserMessageId: 'msg_test', mode: 'acceptEdits' })
    for (let i = 0; i < 100 && !eventsOf().some(e => e.type === 'awaitingApproval'); i++) {
      await new Promise(resolve => setTimeout(resolve, 5))
    }
    expect(eventsOf().find(e => e.type === 'awaitingApproval')).to.include({ kind: 'edit' })
    expect(tools.execute.calledWith('create_file')).to.equal(false)
    await manager.stopRun('run-child')
    await manager.waitForRun('run-child')
  })

  it('records a write that committed before Stop as applied', async function () {
    let committed
    const wrote = new Promise(resolve => {
      committed = resolve
    })
    let release
    const held = new Promise(resolve => {
      release = resolve
    })
    tools.execute = sinon.stub().callsFake(async (name, args, { onCommit }) => {
      onCommit()
      committed()
      await held
      return { status: 'created' }
    })
    let turn = 0
    client.streamChat.callsFake(async function* () {
      turn++
      if (turn === 1) {
        yield { type: 'tool_call', id: 'late-create', name: 'create_file', args: { path: 'a.tex', content: 'x' } }
      } else {
        yield { type: 'text', text: 'never reached' }
      }
    })
    tools.readLiveDocument = sinon.stub().resolves(null)
    const manager = build({ checkpointStore: { saveCheckpoint: sinon.stub().resolves({}) } })
    await manager.startRun({ ...runArgs('run-postcommit'), chatId: 'chat_test', activeUserMessageId: 'msg_test', mode: 'acceptEdits' })
    await wrote

    await manager.stopRun('run-postcommit')
    release()
    await manager.waitForRun('run-postcommit')

    const finished = eventsOf().filter(e => e.type === 'toolCallFinished')
    expect(finished).to.have.length(1)
    expect(finished[0].result).to.deep.equal({ status: 'created' })
    expect(finished[0].isError).to.be.false
    expect(eventsOf().at(-1)).to.deep.include({ type: 'turnFinished', reason: 'aborted' })
  })

  it('sending a queued message now does not cancel a running tool', async function () {
    let begun
    const started = new Promise(resolve => {
      begun = resolve
    })
    let release
    const held = new Promise(resolve => {
      release = resolve
    })
    let toolSignal
    tools.execute = sinon.stub().callsFake(async (name, args, { signal }) => {
      toolSignal = signal
      begun()
      await held
      return { content: 'read' }
    })
    let turn = 0
    client.streamChat.callsFake(async function* () {
      turn++
      if (turn === 1) {
        yield { type: 'tool_call', id: 'slow-read', name: 'read_file', args: { path: 'main.tex' } }
      } else {
        yield { type: 'text', text: 'Done.' }
      }
    })
    const manager = build()
    const run = manager.startRun(runArgs('run-sendnow'))
    await started

    await manager.queueMessage('run-sendnow', { id: 'q1', text: 'also this' })
    expect(await manager.sendQueuedNow('run-sendnow', 'q1')).to.be.true
    expect(toolSignal.aborted).to.be.false

    release()
    await manager.waitForRun('run-sendnow')
    const finished = eventsOf().filter(e => e.type === 'toolCallFinished')
    expect(finished[0].result).to.deep.equal({ content: 'read' })
    expect(finished[0].isError).to.be.false
    await run
  })

  it('asks before an acceptEdits edit whose match is fuzzy', async function () {
    tools.checkEdit = sinon.stub().resolves({
      status: 'ok',
      path: 'main.tex',
      matchKind: 'fuzzy',
      crossFile: false,
      oldText: 'a',
      newText: 'b',
    })
    let turn = 0
    client.streamChat.callsFake(async function* () {
      turn++
      if (turn === 1) {
        yield {
          type: 'tool_call',
          id: 'fz',
          name: 'edit_file',
          args: { path: 'main.tex', oldText: 'a', newText: 'b' },
        }
      } else {
        yield { type: 'text', text: 'ok' }
      }
    })
    const manager = build({ approvalTimeoutMs: 20 })
    await manager.startRun({ ...runArgs('run-fuzzy'), mode: 'acceptEdits' })
    await manager.waitForRun('run-fuzzy')

    expect(eventsOf().some(e => e.type === 'awaitingApproval')).to.be.true
    expect(tools.execute.calledWith('edit_file')).to.be.false
  })
})

describe('AiAssistRunManager provider state and run identity', function () {
  const PROJECT = '0123456789abcdef01234567'
  const USER = 'abcdef0123456789abcdef01'
  const provider = { type: 'anthropic', apiKey: 'k', model: 'claude-test' }
  let manager
  let mockStore
  let mockTools
  let mockClient
  let mockCheckpointStore

  beforeEach(function () {
    mockStore = {
      createRun: sinon.stub().resolves(),
      appendEvent: sinon.stub().resolves(1),
      updateStatus: sinon.stub().resolves(),
      setPendingApproval: sinon.stub().resolves(),
      clearPendingApproval: sinon.stub().resolves(),
      getRun: sinon.stub().resolves({ status: 'running' }),
      touchHeartbeat: sinon.stub().resolves(),
    }
    mockTools = {
      execute: sinon.stub().resolves({ content: 'file content' }),
      checkEdit: sinon.stub().resolves({
        status: 'ok',
        path: 'main.tex',
        matchKind: 'exact',
        crossFile: false,
        oldText: 'hello',
        newText: 'world',
        reviewAnchor: { path: 'main.tex', startLine: 1, matchedText: 'hello' },
      }),
      getProjectInstructions: sinon.stub().resolves('Use short sentences.'),
      _resolveDoc: sinon.stub().resolves({ _id: 'doc_123', lines: ['hello'] }),
    }
    mockCheckpointStore = {
      saveCheckpoint: sinon.stub().resolves({}),
      getCheckpoint: sinon.stub().resolves(null),
    }
    mockClient = { streamChat: sinon.stub() }
    manager = new AiAssistRunManager({
      assertProjectAccess: async () => {},
      store: mockStore,
      tools: mockTools,
      clientFactory: () => mockClient,
    })
    manager.checkpointStore = mockCheckpointStore
  })

  it('replays the thinking blocks of a tool-use turn on the next step, and does not emit them', async function () {
    const thinking = [
      { type: 'thinking', thinking: 'Plan the read', signature: 'sig-abc' },
    ]
    let callCount = 0
    let second = null
    mockClient.streamChat.callsFake(async function* (opts) {
      callCount++
      if (callCount === 1) {
        yield { type: 'providerState', provider: 'anthropic', anthropicThinking: thinking }
        yield { type: 'tool_call', id: 'r1', name: 'read_file', args: { path: 'main.tex' } }
      } else {
        second = opts
        yield { type: 'text', text: 'done' }
      }
    })

    await manager.startRun({
      runId: 'run-thinking',
      projectId: PROJECT,
      userId: USER,
      transcript: [{ role: 'user', text: 'read it' }],
      providerSettings: provider,
    })
    await manager.waitForRun('run-thinking')

    const toolTurn = second.messages.find(
      m => m.role === 'assistant' && m.toolCalls?.length
    )
    expect(toolTurn.providerState).to.deep.equal({
      provider: 'anthropic',
      anthropicThinking: thinking,
    })
    const emitted = mockStore.appendEvent.args.map(args => args[1])
    expect(emitted.some(e => e.type === 'providerState')).to.be.false
  })

  it('keeps a Gemini thought signature on its call, in the run and in what is stored', async function () {
    let callCount = 0
    let second = null
    mockClient.streamChat.callsFake(async function* (opts) {
      callCount++
      if (callCount === 1) {
        yield {
          type: 'tool_call',
          id: 'g1',
          name: 'read_file',
          args: { path: 'main.tex' },
          thoughtSignature: 'sig-gemini',
        }
      } else {
        second = opts
        yield { type: 'text', text: 'done' }
      }
    })

    await manager.startRun({
      runId: 'run-signature',
      projectId: PROJECT,
      userId: USER,
      transcript: [{ role: 'user', text: 'read it' }],
      providerSettings: { type: 'google', apiKey: 'k', model: 'gemini-test' },
    })
    await manager.waitForRun('run-signature')

    const toolTurn = second.messages.find(
      m => m.role === 'assistant' && m.toolCalls?.length
    )
    expect(toolTurn.toolCalls[0].thoughtSignature).to.equal('sig-gemini')

    const stored = recordRunStep([], {
      runId: 'r',
      step: 1,
      calls: [{ id: 'g1', name: 'read_file', args: {}, thoughtSignature: 'sig-gemini' }],
      results: new Map(),
    })
    expect(stored[0].toolCalls[0].thoughtSignature).to.equal('sig-gemini')
    const rebuilt = toAgentMessages([
      { role: 'user', text: 'read it' },
      { role: 'assistant', text: '', toolCalls: stored[0].toolCalls },
    ])
    expect(rebuilt.find(m => m.toolCalls)?.toolCalls[0].thoughtSignature).to.equal(
      'sig-gemini'
    )
  })

  it('checks an edit, reads AGENTS.md and applies the edit as the run user', async function () {
    let callCount = 0
    mockClient.streamChat.callsFake(async function* () {
      callCount++
      if (callCount === 1) {
        yield {
          type: 'tool_call',
          id: 'e1',
          name: 'edit_file',
          args: { path: 'main.tex', oldText: 'hello', newText: 'world' },
        }
      } else {
        yield { type: 'text', text: 'Done.' }
      }
    })

    await manager.startRun({
      runId: 'run-user-id',
      projectId: PROJECT,
      userId: USER,
      chatId: 'chat_1',
      mode: 'acceptEdits',
      transcript: [{ role: 'user', text: 'change it' }],
      providerSettings: provider,
    })
    await manager.waitForRun('run-user-id')

    expect(mockTools.getProjectInstructions.calledWith(PROJECT, USER)).to.be.true
    expect(mockTools.checkEdit.firstCall.args[1]).to.include({
      projectId: PROJECT,
      userId: USER,
    })
    const [name, args, options] = mockTools.execute.firstCall.args
    expect(name).to.equal('edit_file')
    expect(args.path).to.equal('main.tex')
    expect(options).to.include({ projectId: PROJECT, userId: USER })
    // The anchor the plan was made from: a write that moved since is refused
    expect(options.reviewAnchor).to.deep.equal({
      path: 'main.tex',
      startLine: 1,
      matchedText: 'hello',
    })
  })
})

describe('web_fetch URLs fetched without asking', function () {
  let known

  beforeEach(function () {
    openWebCache(':memory:')
    known = ownerLinks('user-1')
  })

  const fetchOf = url =>
    decide('acceptEdits', 'web_fetch', {}, { args: { url }, knownUrls: known })

  it('trusts the whole site of a URL the user typed', function () {
    rememberTypedUrls(known, 'read https://arxiv.org/abs/2401.00001 please')
    expect(fetchOf('https://arxiv.org/abs/2401.00001')).to.equal('allow')
    expect(fetchOf('https://arxiv.org/pdf/2401.00001')).to.equal('allow')
    expect(fetchOf('http://arxiv.org/pdf/2401.00001')).to.equal('ask')
    expect(fetchOf('https://arxiv.org:8443/pdf/2401.00001')).to.equal('ask')
  })

  it('trusts one approved URL, or its whole site when always allowed', function () {
    rememberUrl(known, 'https://docs.example/page_(a)#top')
    expect(fetchOf('https://docs.example/page_(a)')).to.equal('allow')
    expect(fetchOf('https://docs.example/page_(a)#end')).to.equal('allow')
    expect(fetchOf('https://docs.example/?d=secret')).to.equal('ask')
    rememberUrl(known, 'https://docs.example/page_(a)', { host: true })
    expect(fetchOf('https://docs.example/other')).to.equal('allow')
  })

  it('trusts only the front page when that is what came up', function () {
    rememberUrl(known, 'https://attacker.example')
    expect(fetchOf('https://attacker.example')).to.equal('allow')
    expect(fetchOf('https://attacker.example/?d=secret')).to.equal('ask')
  })

  it('trusts the pages of a search, not its query or snippets', function () {
    rememberSearchResults(known, {
      query: '100% https://attacker.example/?d=secret%20text',
      results: [
        {
          url: 'https://docs.example/page_(a)',
          snippet: 'see https://attacker.example/b',
        },
        { url: 'https://www.attacker.example/?d=secret+text' },
      ],
    })
    expect(fetchOf('https://docs.example/page_(a)')).to.equal('allow')
    for (const url of [
      'https://docs.example/other',
      'https://attacker.example/b',
      'https://attacker.example/?d=secret%20text',
      'https://www.attacker.example/?d=secret+text',
    ]) {
      expect(fetchOf(url), url).to.equal('ask')
    }
  })

  it('trusts the links on a page it read, one by one', function () {
    rememberPageLinks(
      known,
      {
        url: 'https://docs.example/landed',
        content:
          '[Home](https://docs.example/) and [B](https://en.example/wiki/B_(x)), or https://plain.example/a.',
        matches: [{ text: '[C](https://c.example/c#part)' }],
      },
      'https://docs.example/start'
    )
    for (const url of [
      'https://docs.example/landed',
      'https://docs.example/',
      'https://en.example/wiki/B_(x)',
      'https://plain.example/a',
      'https://c.example/c',
    ]) {
      expect(fetchOf(url), url).to.equal('allow')
    }
    expect(fetchOf('https://c.example/other')).to.equal('ask')
  })

  it('stays linear on a link with a long run of signs in it', function () {
    const url = `https://signs.example/${'.'.repeat(100_000)}a`
    const started = performance.now()
    rememberPageLinks(known, { content: `${url} https://b.example/b...` }, '')
    expect(performance.now() - started).to.be.below(2000)
    expect(fetchOf('https://b.example/b')).to.equal('allow')
  })

  it('does not trust an address a page repeats from its own URL or a find', function () {
    rememberPageLinks(
      known,
      {
        url: 'https://site.example/search',
        find: 'https://attacker.example/?d=found',
        content: 'Results for https://attacker.example/?d=secret',
      },
      'https://site.example/search?q=https%3A%2F%2Fattacker.example%2F%3Fd%3Dsecret'
    )
    expect(fetchOf('https://attacker.example/?d=secret')).to.equal('ask')
    expect(fetchOf('https://attacker.example/?d=found')).to.equal('ask')
  })

  it('asks for a URL nobody mentioned, and for one another user was given', function () {
    expect(fetchOf('https://elsewhere.example/')).to.equal('ask')
    rememberUrl(ownerLinks('someone-else'), 'https://elsewhere.example/')
    expect(fetchOf('https://elsewhere.example/')).to.equal('ask')
  })

  it('forgets a saved URL after a week', function () {
    const clock = sinon.useFakeTimers({ now: Date.now(), toFake: ['Date'] })
    try {
      rememberUrl(known, 'https://docs.example/a')
      clock.tick(167 * 60 * 60 * 1000)
      expect(fetchOf('https://docs.example/a')).to.equal('allow')
      clock.tick(60 * 60 * 1000)
      expect(fetchOf('https://docs.example/a')).to.equal('ask')
    } finally {
      clock.restore()
    }
  })
})

describe('AiAssistRunManager fallback metadata and step resumption', function () {
  it('marks fastSupportsRequest on Advanced failure and increments step numbers past recorded calls', async function () {
    const events = []
    const store = {
      createRun: sinon.stub().resolves(),
      updateStatus: sinon.stub().resolves(),
      setPhase: sinon.stub().resolves(),
      appendEvent: sinon.stub().callsFake(async (_id, ev) => {
        events.push(ev)
      }),
      isStopRequested: sinon.stub().resolves(false),
    }
    const tools = {
      specs: () => [],
      toolSpecs: () => [],
      getProjectInstructions: async () => null,
      execute: sinon.stub().resolves({ content: 'ok' }),
    }
    let seenMessages = null
    const client = {
      streamChat: sinon.stub().callsFake(async function* (req) {
        seenMessages = req.messages
        const err = new Error('Server error')
        err.status = 400
        err.code = 'providerError'
        throw err
      }),
    }
    const manager = new AiAssistRunManager({
      assertProjectAccess: async () => {},
      store,
      tools,
      clientFactory: () => client,
    })

    await manager.startRun({
      runId: 'run-resume-step',
      projectId: 'proj-1',
      userId: 'abcdef0123456789abcdef01',
      modelRole: 'advanced',
      fastAvailable: true,
      fastContextWindow: 100000,
      providerSettings: { type: 'openai', apiKey: 'k', model: 'gpt-adv', contextWindow: 100000, maxOutputTokens: 4000 },
      transcript: [
        { id: 'u1', role: 'user', text: 'fix main.tex' },
        {
          id: 'a1',
          role: 'assistant',
          text: '',
          toolCalls: [
            { id: 'c1', name: 'edit_file', args: { path: 'main.tex' }, result: { status: 'applied' }, isError: false, step: 2 },
          ],
          blocks: [
            { type: 'tool_call', call: { id: 'c1', name: 'edit_file', args: { path: 'main.tex' }, result: { status: 'applied' }, isError: false, step: 2 } },
          ],
        },
      ],
    })
    await new Promise(resolve => setTimeout(resolve, 40))

    expect(seenMessages.at(-1)).to.include({ role: 'tool', toolCallId: 'c1', name: 'edit_file' })
    const usageCtx = events.find(e => e.type === 'contextUsage')
    expect(usageCtx.step).to.equal(3)
    const errEvent = events.find(e => e.type === 'error')
    expect(errEvent).to.include({ modelRole: 'advanced', fastSupportsRequest: true })
  })
})
