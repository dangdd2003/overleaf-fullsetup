import { describe, it, beforeEach, afterEach, vi } from 'vitest'
const overridesForTest = vi.hoisted(() => vi.fn().mockResolvedValue({}))
vi.mock('../../../../../app/src/Features/Subscription/AdminFeatureOverride.mjs', async importOriginal => ({
  ...await importOriginal(), getAdminFeatureOverrides: overridesForTest,
}))
import { expect } from 'chai'
import sinon from 'sinon'
import Settings from '@overleaf/settings'
import { AiAssistRunController } from '../../../app/src/AiAssistRunController.mjs'

const USER_ID = '0123456789abcdef01234567'

describe('AiAssistRunController', function () {
  let controller
  let mockManager
  let mockStore
  let fakeSubscriber
  let mockAuthorization

  beforeEach(function () {
    overridesForTest.mockResolvedValue({})
    mockManager = {
      startRun: sinon.stub().resolves(),
      hasActiveRunForChat: sinon.stub().returns(false),
      stopRun: sinon.stub().resolves(),
      approveEdit: sinon.stub().resolves(true),
      queueMessage: sinon.stub().resolves(true),
    }

    mockStore = {
      getRun: sinon
        .stub()
        .resolves({ runId: 'run-1', projectId: 'p1', userId: USER_ID, status: 'running' }),
      getEvents: sinon
        .stub()
        .resolves([{ seq: 1, event: { type: 'text', text: 'hi' } }]),
      addWatcher: sinon.stub().resolves(1),
      removeWatcher: sinon.stub().resolves(0),
      // Per-user run limits read the shared active-runs index
      getActiveRuns: sinon.stub().resolves([]),
      getActiveRunsForUser: sinon.stub().resolves([]),
    }

    fakeSubscriber = {
      listeners: new Map(),
      subscribe: sinon.stub().callsFake(async (channel, listener) => {
        fakeSubscriber.listeners.set(channel, listener)
        return fakeSubscriber.release
      }),
      release: sinon.stub(),
    }

    // The legacy run routes name no project; access is checked on the run's own project
    mockAuthorization = {
      canUserReadProject: sinon.stub().resolves(true),
      canUserWriteProjectContent: sinon.stub().resolves(true),
      canUserWriteOrReviewProjectContent: sinon.stub().resolves(true),
    }

    controller = new AiAssistRunController({
      manager: mockManager,
      store: mockStore,
      subscriber: fakeSubscriber,
      authorization: mockAuthorization,
      providerStore: { getInternalWebSearch: sinon.stub().resolves(null), getInternal: sinon.stub().resolves({ type: 'openai', baseUrl: 'https://api.openai.com/v1', model: 'server-model', apiKey: 'server-key' }) },
      creditService: { getCredits: sinon.stub().resolves({ remaining: 100 }) },
    })
  })

  it('starts suggest-fix without a chat and forces manual mode', async function () {
    const req = { params: { Project_id: 'proj-1' }, session: { user: { _id: USER_ID } },
      body: { source: 'suggest-fix', mode: 'acceptEdits', transcript: [{ role: 'user', content: 'fix' }] } }
    const res = { json: sinon.stub(), status: sinon.stub().returnsThis() }
    await controller.createRun(req, res)
    expect(mockManager.startRun.firstCall.args[0]).to.include({ source: 'suggest-fix', mode: 'manual' })
    expect(res.json.firstCall.args[0].runId).to.be.a('string')
    req.body.chatId = 'chat-1'
    await controller.createRun(req, res)
    expect(res.status.calledWith(400)).to.be.true
  })

  describe('comments, tracked changes and history', function () {
    const start = async (body = {}) => {
      const res = { json: sinon.stub(), status: sinon.stub().returnsThis() }
      await controller.createRun({
        params: { Project_id: 'proj-1' },
        session: { user: { _id: USER_ID } },
        body: { transcript: [{ role: 'user', content: 'hi' }], ...body },
      }, res)
      return res
    }

    it('passes the time zone of the user on, and refuses one that does not exist', async function () {
      await start({ timeZone: 'Asia/Ho_Chi_Minh' })
      expect(mockManager.startRun.firstCall.args[0].timeZone).to.equal('Asia/Ho_Chi_Minh')
      const res = await start({ timeZone: 'Mars/Base' })
      expect(res.status.calledWith(400)).to.be.true
      expect(mockManager.startRun.calledOnce).to.be.true
    })

    it('marks the run of a Reviewer, who cannot start a fix run', async function () {
      await start()
      expect(mockManager.startRun.firstCall.args[0]).not.to.have.property('reviewOnly')
      mockAuthorization.canUserWriteProjectContent.resolves(false)
      await start()
      expect(mockManager.startRun.secondCall.args[0].reviewOnly).to.equal(true)
      expect(mockManager.startRun.secondCall.args[0]).not.to.have.property('viewOnly')
      const res = await start({ source: 'suggest-fix' })
      expect(res.status.calledWith(403)).to.be.true
      expect(mockManager.startRun.calledTwice).to.be.true
    })

    it('starts the run of a viewer, marked as view-only', async function () {
      mockAuthorization.canUserWriteProjectContent.resolves(false)
      mockAuthorization.canUserWriteOrReviewProjectContent.resolves(false)
      await start()
      expect(mockManager.startRun.firstCall.args[0]).to.include({ reviewOnly: true, viewOnly: true })
    })

    it('follows the site admin file editing switch for a fix run', async function () {
      overridesForTest.mockResolvedValue({ editingTools: false })
      const res = await start({ source: 'suggest-fix' })
      expect(res.status.calledWith(403)).to.be.true
      expect(res.json.firstCall.args[0].code).to.equal('toolTurnedOff')
      expect(mockManager.startRun.called).to.be.false
      overridesForTest.mockResolvedValue({ editingTools: true })
      await start({ source: 'suggest-fix' })
      expect(mockManager.startRun.calledOnce).to.be.true
    })
  })

  it('creates run and responds with runId', async function () {
    const req = {
      params: { Project_id: 'proj-1' },
      session: { user: { _id: USER_ID } },
      body: {
        transcript: [{ role: 'user', content: 'test' }],
        providerSettings: { type: 'openai', apiKey: 'key', model: 'gpt-4o' },
      },
    }
    const res = {
      json: sinon.stub(),
      status: sinon.stub().returnsThis(),
    }

    await controller.createRun(req, res)
    expect(res.json.calledOnce).to.be.true
    const responseData = res.json.firstCall.args[0]
    expect(responseData.runId).to.be.a('string')
    expect(mockManager.startRun.calledOnce).to.be.true
  })

  it('keeps None when an Advanced run falls back to a different Fast provider', async function () {
    const fast = { type: 'google', baseUrl: 'https://generativelanguage.googleapis.com/v1beta', model: 'gemini-2.5-flash' }
    controller.providerStore.getInternal.onFirstCall().resolves(null).onSecondCall().resolves(fast)
    await controller.createRun({
      params: { Project_id: 'proj-1' },
      session: { user: { _id: USER_ID } },
      body: {
        chatModel: 'advanced',
        transcript: [{ role: 'user', content: 'hi' }],
        providerSettings: { type: 'anthropic', reasoningEffort: 'none' },
      },
    }, { json: sinon.stub(), status: sinon.stub().returnsThis() })
    expect(mockManager.startRun.firstCall.args[0].providerSettings).to.deep.equal({
      ...fast, reasoningEffort: 'none',
    })
  })

  it('retries a second run after delayed history persistence without losing the prior reply', async function () {
    const firstUser = { id: 'u1', role: 'user', content: 'first' }
    const reply = { id: 'a1', role: 'assistant', content: 'stored reply' }
    const secondUser = { id: 'u2', role: 'user', content: 'second' }
    let stored = { transcript: [firstUser] }
    controller.chatHistoryStore = { getChat: sinon.stub().callsFake(async () => stored) }
    const request = (transcript, webSearchEnabled) => ({
      params: { Project_id: 'proj-1' },
      session: { user: { _id: USER_ID } },
      body: { chatId: 'chat-1', transcript, webSearchEnabled },
    })
    const response = () => ({ status: sinon.stub().returnsThis(), json: sinon.stub() })
    const first = response()
    await controller.createRun(request([firstUser], false), first)
    expect(mockManager.startRun.calledOnce).to.be.true
    expect(mockManager.startRun.firstCall.args[0].webSearchEnabled).to.equal(false)

    const clientReply = { ...reply, content: 'untrusted replacement' }
    const secondRequest = request([firstUser, clientReply, secondUser], true)
    const conflict = response()
    await controller.createRun(secondRequest, conflict)
    expect(conflict.status.calledWith(409)).to.be.true
    expect(conflict.json.firstCall.args[0].code).to.equal('chatHistoryConflict')
    expect(mockManager.startRun.calledOnce).to.be.true

    // The follow-up still sees the old snapshot on its first read. The save
    // becomes visible on the bounded reread, before a new run is created.
    controller.chatHistoryStore.getChat.callsFake(async () => {
      const snapshot = stored
      stored = { transcript: [firstUser, reply] }
      return snapshot
    })
    const retry = response()
    await controller.createRun(secondRequest, retry)
    expect(mockManager.startRun.calledTwice).to.be.true
    expect(mockManager.startRun.secondCall.args[0].transcript).to.deep.equal([firstUser, reply, secondUser])
    expect(mockManager.startRun.secondCall.args[0].webSearchEnabled).to.equal(true)
  })

  it('rejects missing compact entries even when the chat is not yet stored', async function () {
    controller.chatHistoryStore = { getChat: sinon.stub().resolves(null) }
    const res = { status: sinon.stub().returnsThis(), json: sinon.stub() }
    await controller.createRun({
      params: { Project_id: 'proj-1' }, session: { user: { _id: USER_ID } },
      body: { chatId: 'chat-1', transcript: [{ id: 'c1', role: 'compact', createdAt: 1700000000000, trigger: 'manual', summary: 'summary', ledger: { userMessages: [{ id: 'u0', text: 'first' }] }, preTokens: 900, postTokens: 200, summarizedEntries: 2, durationMs: 10, retention: { score: 1, checked: 0, missing: [], repaired: false } }, { role: 'user', content: 'next' }] },
    }, res)
    expect(res.status.calledWith(409)).to.be.true
    expect(mockManager.startRun.called).to.be.false
  })

  for (const [chatModel, kind, expected] of [
    [undefined, 'chat', 'advanced'], ['advanced', 'chat', 'advanced'], ['fast', 'chat', 'fast'],
    ['advanced', 'compact', 'advanced'], ['fast', 'compact', 'fast'],
  ]) {
    it(`routes ${kind} with ${chatModel ?? 'default'} to ${expected}`, async function () {
      controller.providerStore.getInternal.callsFake(async ({ fast }) => ({
        type: 'openai', model: fast ? 'small' : 'large', contextWindow: fast ? 128000 : 1000000,
      }))
      const res = { status: sinon.stub().returnsThis(), json: sinon.stub() }
      await controller.createRun({ params: { Project_id: 'proj-1' }, session: { user: { _id: USER_ID } },
        body: { chatModel, kind, providerSettings: { contextWindow: 1000000 },
          transcript: [{ role: 'user', text: 'Help' }] } }, res)
      const run = mockManager.startRun.firstCall.args[0]
      expect(run.modelRole).to.equal(expected)
      expect(run.providerSettings.contextWindow).to.equal(expected === 'fast' ? 128000 : 1000000)
      expect(controller.providerStore.getInternal.firstCall.args[0]).to.deep.equal({
        fast: expected === 'fast', strictFast: expected === 'fast',
      })
    })
  }

  it('prefers Advanced for suggest-fix despite a Fast chat selection', async function () {
    controller.providerStore.getInternal.callsFake(async ({ fast }) => ({
      type: 'openai', model: fast ? 'small' : 'large', contextWindow: 128000,
    }))
    const res = { status: sinon.stub().returnsThis(), json: sinon.stub() }
    await controller.createRun({ params: { Project_id: 'proj-1' }, session: { user: { _id: USER_ID } },
      body: { source: 'suggest-fix', chatModel: 'fast', transcript: [{ role: 'user', text: 'Help' }] } }, res)
    expect(mockManager.startRun.firstCall.args[0].modelRole).to.equal('advanced')
  })

  it('starts a suggest-fix run for every account', async function () {
    controller.providerStore.getInternal.callsFake(async ({ fast }) => ({
      type: 'openai', model: fast ? 'small' : 'large', contextWindow: 128000,
    }))
    const res = { status: sinon.stub().returnsThis(), json: sinon.stub() }
    await controller.createRun({ params: { Project_id: 'proj-1' }, session: { user: { _id: USER_ID } },
      body: { source: 'suggest-fix', transcript: [{ role: 'user', text: 'Fix' }] } }, res)
    expect(mockManager.startRun.calledOnce).to.equal(true)
    expect(res.status.called).to.equal(false)
  })

  it('falls back to configured Fast when Advanced is absent and marks fallbackFrom', async function () {
    controller.providerStore.getInternal.callsFake(async ({ fast }) =>
      fast ? { type: 'openai', model: 'small', contextWindow: 128000 } : null
    )
    const res = { status: sinon.stub().returnsThis(), json: sinon.stub() }
    await controller.createRun({ params: { Project_id: 'proj-1' }, session: { user: { _id: USER_ID } },
      body: { transcript: [{ role: 'user', text: 'Help' }] } }, res)
    const run = mockManager.startRun.firstCall.args[0]
    expect(run.modelRole).to.equal('fast')
    expect(run.fallbackFrom).to.equal('advanced')
    expect(run.providerSettings.model).to.equal('small')
  })

  it('routes suggest-fix to Fast for one request when modelOverride is fast', async function () {
    controller.providerStore.getInternal.callsFake(async ({ fast }) => ({
      type: 'openai', model: fast ? 'small' : 'large', contextWindow: 128000,
    }))
    const res = { status: sinon.stub().returnsThis(), json: sinon.stub() }
    await controller.createRun({ params: { Project_id: 'proj-1' }, session: { user: { _id: USER_ID } },
      body: { source: 'suggest-fix', modelOverride: 'fast', transcript: [{ role: 'user', text: 'Help' }] } }, res)
    expect(mockManager.startRun.firstCall.args[0].modelRole).to.equal('fast')
  })

  it('passes fastAvailable and fastContextWindow on Advanced runs', async function () {
    controller.providerStore.getInternal.callsFake(async ({ fast }) => ({
      type: 'openai', model: fast ? 'small' : 'large', contextWindow: fast ? 32000 : 128000,
    }))
    const res = { status: sinon.stub().returnsThis(), json: sinon.stub() }
    await controller.createRun({ params: { Project_id: 'proj-1' }, session: { user: { _id: USER_ID } },
      body: { transcript: [{ role: 'user', text: 'Help' }] } }, res)
    const run = mockManager.startRun.firstCall.args[0]
    expect(run.modelRole).to.equal('advanced')
    expect(run.fastAvailable).to.equal(true)
    expect(run.fastContextWindow).to.equal(32000)
  })

  describe('queueMessage', function () {
    const reply = () => {
      const res = {
        statusCode: 200,
        body: null,
        status(code) {
          this.statusCode = code
          return this
        },
        json(payload) {
          this.body = payload
          return this
        },
      }
      return res
    }

    it('hands a message to a run that is still going', async function () {
      const res = reply()
      await controller.queueMessage(
        {
          params: { Project_id: 'p1', runId: 'run-1' },
          session: { user: { _id: USER_ID } },
          body: { id: 'q1', text: 'also check refs', contextText: '<ctx/>' },
        },
        res
      )

      expect(res.statusCode).to.equal(200)
      expect(mockManager.queueMessage.calledOnce).to.be.true
      expect(mockManager.queueMessage.firstCall.args[0]).to.equal('run-1')
      expect(mockManager.queueMessage.firstCall.args[1]).to.deep.equal({
        id: 'q1',
        text: 'also check refs',
        contextText: '<ctx/>',
      })
    })

    it('hands a message with images to a run that is still going', async function () {
      const res = reply()
      const sampleImages = [{ mediaType: 'image/png', data: 'iVBORw0KGgo=' }]
      await controller.queueMessage(
        {
          params: { Project_id: 'p1', runId: 'run-1' },
          session: { user: { _id: USER_ID } },
          body: {
            id: 'q1',
            text: 'check this figure',
            contextText: '<ctx/>',
            images: sampleImages,
          },
        },
        res
      )

      expect(res.statusCode).to.equal(200)
      expect(mockManager.queueMessage.calledOnce).to.be.true
      const queued = mockManager.queueMessage.firstCall.args[1]
      expect(queued.id).to.equal('q1')
      expect(queued.text).to.equal('check this figure')
      expect(queued.contextText).to.equal('<ctx/>')
      expect(queued.images[0].mediaType).to.equal('image/png')
      expect(queued.images[0].data).to.equal('iVBORw0KGgo=')
      expect(queued.images[0].name).to.match(
        /^Overleaf_Capture_\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}\.png$/
      )
    })

    it('answers 409 for a finished run so the client can start a fresh one', async function () {
      mockStore.getRun.resolves({
        runId: 'run-1',
        projectId: 'p1',
        status: 'done',
        userId: USER_ID,
      })
      const res = reply()
      await controller.queueMessage(
        {
          params: { Project_id: 'p1', runId: 'run-1' },
          session: { user: { _id: USER_ID } },
          body: { id: 'q1', text: 'too late' },
        },
        res
      )

      expect(res.statusCode).to.equal(409)
      expect(mockManager.queueMessage.called).to.be.false
    })

    it('rejects an empty message and a cross-project run', async function () {
      const empty = reply()
      await controller.queueMessage(
        { params: { Project_id: 'p1', runId: 'run-1' }, session: { user: { _id: USER_ID } }, body: { text: '   ' } },
        empty
      )
      expect(empty.statusCode).to.equal(400)

      const crossProject = reply()
      await controller.queueMessage(
        {
          params: { Project_id: 'other', runId: 'run-1' },
          body: { text: 'hi' },
        },
        crossProject
      )
      expect(crossProject.statusCode).to.equal(403)
      expect(mockManager.queueMessage.called).to.be.false
    })

    it('rejects a non-string contextText with 400 before sizing it', async function () {
      const res = reply()
      await controller.queueMessage(
        {
          params: { Project_id: 'p1', runId: 'run-1' },
          session: { user: { _id: USER_ID } },
          body: { id: 'q1', text: 'hi', contextText: { nested: true } },
        },
        res
      )

      expect(res.statusCode).to.equal(400)
      expect(mockManager.queueMessage.called).to.be.false
    })

    it('answers 409 when a run still marked running has stopped reading its queue', async function () {
      mockManager.queueMessage.resolves(false)
      const res = reply()
      await controller.queueMessage(
        {
          params: { Project_id: 'p1', runId: 'run-1' },
          session: { user: { _id: USER_ID } },
          body: { id: 'q1', text: 'just as it finished' },
        },
        res
      )

      expect(res.statusCode).to.equal(409)
    })

    describe('taking a message back', function () {
      const takeBack = async () => {
        const res = reply()
        await controller.unqueueMessage(
          { params: { Project_id: 'p1', runId: 'run-1', messageId: 'q1' }, session: { user: { _id: USER_ID } } },
          res
        )
        return res
      }

      it('removes a message the run has not read', async function () {
        mockManager.unqueueMessage = sinon.stub().resolves(true)
        const res = await takeBack()
        expect(res.statusCode).to.equal(200)
        expect(mockManager.unqueueMessage.firstCall.args).to.deep.equal([
          'run-1',
          'q1',
        ])
      })

      it('says when the run has already read it', async function () {
        mockManager.unqueueMessage = sinon.stub().resolves(false)
        const res = await takeBack()
        expect(res.statusCode).to.equal(409)
        expect(res.body.reason).to.equal('read')
      })

      it('says when the run has ended', async function () {
        mockManager.unqueueMessage = sinon.stub().resolves(true)
        mockStore.getRun.resolves({
          runId: 'run-1',
          projectId: 'p1',
          status: 'stopped',
          userId: USER_ID,
        })
        const res = await takeBack()
        expect(res.statusCode).to.equal(409)
        expect(res.body.reason).to.equal('ended')
        expect(mockManager.unqueueMessage.called).to.be.false
      })

      it('accepts a request another instance was asked to carry out', async function () {
        mockManager.unqueueMessage = sinon.stub().resolves(null)
        const res = await takeBack()
        expect(res.statusCode).to.equal(200)
      })
    })
  })

  describe('sendQueuedNow', function () {
    const reply = () => {
      const res = {
        statusCode: 200,
        body: null,
        status(code) {
          this.statusCode = code
          return this
        },
        json(payload) {
          this.body = payload
          return this
        },
      }
      return res
    }

    const sendNow = async (params = {}) => {
      const res = reply()
      await controller.sendQueuedNow(
        {
          params: {
            Project_id: 'p1',
            runId: 'run-1',
            messageId: 'q1',
            ...params,
          },
          session: { user: { _id: USER_ID } },
        },
        res
      )
      return res
    }

    beforeEach(function () {
      mockManager.sendQueuedNow = sinon.stub().resolves(true)
    })

    it('404s for an unknown run', async function () {
      mockStore.getRun.resolves(null)
      const res = await sendNow()
      expect(res.statusCode).to.equal(404)
      expect(mockManager.sendQueuedNow.called).to.be.false
    })

    it('403s for a run in another project', async function () {
      const res = await sendNow({ Project_id: 'other-project' })
      expect(res.statusCode).to.equal(403)
      expect(mockManager.sendQueuedNow.called).to.be.false
    })

    it('409s with reason ended for a run that has finished', async function () {
      for (const status of ['done', 'stopped', 'error', 'interrupted']) {
        mockStore.getRun.resolves({
          runId: 'run-1',
          projectId: 'p1',
          status,
          userId: USER_ID,
        })
        const res = await sendNow()
        expect(res.statusCode, status).to.equal(409)
        expect(res.body.reason, status).to.equal('ended')
      }
      expect(mockManager.sendQueuedNow.called).to.be.false
    })

    it('409s with reason read when the run has already read the message', async function () {
      mockManager.sendQueuedNow = sinon.stub().resolves(false)
      const res = await sendNow()
      expect(res.statusCode).to.equal(409)
      expect(res.body.reason).to.equal('read')
    })

    it('passes the run and message ids to the manager and answers 200', async function () {
      const res = await sendNow()
      expect(mockManager.sendQueuedNow.firstCall.args).to.deep.equal([
        'run-1',
        'q1',
      ])
      expect(res.statusCode).to.equal(200)
      expect(res.body).to.deep.equal({ ok: true })
    })

    it('accepts a request another instance was asked to carry out', async function () {
      mockManager.sendQueuedNow = sinon.stub().resolves(null)
      const res = await sendNow()
      expect(res.statusCode).to.equal(200)
      expect(res.body).to.deep.equal({ ok: true })
    })
  })

  it('handles stop run requests', async function () {
    const req = { params: { runId: 'run-1' }, session: { user: { _id: USER_ID } } }
    const res = { json: sinon.stub(), status: sinon.stub().returnsThis() }

    await controller.stopRun(req, res)
    expect(mockManager.stopRun.calledWith('run-1')).to.be.true
    expect(res.json.calledWith({ ok: true })).to.be.true
  })

  it('lets a viewer stop and approve their own run on the legacy routes', async function () {
    mockStore.getRun.resolves({ projectId: 'p1', userId: USER_ID })
    mockAuthorization.canUserWriteProjectContent.resolves(false)
    mockAuthorization.canUserWriteOrReviewProjectContent.resolves(false)
    const req = {
      params: { runId: 'run-1' },
      session: { user: { _id: USER_ID } },
      body: { id: 'call-1', accepted: true },
    }
    const res = { json: sinon.stub(), status: sinon.stub().returnsThis() }

    await controller.stopRun(req, res)
    await controller.approve(req, res)
    expect(res.status.called).to.be.false
    expect(mockManager.stopRun.calledWith('run-1')).to.be.true
    expect(mockManager.approveEdit.calledOnce).to.be.true
  })

  it('refuses a legacy stop from someone who can no longer read the run project', async function () {
    mockStore.getRun.resolves({ projectId: 'p1', userId: 'a'.repeat(24) })
    mockAuthorization.canUserReadProject.resolves(false)
    const req = {
      params: { runId: 'run-1' },
      session: { user: { _id: 'a'.repeat(24) } },
    }
    const res = { json: sinon.stub(), status: sinon.stub().returnsThis() }

    await controller.stopRun(req, res)
    expect(mockManager.stopRun.called).to.be.false
    expect(res.status.calledWith(403)).to.be.true
    expect(mockAuthorization.canUserReadProject.calledWith(
      'a'.repeat(24), 'p1'
    )).to.be.true
  })

  it('refuses to start a run without a logged-in ObjectId user', async function () {
    const res = { json: sinon.stub(), status: sinon.stub().returnsThis() }
    await controller.createRun(
      {
        params: { Project_id: 'proj-1' },
        session: { user: { _id: 'not-an-object-id' } },
        body: {
          transcript: [{ role: 'user', content: 'test' }],
          providerSettings: { type: 'openai', apiKey: 'key', model: 'gpt-4o' },
        },
      },
      res
    )
    expect(res.status.calledWith(403)).to.be.true
    expect(mockManager.startRun.called).to.be.false
  })

  it('refuses a legacy stream from someone who cannot read the run project', async function () {
    mockStore.getRun.resolves({ projectId: 'p1', userId: 'a'.repeat(24) })
    mockAuthorization.canUserReadProject.resolves(false)
    const req = {
      params: { runId: 'run-1' },
      query: {},
      session: { user: { _id: 'a'.repeat(24) } },
      on: sinon.stub(),
    }
    const res = {
      json: sinon.stub(),
      status: sinon.stub().returnsThis(),
      write: sinon.stub(),
      end: sinon.stub(),
    }

    await controller.streamRun(req, res)
    expect(fakeSubscriber.subscribe.called).to.be.false
    expect(res.status.calledWith(403)).to.be.true
  })

  it('answers 410 for a finished run whose events have expired, so the panel stops waiting', async function () {
    mockStore.getRun.resolves({ projectId: 'p1', userId: USER_ID, status: 'done' })
    mockStore.hasEvents = sinon.stub().resolves(false)
    const req = {
      params: { Project_id: 'p1', runId: 'run-1' },
      query: {},
      session: { user: { _id: USER_ID } },
      on: sinon.stub(),
    }
    const res = {
      json: sinon.stub(),
      status: sinon.stub().returnsThis(),
      write: sinon.stub(),
    }

    await controller.streamRun(req, res)
    expect(res.status.calledWith(410)).to.be.true
    expect(res.write.called).to.be.false
    expect(fakeSubscriber.subscribe.called).to.be.false
  })

  it('handles approve requests', async function () {
    const req = {
      params: { runId: 'run-1' },
      body: { accepted: true, id: 'edit-1' },
      session: { user: { _id: USER_ID } },
    }
    const res = { json: sinon.stub(), status: sinon.stub().returnsThis() }

    await controller.approve(req, res)
    expect(mockManager.approveEdit.calledWith('run-1', { accepted: true, id: 'edit-1' })).to
      .be.true
    expect(res.json.calledWith({ ok: true })).to.be.true
  })

  it('rejects an approval without an id before calling the manager', async function () {
    const req = { params: { runId: 'run-1' }, body: { accepted: true }, session: { user: { _id: USER_ID } } }
    const res = { json: sinon.stub(), status: sinon.stub().returnsThis() }
    await controller.approve(req, res)
    expect(res.status.calledWith(409)).to.be.true
    expect(mockManager.approveEdit.called).to.be.false
  })

  for (const body of [
    { id: 'edit-1', accepted: 'false' },
    { id: 'edit-1', accepted: true, always: 'false' },
    { id: 'edit-1' },
    { id: 'edit-1', accepted: true, revise: true, note: 'change' },
    { id: 'edit-1', accepted: false, revise: true, note: '  ' },
    { id: 'edit-1', accepted: false, revise: 'true', note: 'change' },
  ]) {
    it(`rejects malformed approval flags ${JSON.stringify(body)}`, async function () {
      const req = { params: { runId: 'run-1' }, body, session: { user: { _id: USER_ID } } }
      const res = { json: sinon.stub(), status: sinon.stub().returnsThis() }
      await controller.approve(req, res)
      expect(res.status.calledWith(409)).to.be.true
      expect(mockManager.approveEdit.called).to.be.false
    })
  }

  it('returns conflict for an approval the manager did not accept', async function () {
    mockManager.approveEdit.resolves(false)
    const req = { params: { runId: 'run-1' }, body: { accepted: true, id: 'stale' }, session: { user: { _id: USER_ID } } }
    const res = { json: sinon.stub(), status: sinon.stub().returnsThis() }
    await controller.approve(req, res)
    expect(res.status.calledWith(409)).to.be.true
    expect(res.json.calledWith(sinon.match({ ok: false }))).to.be.true
  })

  it('ignores a request provider pointing at an internal service', async function () {
    const req = {
      params: { Project_id: 'proj-1' },
      session: { user: { _id: USER_ID } },
      body: {
        transcript: [{ role: 'user', content: 'test' }],
        providerSettings: {
          type: 'openai',
          baseUrl: 'http://mongo:27017',
          apiKey: 'key',
        },
      },
    }
    const res = {
      json: sinon.stub(),
      status: sinon.stub().returnsThis(),
    }

    await controller.createRun(req, res)
    expect(mockManager.startRun.calledOnce).to.be.true
    expect(mockManager.startRun.firstCall.args[0].providerSettings.baseUrl).to.equal('https://api.openai.com/v1')
  })

  it('generates runId with 128-bit hex entropy', async function () {
    const req = {
      params: { Project_id: 'proj-1' },
      session: { user: { _id: USER_ID } },
      body: {
        transcript: [{ role: 'user', content: 'test' }],
        providerSettings: { type: 'openai', apiKey: 'key' },
      },
    }
    const res = { json: sinon.stub(), status: sinon.stub().returnsThis() }

    await controller.createRun(req, res)
    const runId = res.json.firstCall.args[0].runId
    // Format: run_<timestamp>_<32 hex chars>
    const parts = runId.split('_')
    expect(parts[0]).to.equal('run')
    expect(parts[2]).to.have.lengthOf(32)
  })

  it('rejects streamRun with 403 when route Project_id does not match run.projectId', async function () {
    const req = {
      params: { Project_id: 'attacker-proj', runId: 'run-1' },
      query: {},
      session: { user: { _id: USER_ID } },
      on: sinon.stub(),
    }
    const res = {
      json: sinon.stub(),
      status: sinon.stub().returnsThis(),
    }

    // mockStore.getRun returns projectId: 'p1'
    await controller.streamRun(req, res)
    expect(res.status.calledWith(403)).to.be.true
    expect(res.json.firstCall.args[0].error).to.include('forbidden')
  })

  it('rejects stopRun with 403 when route Project_id does not match run.projectId', async function () {
    const req = {
      params: { Project_id: 'mismatched-proj', runId: 'run-1' },
      session: { user: { _id: USER_ID } },
    }
    const res = { json: sinon.stub(), status: sinon.stub().returnsThis() }

    await controller.stopRun(req, res)
    expect(res.status.calledWith(403)).to.be.true
    expect(mockManager.stopRun.called).to.be.false
  })

  it('sanitizes non-numeric since parameter in streamRun to 0 and streams catch-up events', async function () {
    const written = []
    const req = {
      params: { Project_id: 'p1', runId: 'run-1' },
      query: { since: 'abc' },
      session: { user: { _id: USER_ID } },
      on: sinon.stub(),
    }
    const res = {
      setHeader: sinon.stub(),
      flushHeaders: sinon.stub(),
      write: sinon.stub().callsFake(chunk => written.push(chunk)),
      end: sinon.stub(),
      json: sinon.stub(),
      status: sinon.stub().returnsThis(),
    }

    mockStore.getEvents.resolves([
      { seq: 1, event: { type: 'text', text: 'replayed event' } },
    ])

    await controller.streamRun(req, res)
    expect(mockStore.getEvents.calledWith('run-1', 0)).to.be.true
    const replayChunk = written.find(chunk => chunk.includes('replayed event'))
    expect(replayChunk, 'Catch-up events must be written even when since is non-numeric').to.exist
  })

  it('rejects approve with 403 when route Project_id does not match run.projectId', async function () {
    const req = {
      params: { Project_id: 'mismatched-proj', runId: 'run-1' },
      body: { accepted: true },
      session: { user: { _id: USER_ID } },
    }
    const res = { json: sinon.stub(), status: sinon.stub().returnsThis() }

    await controller.approve(req, res)
    expect(res.status.calledWith(403)).to.be.true
    expect(mockManager.approveEdit.called).to.be.false
  })

  it('increments watcher count on subscribe and decrements on close', async function () {
    let closeHandler
    const req = {
      params: { Project_id: 'p1', runId: 'run-1' },
      query: {},
      session: { user: { _id: USER_ID } },
      on: sinon.stub().callsFake((event, handler) => {
        if (event === 'close') closeHandler = handler
      }),
    }
    const res = {
      setHeader: sinon.stub(),
      flushHeaders: sinon.stub(),
      write: sinon.stub(),
      end: sinon.stub(),
    }

    await controller.streamRun(req, res)
    expect(fakeSubscriber.subscribe.calledWith('ai-assist:run:run-1:channel'))
      .to.be.true
    expect(mockStore.addWatcher.calledWith('run-1')).to.be.true
    expect(mockStore.removeWatcher.called).to.be.false

    closeHandler()
    expect(mockStore.removeWatcher.calledWith('run-1')).to.be.true
    expect(fakeSubscriber.release.calledOnce).to.be.true
  })

  it('counts a chat followed off screen as a follower, not as an editor watching', async function () {
    let closeHandler
    const req = {
      params: { Project_id: 'p1', runId: 'run-1' },
      query: { watch: '0' },
      session: { user: { _id: USER_ID } },
      on: sinon.stub().callsFake((event, handler) => {
        if (event === 'close') closeHandler = handler
      }),
    }
    const res = {
      setHeader: sinon.stub(),
      flushHeaders: sinon.stub(),
      write: sinon.stub(),
      end: sinon.stub(),
    }

    await controller.streamRun(req, res)
    expect(mockStore.addWatcher.calledWith('run-1', { follower: true })).to.be
      .true

    closeHandler()
    expect(mockStore.removeWatcher.calledWith('run-1', { follower: true })).to
      .be.true
  })

  it('does not increment or decrement watcher count if request closes before subscribe resolves', async function () {
    let resolveSubscribe
    fakeSubscriber.subscribe = sinon.stub().callsFake(
      () =>
        new Promise(resolve => {
          resolveSubscribe = () => resolve(fakeSubscriber.release)
        })
    )

    let closeHandler
    const req = {
      params: { Project_id: 'p1', runId: 'run-1' },
      query: {},
      session: { user: { _id: USER_ID } },
      on: sinon.stub().callsFake((event, handler) => {
        if (event === 'close') closeHandler = handler
      }),
    }
    const res = {
      setHeader: sinon.stub(),
      flushHeaders: sinon.stub(),
      write: sinon.stub(),
      end: sinon.stub(),
    }

    const streamPromise = controller.streamRun(req, res)
    await new Promise(r => setTimeout(r, 0))
    closeHandler()
    resolveSubscribe()
    await streamPromise

    expect(mockStore.addWatcher.called).to.be.false
    expect(mockStore.removeWatcher.called).to.be.false
    // The channel handle obtained after close must still be released.
    expect(fakeSubscriber.release.calledOnce).to.be.true
  })

  it('says when it has sent everything the run had sent before the connection', async function () {
    mockStore.getEvents.resolves([
      { seq: 1, event: { type: 'text', text: 'Reading' } },
      { seq: 2, event: { type: 'text', text: ' main.tex' } },
    ])
    const req = {
      params: { Project_id: 'p1', runId: 'run-1' },
      query: { since: '0' },
      session: { user: { _id: USER_ID } },
      on: sinon.stub(),
    }
    const res = {
      setHeader: sinon.stub(),
      flushHeaders: sinon.stub(),
      write: sinon.stub(),
      end: sinon.stub(),
    }

    await controller.streamRun(req, res)

    const frames = res.write.args.map(([frame]) => frame)
    expect(frames).to.deep.equal([
      `data: ${JSON.stringify({ seq: 1, event: { type: 'text', text: 'Reading' } })}\n\n`,
      `data: ${JSON.stringify({ seq: 2, event: { type: 'text', text: ' main.tex' } })}\n\n`,
      `data: ${JSON.stringify({ caughtUp: true })}\n\n`,
    ])
  })

  for (const [run, event] of [
    [{ status: 'done' }, { type: 'turnFinished', reason: 'stop' }],
    [{ status: 'stopped' }, { type: 'turnFinished', reason: 'aborted' }],
    [{ status: 'interrupted' }, { type: 'turnFinished', reason: 'interrupted' }],
    [
      { status: 'error', error: JSON.stringify({ message: 'It broke' }) },
      { type: 'error', code: 'providerError', message: 'It broke' },
    ],
  ]) {
    it(`tells the panel a run that is ${run.status} has ended when its last event was lost`, async function () {
      mockStore.getEvents.callsFake(async (_id, since) =>
        since < 1 ? [{ seq: 1, event: { type: 'text', text: 'hi' } }] : []
      )
      mockStore.hasEvents = sinon.stub().resolves(true)
      mockStore.getRun.resolves({ runId: 'run-1', projectId: 'p1', userId: USER_ID, ...run })
      const req = {
        params: { Project_id: 'p1', runId: 'run-1' },
        query: { since: '0' },
        session: { user: { _id: USER_ID } },
        on: sinon.stub(),
      }
      const res = {
        setHeader: sinon.stub(),
        flushHeaders: sinon.stub(),
        write: sinon.stub(),
        end: sinon.stub(),
      }

      await controller.streamRun(req, res)

      expect(res.write.lastCall.args[0]).to.equal(`data: ${JSON.stringify({ event })}\n\n`)
      expect(res.end.calledOnce).to.be.true
    })
  }

  it('ends a run whose record was made but which did not start, and frees its chat', async function () {
    mockManager.startRun.rejects(new Error('Reached the max retries per request limit'))
    mockStore.acquireChatRunLock = sinon.stub().resolves(true)
    mockStore.releaseChatRunLock = sinon.stub().resolves()
    mockStore.appendEvent = sinon.stub().resolves(1)
    mockStore.updateStatus = sinon.stub().resolves()
    controller.chatHistoryStore = { getChat: sinon.stub().resolves(null) }
    const res = { json: sinon.stub(), status: sinon.stub().returnsThis() }

    await controller.createRun({
      params: { Project_id: 'proj-1' },
      session: { user: { _id: USER_ID } },
      body: { chatId: 'chat_1', transcript: [{ role: 'user', content: 'hi' }] },
    }, res)

    const { runId } = res.json.firstCall.args[0]
    expect(mockStore.appendEvent.firstCall.args[0]).to.equal(runId)
    expect(mockStore.appendEvent.firstCall.args[1].type).to.equal('error')
    expect(mockStore.updateStatus.calledWith(runId, 'error')).to.be.true
    expect(mockStore.releaseChatRunLock.calledWith('proj-1', USER_ID, 'chat_1', runId)).to.be.true
  })

  it('forwards live pub/sub messages to the SSE response', async function () {
    mockStore.getEvents.resolves([])
    mockStore.getRun.resolves({
      runId: 'run-1',
      projectId: 'p1',
      userId: USER_ID,
      status: 'running',
    })
    const req = {
      params: { Project_id: 'p1', runId: 'run-1' },
      query: {},
      session: { user: { _id: USER_ID } },
      on: sinon.stub(),
    }
    const res = {
      setHeader: sinon.stub(),
      flushHeaders: sinon.stub(),
      write: sinon.stub(),
      end: sinon.stub(),
    }

    await controller.streamRun(req, res)
    const listener = fakeSubscriber.listeners.get('ai-assist:run:run-1:channel')
    listener(JSON.stringify({ seq: 1, event: { type: 'text', text: 'hi' } }))

    expect(
      res.write.calledWith(
        `data: ${JSON.stringify({ seq: 1, event: { type: 'text', text: 'hi' } })}\n\n`
      )
    ).to.be.true
  })

  it('replays stored events instead of skipping ahead when a live message has a gap', async function () {
    mockStore.getEvents.resolves([])
    const req = {
      params: { Project_id: 'p1', runId: 'run-1' },
      query: {},
      session: { user: { _id: USER_ID } },
      on: sinon.stub(),
    }
    const res = {
      setHeader: sinon.stub(),
      flushHeaders: sinon.stub(),
      write: sinon.stub(),
      end: sinon.stub(),
    }

    await controller.streamRun(req, res)
    mockStore.getEvents.resetHistory()
    mockStore.getEvents.resolves([
      { seq: 1, event: { type: 'text', text: 'a' } },
      { seq: 2, event: { type: 'text', text: 'b' } },
    ])
    const listener = fakeSubscriber.listeners.get('ai-assist:run:run-1:channel')
    listener(JSON.stringify({ seq: 2, event: { type: 'text', text: 'b' } }))
    await new Promise(resolve => setTimeout(resolve, 10))

    expect(mockStore.getEvents.calledWith('run-1', 0)).to.be.true
    const frames = res.write.args.map(([frame]) => frame)
    expect(frames).to.include(
      `data: ${JSON.stringify({ seq: 1, event: { type: 'text', text: 'a' } })}\n\n`
    )
    const seq2 = `data: ${JSON.stringify({ seq: 2, event: { type: 'text', text: 'b' } })}\n\n`
    expect(frames.filter(frame => frame === seq2)).to.have.length(1)
  })

  it('accepts createRun with rich transcripts up to maxTranscriptBytes (e.g. 500KB)', async function () {
    const largeText = 'x'.repeat(500000)
    const req = {
      params: { Project_id: 'proj-1' },
      session: { user: { _id: USER_ID } },
      body: {
        transcript: [{ role: 'user', content: largeText }],
        providerSettings: { type: 'openai', apiKey: 'key' },
      },
    }
    const res = {
      json: sinon.stub(),
      status: sinon.stub().returnsThis(),
    }

    await controller.createRun(req, res)
    expect(res.status.called).to.be.false
    expect(res.json.calledOnce).to.be.true
    expect(mockManager.startRun.calledOnce).to.be.true
  })

  it('rejects createRun with 400 when transcript exceeds maxTranscriptBytes', async function () {
    const hugeText = 'x'.repeat(33 * 1024 * 1024)
    const req = {
      params: { Project_id: 'proj-1' },
      session: { user: { _id: USER_ID } },
      body: {
        transcript: [{ role: 'user', content: hugeText }],
        providerSettings: { type: 'openai', apiKey: 'key' },
      },
    }
    const res = {
      json: sinon.stub(),
      status: sinon.stub().returnsThis(),
    }

    await controller.createRun(req, res)
    expect(res.status.calledWith(400)).to.be.true
    expect(res.json.firstCall.args[0].error).to.include('too large')
    expect(mockManager.startRun.called).to.be.false
  })

  it('disables proxy buffering on the SSE response', async function () {
    const req = {
      params: { Project_id: 'p1', runId: 'run-1' },
      query: {},
      session: { user: { _id: USER_ID } },
      on: sinon.stub(),
    }
    const res = {
      setHeader: sinon.stub(),
      flushHeaders: sinon.stub(),
      write: sinon.stub(),
      end: sinon.stub(),
    }

    await controller.streamRun(req, res)

    expect(res.setHeader.calledWith('X-Accel-Buffering', 'no')).to.be.true
    expect(res.setHeader.calledWith('Cache-Control', 'no-cache, no-transform'))
      .to.be.true
  })

  it('writes SSE comment keep-alives while the stream is idle and stops after close', async function () {
    const clock = sinon.useFakeTimers({
      toFake: ['setInterval', 'clearInterval'],
    })
    try {
      let closeHandler
      const req = {
        params: { Project_id: 'p1', runId: 'run-1' },
        query: {},
        session: { user: { _id: USER_ID } },
        on: sinon.stub().callsFake((event, handler) => {
          if (event === 'close') closeHandler = handler
        }),
      }
      const res = {
        setHeader: sinon.stub(),
        flushHeaders: sinon.stub(),
        write: sinon.stub(),
        end: sinon.stub(),
        writableEnded: false,
      }

      await controller.streamRun(req, res)
      clock.tick(15000)
      expect(res.write.calledWith(': keepalive\n\n')).to.be.true

      const writesBeforeClose = res.write.callCount
      closeHandler()
      clock.tick(60000)
      expect(res.write.callCount).to.equal(writesBeforeClose)
    } finally {
      clock.restore()
    }
  })

  describe('web search settings', function () {
    const request = webSearchSettings => ({
      params: { Project_id: 'proj-1' },
      session: { user: { _id: USER_ID } },
      body: {
        transcript: [{ role: 'user', content: 'test' }],
        providerSettings: { type: 'openai', apiKey: 'key', model: 'gpt-4o' },
        webSearchSettings,
      },
    })
    const response = () => ({
      json: sinon.stub(),
      status: sinon.stub().returnsThis(),
    })
    let original

    beforeEach(function () {
      original = Settings.aiAssist.webToolsEnabled
    })

    afterEach(function () {
      Settings.aiAssist.webToolsEnabled = original
    })

    it('ignores them while the instance has web tools switched off', async function () {
      Settings.aiAssist.webToolsEnabled = false
      await controller.createRun(
        request({ type: 'ollama', apiKey: 'k' }),
        response()
      )
      expect(mockManager.startRun.firstCall.args[0].webSearchSettings).to.equal(
        null
      )
    })

    it('ignores custom web search supplied by clients', async function () {
      Settings.aiAssist.webToolsEnabled = true
      await controller.createRun(request({ type: 'searxng', baseUrl: 'http://mongo:27017' }), response())
      expect(mockManager.startRun.firstCall.args[0].webSearchSettings).to.deep.equal({ providers: {}, cacheHours: 24, maxCachedSearches: 256, maxCachedPages: 64 })
    })

    it('resolves the admin academic opt-in without a search provider', async function () {
      Settings.aiAssist.webToolsEnabled = true
      controller.providerStore.getInternalWebSearch.resolves({ sourceMode: 'custom', providers: {}, academicSearch: true })
      await controller.createRun(request({ academicSearch: false }), response())
      const resolved = mockManager.startRun.firstCall.args[0].webSearchSettings
      expect(resolved.type).to.equal('academic')
      expect(resolved.academicSearch).to.equal(true)
      expect(resolved.providers.ollama.enabled).to.equal(false)
    })

    it('uses database provider pools for new runs instead of browser credentials', async function () {
      Settings.aiAssist.webToolsEnabled = true
      controller.providerStore.getInternalWebSearch.resolves({
        sourceMode: 'custom', providers: { tavily: { enabled: true, apiKeys: ['admin-key'] } },
      })
      await controller.createRun(request({ type: 'exa', apiKey: 'personal-key' }), response())
      const resolved = mockManager.startRun.firstCall.args[0].webSearchSettings
      expect(resolved.providers.tavily.apiKeys).to.deep.equal(['admin-key'])
      expect(resolved.providers.exa.enabled).to.equal(false)
    })

    it('resolves serverWebSearch when sourceMode is server', async function () {
      Settings.aiAssist.webToolsEnabled = true
      const origServer = Settings.aiAssist.serverWebSearch
      Settings.aiAssist.serverWebSearch = {
        enabled: true,
        providers: {
          searxng: {
            enabled: true,
            baseUrls: ['http://searxng.internal:8080'],
          },
        },
        rotationStrategy: 'round-robin',
      }
      try {
        await controller.createRun(
          request({ sourceMode: 'server' }),
          response()
        )
        expect(
          mockManager.startRun.firstCall.args[0].webSearchSettings
        ).to.deep.equal(Settings.aiAssist.serverWebSearch)
      } finally {
        Settings.aiAssist.serverWebSearch = origServer
      }
    })

    it('sets webSearchSettings to null when sourceMode is disabled', async function () {
      Settings.aiAssist.webToolsEnabled = true
      const origServer = Settings.aiAssist.serverWebSearch
      Settings.aiAssist.serverWebSearch = {
        enabled: true,
        providers: {
          searxng: {
            enabled: true,
            baseUrls: ['http://searxng.internal:8080'],
          },
        },
      }
      try {
        await controller.createRun(
          request({ sourceMode: 'disabled' }),
          response()
        )
        expect(
          mockManager.startRun.firstCall.args[0].webSearchSettings
        ).to.equal(null)
      } finally {
        Settings.aiAssist.serverWebSearch = origServer
      }
    })

    it('gives the run web_fetch alone when no search is set up', async function () {
      Settings.aiAssist.webToolsEnabled = true
      const origServer = Settings.aiAssist.serverWebSearch
      Settings.aiAssist.serverWebSearch = null
      try {
        await controller.createRun(request(undefined), response())
        expect(
          mockManager.startRun.firstCall.args[0].webSearchSettings
        ).to.deep.equal({
          providers: {},
          cacheHours: 24,
          maxCachedSearches: 256,
          maxCachedPages: 64,
        })
      } finally {
        Settings.aiAssist.serverWebSearch = origServer
      }
    })
  })
})

describe('AiAssistRunController streamRun after headers are sent', function () {
  it('ends the stream and releases the subscription when a read fails mid-stream', async function () {
    const release = sinon.stub()
    const subscriber = {
      subscribe: sinon.stub().resolves(release),
    }
    const store = {
      getRun: sinon
        .stub()
        .resolves({ runId: 'run-2', projectId: 'p1', userId: USER_ID, status: 'running' }),
      getEvents: sinon.stub().rejects(new Error('redis went away')),
      addWatcher: sinon.stub().resolves(1),
      removeWatcher: sinon.stub().resolves(0),
    }
    const controller = new AiAssistRunController({
      manager: { startRun: sinon.stub().resolves() },
      store,
      subscriber,
      authorization: {
        canUserReadProject: sinon.stub().resolves(true),
        canUserWriteProjectContent: sinon.stub().resolves(true),
      },
      creditService: { getCredits: sinon.stub().resolves({ remaining: 100 }) },
    })
    const res = {
      headersSent: false,
      writableEnded: false,
      setHeader() {},
      flushHeaders() {
        this.headersSent = true
      },
      write() {},
      end() {
        this.writableEnded = true
      },
    }
    const req = {
      params: { Project_id: 'p1', runId: 'run-2' },
      query: {},
      session: { user: { _id: USER_ID } },
      on() {},
    }

    await controller.streamRun(req, res)

    expect(res.writableEnded).to.be.true
    // The watcher taken for this stream is released, not left counted
    expect(store.removeWatcher.calledOnce).to.be.true
    expect(release.called).to.be.true
  })
})

describe('AiAssistRunController global provider isolation', function () {
  const authorization = {
    canUserReadProject: sinon.stub().resolves(true),
    canUserWriteProjectContent: sinon.stub().resolves(true),
  }

  it('ignores client and per-user provider settings', async function () {
    const manager = { startRun: sinon.stub().resolves() }
    const provider = { type: 'openai', baseUrl: 'https://api.openai.com/v1', apiKey: 'server-key', model: 'server-model' }
    const controller = new AiAssistRunController({
      manager,
      authorization,
      providerStore: { getInternalWebSearch: sinon.stub().resolves(null), getInternal: sinon.stub().resolves(provider) },
      userSettingsStore: { getInternalUserSettings: sinon.stub().resolves({ provider: { type: 'ollama', apiKey: 'user-key' } }) },
      store: { getActiveRuns: sinon.stub().resolves([]), getActiveRunsForUser: sinon.stub().resolves([]) },
      creditService: { getCredits: sinon.stub().resolves({ remaining: 100 }) },
    })
    const res = { json: sinon.stub(), status: sinon.stub().returnsThis() }
    await controller.createRun({ params: { Project_id: 'proj-1' }, session: { user: { _id: USER_ID } }, body: { transcript: [{ role: 'user', content: 'test' }], providerSettings: { type: 'openai', baseUrl: 'https://evil.example/v1', apiKey: 'attacker-key', model: 'attacker-model' } } }, res)
    expect(manager.startRun.calledOnce).to.be.true
    expect(manager.startRun.firstCall.args[0].providerSettings).to.deep.equal(provider)
  })

  it('returns 402 aiCreditsExhausted before starting a run when credits are zero', async function () {
    const manager = { startRun: sinon.stub().resolves() }
    const provider = { type: 'openai', baseUrl: 'https://api.openai.com/v1', apiKey: 'server-key', model: 'server-model' }
    const controller = new AiAssistRunController({
      manager,
      authorization,
      providerStore: { getInternalWebSearch: sinon.stub().resolves(null), getInternal: sinon.stub().resolves(provider) },
      store: { getActiveRuns: sinon.stub().resolves([]), getActiveRunsForUser: sinon.stub().resolves([]) },
      creditService: { getCredits: sinon.stub().resolves({ remaining: 0 }) },
    })
    const res = { json: sinon.stub(), status: sinon.stub().returnsThis() }
    await controller.createRun({ params: { Project_id: 'proj-1' }, session: { user: { _id: USER_ID } }, body: { transcript: [{ role: 'user', content: 'test' }] } }, res)
    expect(res.status.calledWith(402)).to.be.true
    expect(res.json.firstCall.args[0].code).to.equal('aiCreditsExhausted')
    expect(manager.startRun.called).to.be.false
  })

  it('checks credits for every account, and starts a run when the site has no limit', async function () {
    const manager = { startRun: sinon.stub().resolves() }
    const getCredits = sinon.stub().resolves({ remaining: null })
    const controller = new AiAssistRunController({
      manager,
      authorization,
      providerStore: { getInternalWebSearch: sinon.stub().resolves(null), getInternal: sinon.stub().resolves({ type: 'openai', baseUrl: 'https://api.openai.com/v1', apiKey: 'server-key', model: 'server-model' }) },
      store: { getActiveRuns: sinon.stub().resolves([]), getActiveRunsForUser: sinon.stub().resolves([]) },
      creditService: { getCredits },
    })
    const res = { json: sinon.stub(), status: sinon.stub().returnsThis() }
    await controller.createRun({ params: { Project_id: 'proj-1' }, session: { user: { _id: USER_ID } }, body: { transcript: [{ role: 'user', content: 'test' }] } }, res)
    expect(getCredits.calledOnce).to.be.true
    expect(manager.startRun.calledOnce).to.be.true
    expect(res.status.calledWith(402)).to.be.false
  })

  it('forwards validated reasoningEffort and thinking for the server provider type', async function () {
    const manager = { startRun: sinon.stub().resolves() }
    const provider = { type: 'anthropic', baseUrl: 'https://api.anthropic.com', apiKey: 'server-key', model: 'claude-sonnet-4-6' }
    const controller = new AiAssistRunController({
      manager,
      authorization,
      providerStore: { getInternalWebSearch: sinon.stub().resolves(null), getInternal: sinon.stub().resolves(provider) },
      store: { getActiveRuns: sinon.stub().resolves([]), getActiveRunsForUser: sinon.stub().resolves([]) },
      creditService: { getCredits: sinon.stub().resolves({ remaining: 100 }) },
    })
    const res = { json: sinon.stub(), status: sinon.stub().returnsThis() }
    await controller.createRun({
      params: { Project_id: 'proj-1' },
      session: { user: { _id: USER_ID } },
      body: {
        transcript: [{ role: 'user', content: 'test' }],
        providerSettings: {
          type: 'openai',
          baseUrl: 'https://evil.example/v1',
          apiKey: 'attacker-key',
          model: 'attacker-model',
          reasoningEffort: 'high',
          thinking: true,
        },
      },
    }, res)
    expect(manager.startRun.calledOnce).to.be.true
    expect(manager.startRun.firstCall.args[0].providerSettings).to.deep.equal({
      ...provider,
      reasoningEffort: 'high',
      thinking: true,
    })
  })

  it('strips invalid reasoningEffort, non-boolean thinking, and compact reasoning fields', async function () {
    const manager = { startRun: sinon.stub().resolves() }
    const provider = { type: 'google', baseUrl: 'https://generativelanguage.googleapis.com/v1beta', apiKey: 'server-key', model: 'gemini-2.5-pro' }
    const controller = new AiAssistRunController({
      manager,
      authorization,
      providerStore: { getInternalWebSearch: sinon.stub().resolves(null), getInternal: sinon.stub().resolves(provider) },
      store: { getActiveRuns: sinon.stub().resolves([]), getActiveRunsForUser: sinon.stub().resolves([]) },
      creditService: { getCredits: sinon.stub().resolves({ remaining: 100 }) },
    })
    const res1 = { json: sinon.stub(), status: sinon.stub().returnsThis() }
    await controller.createRun({
      params: { Project_id: 'proj-1' },
      session: { user: { _id: USER_ID } },
      body: {
        transcript: [{ role: 'user', content: 'test' }],
        providerSettings: { reasoningEffort: 'max', thinking: 'yes' },
      },
    }, res1)
    expect(manager.startRun.firstCall.args[0].providerSettings).to.deep.equal(provider)

    const res2 = { json: sinon.stub(), status: sinon.stub().returnsThis() }
    await controller.createRun({
      params: { Project_id: 'proj-1' },
      session: { user: { _id: USER_ID } },
      body: {
        kind: 'compact',
        transcript: [{ role: 'user', content: 'test' }],
        providerSettings: { reasoningEffort: 'low', thinking: true },
      },
    }, res2)
    expect(manager.startRun.secondCall.args[0].providerSettings).to.deep.equal(provider)
  })

  it('passes primary fallbackUpstreamProvider on fast-model runs', async function () {
    const manager = { startRun: sinon.stub().resolves() }
    const fast = { type: 'openai', baseUrl: 'https://vllm.example.com/v1', apiKey: 'fk', model: 'qwen-fast' }
    const primary = { type: 'openai', baseUrl: 'https://api.example.com/v1', apiKey: 'pk', model: 'gpt-6-luna' }
    const getInternal = sinon.stub()
    getInternal.withArgs({ fast: true, strictFast: true }).resolves(fast)
    getInternal.withArgs({ fast: false }).resolves(primary)
    const controller = new AiAssistRunController({
      manager,
      authorization,
      providerStore: { getInternalWebSearch: sinon.stub().resolves(null), getInternal },
      store: { getActiveRuns: sinon.stub().resolves([]), getActiveRunsForUser: sinon.stub().resolves([]) },
      creditService: { getCredits: sinon.stub().resolves({ remaining: 100 }) },
    })
    const res = { json: sinon.stub(), status: sinon.stub().returnsThis() }
    await controller.createRun({
      params: { Project_id: 'proj-1' },
      session: { user: { _id: USER_ID } },
      body: { chatModel: 'fast', transcript: [{ role: 'user', content: 'test' }] },
    }, res)
    expect(manager.startRun.calledOnce).to.be.true
    expect(manager.startRun.firstCall.args[0].providerSettings).to.deep.equal(fast)
    expect(manager.startRun.firstCall.args[0].fallbackUpstreamProvider).to.deep.equal(primary)
  })
})
