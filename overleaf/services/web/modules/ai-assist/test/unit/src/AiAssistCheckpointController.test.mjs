import { describe, it, beforeEach, afterEach, vi } from 'vitest'

const adminSwitches = vi.hoisted(() => ({ value: {} }))
vi.mock('../../../../../app/src/Features/Subscription/AdminFeatureOverride.mjs', async importOriginal => ({
  ...await importOriginal(),
  getAdminFeatureOverrides: async () => adminSwitches.value,
  getAdminFeatureOverride: async (_userId, key) => adminSwitches.value[key],
}))
import { expect } from 'chai'
import sinon from 'sinon'
import { createHash } from 'node:crypto'
import Settings from '@overleaf/settings'
import { AiAssistCheckpointController } from '../../../app/src/AiAssistCheckpointController.mjs'
import { docHash } from '../../../../git-sync/app/src/ProjectContentIO.mjs'
import { labelBeforeChange as realLabelBeforeChange } from '../../../app/src/AiAssistVersionLabels.mjs'

describe('AiAssistCheckpointController', function () {
  const PROJECT = '0123456789abcdef01234567'
  const USER = 'abcdef0123456789abcdef01'
  const CHAT_ID = 'chat_123'
  const USER_MSG_ID = 'u_msg_001'

  let mockCheckpointStore
  let mockChatHistoryStore
  let mockDocUpdater
  let mockEntityHandler
  let mockEditorController
  let controller
  let labelBeforeChange
  let origEnabled

  beforeEach(function () {
    origEnabled = Settings.aiAssist?.enabled
    Settings.aiAssist = { ...(Settings.aiAssist || {}), enabled: true }

    mockCheckpointStore = {
      getCheckpoint: sinon.stub().resolves(null),
      getRewindCheckpoint: sinon.stub().resolves(null),
      checkRewind: sinon.stub().resolves({
        canRewind: true,
        filesChanged: ['main.tex'],
        insertions: 5,
        deletions: 2,
      }),
      copyCheckpoints: sinon.stub().resolves([]),
      deleteChatCheckpoints: sinon.stub().resolves(),
    }

    mockChatHistoryStore = {
      truncateChat: sinon.stub().resolves({
        id: CHAT_ID,
        transcript: [{ id: USER_MSG_ID, role: 'user', text: 'Hello' }],
      }),
      getChat: sinon.stub().resolves({ id: 'fork_chat', transcript: [] }),
    }

    mockDocUpdater = {
      getDocument: sinon.stub().resolves({ lines: ['current line 1', 'current line 2'] }),
      setDocument: sinon.stub().resolves(),
    }

    mockEntityHandler = {
      getDocIdByPath: sinon.stub().resolves('doc_resolved_id'),
      getAllDocs: sinon.stub().resolves({}),
    }

    mockEditorController = {
      promises: {
        deleteEntity: sinon.stub().resolves(),
        deleteEntityWithPath: sinon.stub().resolves(),
        upsertDocWithPath: sinon.stub().resolves(),
      },
    }

    labelBeforeChange = sinon.stub().resolves()
    controller = new AiAssistCheckpointController({
      labelBeforeChange,
      checkpointStore: mockCheckpointStore,
      chatHistoryStore: mockChatHistoryStore,
      docUpdater: mockDocUpdater,
      entityHandler: mockEntityHandler,
      editorController: mockEditorController,
    })
  })

  afterEach(function () {
    Settings.aiAssist.enabled = origEnabled
  })

  function mockReq(overrides = {}) {
    return {
      params: { Project_id: PROJECT, chatId: CHAT_ID },
      session: { user: { _id: USER } },
      body: {},
      ...overrides,
    }
  }

  function mockRes() {
    const res = {
      statusCode: 200,
      body: null,
      status(code) {
        res.statusCode = code
        return res
      },
      json(data) {
        res.body = data
        return res
      },
      sendStatus(code) {
        res.statusCode = code
        return res
      },
    }
    return res
  }

  // The record that the agent left the mocked document text in these
  function wrote(...docIds) {
    const last = createHash('sha256')
      .update('current line 1\ncurrent line 2')
      .digest('hex')
    return Object.fromEntries(
      docIds.map(id => [id, { digests: [last], userEdited: false }])
    )
  }

  describe('check endpoint', function () {
    it('returns 403 when aiAssist is disabled', async function () {
      Settings.aiAssist.enabled = false
      const req = mockReq({ body: { userMessageId: USER_MSG_ID } })
      const res = mockRes()

      await controller.check(req, res)
      expect(res.statusCode).to.equal(403)
      expect(res.body.error).to.equal('AI Assist is disabled')
    })

    it('returns 400 for invalid chat id', async function () {
      const req = mockReq({
        params: { Project_id: PROJECT, chatId: '../bad' },
        body: { userMessageId: USER_MSG_ID },
      })
      const res = mockRes()

      await controller.check(req, res)
      expect(res.statusCode).to.equal(400)
      expect(res.body.error).to.equal('Invalid chat id')
    })

    it('returns 400 when userMessageId is missing or invalid', async function () {
      const req = mockReq({ body: {} })
      const res = mockRes()

      await controller.check(req, res)
      expect(res.statusCode).to.equal(400)
      expect(res.body.error).to.equal('Invalid or missing userMessageId')
    })

    it('returns canRewind: false when no rewind checkpoint is found', async function () {
      mockCheckpointStore.getRewindCheckpoint.resolves(null)
      const req = mockReq({ body: { userMessageId: USER_MSG_ID } })
      const res = mockRes()

      await controller.check(req, res)
      expect(res.statusCode).to.equal(200)
      expect(res.body).to.deep.equal({
        canRewind: false,
        filesChanged: [],
        insertions: 0,
        deletions: 0,
      })
      expect(mockCheckpointStore.checkRewind.called).to.be.false
    })

    it('checks rewind using provided currentFiles in request body', async function () {
      mockCheckpointStore.getRewindCheckpoint.resolves({
        userMessageId: USER_MSG_ID,
        files: { 'main.tex': { originalContent: 'orig', docId: 'doc_1', isNew: false } },
      })
      const currentFiles = { 'main.tex': 'new content' }
      const req = mockReq({
        body: {
          userMessageId: USER_MSG_ID,
          currentFiles,
        },
      })
      const res = mockRes()

      await controller.check(req, res)
      expect(res.statusCode).to.equal(200)
      expect(mockCheckpointStore.checkRewind.calledOnce).to.be.true
      expect(mockCheckpointStore.checkRewind.firstCall.args[4]).to.deep.equal(currentFiles)
      expect(res.body.canRewind).to.be.true
    })

    it('fetches current files when not provided in request body', async function () {
      mockCheckpointStore.getRewindCheckpoint.resolves({
        userMessageId: USER_MSG_ID,
        files: {
          'main.tex': { originalContent: 'orig', docId: 'doc_1', isNew: false },
        },
      })
      mockDocUpdater.getDocument.resolves({ lines: ['live line 1', 'live line 2'] })
      const req = mockReq({ body: { userMessageId: USER_MSG_ID } })
      const res = mockRes()

      await controller.check(req, res)
      expect(res.statusCode).to.equal(200)
      expect(mockDocUpdater.getDocument.calledWith(PROJECT, 'doc_1', -1)).to.be.true
      expect(mockCheckpointStore.checkRewind.calledOnce).to.be.true
      expect(mockCheckpointStore.checkRewind.firstCall.args[4]).to.deep.equal({
        'main.tex': 'live line 1\nlive line 2',
      })
    })

    it('fetches current files for the merged set of files across later checkpoints', async function () {
      mockCheckpointStore.getRewindCheckpoint.resolves({
        userMessageId: USER_MSG_ID,
        files: {
          'main.tex': { originalContent: 'orig', docId: 'doc_1', isNew: false },
          'later.tex': { originalContent: 'later orig', docId: 'doc_2', isNew: false },
        },
      })
      mockDocUpdater.getDocument.resolves({ lines: ['live'] })
      const req = mockReq({ body: { userMessageId: USER_MSG_ID } })
      const res = mockRes()

      await controller.check(req, res)
      expect(mockDocUpdater.getDocument.calledWith(PROJECT, 'doc_2', -1)).to.be.true
      expect(Object.keys(mockCheckpointStore.checkRewind.firstCall.args[4]).sort()).to.deep.equal([
        'later.tex',
        'main.tex',
      ])
    })

    it('forwards userMessageIds from the body to the store', async function () {
      mockCheckpointStore.getRewindCheckpoint.resolves({
        userMessageId: USER_MSG_ID,
        files: { 'main.tex': { originalContent: 'orig', docId: 'doc_1' } },
      })
      const userMessageIds = [USER_MSG_ID, 'u_msg_002']
      const req = mockReq({
        body: { userMessageId: USER_MSG_ID, currentFiles: {}, userMessageIds },
      })
      const res = mockRes()

      await controller.check(req, res)
      expect(mockCheckpointStore.getRewindCheckpoint.firstCall.args).to.deep.equal([
        PROJECT,
        USER,
        CHAT_ID,
        USER_MSG_ID,
        { userMessageIds },
      ])
      expect(mockCheckpointStore.checkRewind.firstCall.args[5].userMessageIds).to.deep.equal(
        userMessageIds
      )
    })

    it('ignores userMessageIds that are not an array of strings', async function () {
      mockCheckpointStore.getRewindCheckpoint.resolves({
        userMessageId: USER_MSG_ID,
        files: { 'main.tex': { originalContent: 'orig', docId: 'doc_1' } },
      })
      const req = mockReq({
        body: {
          userMessageId: USER_MSG_ID,
          currentFiles: {},
          userMessageIds: [USER_MSG_ID, 42],
        },
      })
      const res = mockRes()

      await controller.check(req, res)
      expect(mockCheckpointStore.getRewindCheckpoint.firstCall.args[4]).to.deep.equal({
        userMessageIds: undefined,
      })
    })

    it('returns 500 when the checkpoint lookup throws', async function () {
      mockCheckpointStore.getRewindCheckpoint.rejects(new Error('disk fail'))
      const req = mockReq({ body: { userMessageId: USER_MSG_ID } })
      const res = mockRes()

      await controller.check(req, res)
      expect(res.statusCode).to.equal(500)
      expect(res.body.error).to.equal('Failed to check rewind')
    })
  })

  describe('rewind endpoint', function () {
    it('returns 403 when aiAssist is disabled', async function () {
      Settings.aiAssist.enabled = false
      const req = mockReq({ body: { userMessageId: USER_MSG_ID, restoreCode: true } })
      const res = mockRes()

      await controller.rewind(req, res)
      expect(res.statusCode).to.equal(403)
      expect(res.body.error).to.equal('AI Assist is disabled')
    })

    it('returns 400 when userMessageId is invalid or missing', async function () {
      const req = mockReq({ body: { restoreCode: true } })
      const res = mockRes()

      await controller.rewind(req, res)
      expect(res.statusCode).to.equal(400)
      expect(res.body.error).to.equal('Invalid or missing userMessageId')
    })

    it('restores code by setting document content for modified files', async function () {
      mockCheckpointStore.getRewindCheckpoint.resolves({
        userMessageId: USER_MSG_ID,
        files: {
          'main.tex': {
            originalContent: 'line 1\nline 2',
            docId: 'doc_1',
            isNew: false,
          },
        },
        written: wrote('doc_1'),
      })

      const req = mockReq({
        body: {
          userMessageId: USER_MSG_ID,
          restoreCode: true,
          restoreConversation: false,
        },
      })
      const res = mockRes()

      await controller.rewind(req, res)
      expect(res.statusCode).to.equal(200)
      expect(res.body.success).to.be.true
      expect(res.body.restoredFiles).to.deep.equal(['main.tex'])
      expect(res.body.failedFiles).to.deep.equal([])
      expect(res.body.transcript).to.be.undefined

      expect(mockDocUpdater.setDocument.calledOnce).to.be.true
      expect(mockDocUpdater.setDocument.firstCall.args).to.deep.equal([
        PROJECT,
        'doc_1',
        USER,
        ['line 1', 'line 2'],
        'ai-assist',
        false,
        undefined,
        // An undo also takes back the tracked changes of the undone text
        true,
      ])
    })

    it('tracks the undo only while tracked changes of the agent wait', async function () {
      const mine = { changes: [{ metadata: { user_id: USER } }] }
      const others = { changes: [{ metadata: { user_id: 'other' } }] }
      const cases = [
        [true, mine, true],
        [true, others, false],
        [true, {}, false],
        [false, mine, false],
      ]
      for (const [isTracked, ranges, expected] of cases) {
        const written = wrote('doc_1')
        if (isTracked) written.doc_1.isTracked = true
        mockCheckpointStore.getRewindCheckpoint.resolves({
          files: { 'a.tex': { originalContent: 'a', docId: 'doc_1', isNew: false } },
          written,
        })
        mockDocUpdater.getDocument.resolves({
          lines: ['current line 1', 'current line 2'],
          ranges,
        })
        mockDocUpdater.setDocument.resetHistory()
        await controller.rewind(
          mockReq({ body: { userMessageId: USER_MSG_ID, restoreCode: true } }),
          mockRes()
        )
        const [, , , , , trackChanges, , undoing] =
          mockDocUpdater.setDocument.firstCall.args
        expect({ trackChanges, undoing }).to.deep.equal({
          trackChanges: expected,
          undoing: true,
        })
      }
    })

    it('labels the version once, before the first change', async function () {
      const file = { originalContent: 'a', docId: 'doc_1', isNew: false }
      mockCheckpointStore.getRewindCheckpoint.resolves({
        files: { 'a.tex': file, 'b.tex': file },
        written: wrote('doc_1'),
      })
      let changesWhenLabelled
      labelBeforeChange.callsFake(async () => {
        await new Promise(resolve => setImmediate(resolve))
        changesWhenLabelled = mockDocUpdater.setDocument.callCount
      })
      await controller.rewind(
        mockReq({ body: { userMessageId: USER_MSG_ID, restoreCode: true } }),
        mockRes()
      )
      expect(labelBeforeChange.args).to.deep.equal([
        [{ projectId: PROJECT, userId: USER, kind: 'ai-rewind' }],
      ])
      expect(changesWhenLabelled).to.equal(0)
      expect(mockDocUpdater.setDocument.callCount).to.equal(2)
    })

    it('makes no label when no file is restored', async function () {
      for (const body of [{ restoreCode: true }, { restoreConversation: true }]) {
        await controller.rewind(
          mockReq({ body: { userMessageId: USER_MSG_ID, ...body } }),
          mockRes()
        )
      }
      expect(labelBeforeChange.called).to.be.false
    })

    it('still rewinds when labelling fails', async function () {
      const { url } = Settings.apis.project_history
      // Nothing listens here, so the real helper fails
      Settings.apis.project_history.url = 'http://127.0.0.1:1'
      controller.labelBeforeChange = realLabelBeforeChange
      mockCheckpointStore.getRewindCheckpoint.resolves({
        files: { 'a.tex': { originalContent: 'a', docId: 'doc_1', isNew: false } },
        written: wrote('doc_1'),
      })
      const res = mockRes()
      try {
        await controller.rewind(
          mockReq({ body: { userMessageId: USER_MSG_ID, restoreCode: true } }),
          res
        )
      } finally {
        Settings.apis.project_history.url = url
      }
      expect(res.body.restoredFiles).to.deep.equal(['a.tex'])
    })

    it('uses getRewindCheckpoint with the userMessageIds from the body', async function () {
      mockCheckpointStore.getRewindCheckpoint.resolves(null)
      const userMessageIds = [USER_MSG_ID, 'u_msg_002']
      const req = mockReq({
        body: { userMessageId: USER_MSG_ID, restoreCode: true, userMessageIds },
      })
      const res = mockRes()

      await controller.rewind(req, res)
      expect(res.statusCode).to.equal(200)
      expect(mockCheckpointStore.getRewindCheckpoint.firstCall.args).to.deep.equal([
        PROJECT,
        USER,
        CHAT_ID,
        USER_MSG_ID,
        { userMessageIds },
      ])
    })

    it('restores code by deleting new files when isNew is true', async function () {
      mockCheckpointStore.getRewindCheckpoint.resolves({
        userMessageId: USER_MSG_ID,
        files: {
          'created.tex': {
            originalContent: '',
            docId: 'doc_new',
            isNew: true,
          },
        },
        written: wrote('doc_new'),
      })

      const req = mockReq({
        body: {
          userMessageId: USER_MSG_ID,
          restoreCode: true,
          restoreConversation: false,
        },
      })
      const res = mockRes()

      await controller.rewind(req, res)
      expect(res.statusCode).to.equal(200)
      expect(res.body.success).to.be.true
      expect(res.body.restoredFiles).to.deep.equal(['created.tex'])

      const remove = mockEditorController.promises.deleteEntityWithPath
      expect(remove.calledOnce).to.be.true
      // Refused by core if the text is no longer this
      expect(remove.firstCall.args).to.deep.equal([
        PROJECT,
        '/created.tex',
        'ai-assist',
        USER,
        { id: 'doc_new', hash: docHash(['current line 1', 'current line 2']) },
      ])
    })

    it('recreates a non-new file whose doc was deleted', async function () {
      mockEntityHandler.getDocPathByProjectIdAndDocId = sinon
        .stub()
        .rejects(new Error('NotFoundError'))
      mockEntityHandler.getDocIdByPath.resolves(null)
      mockCheckpointStore.getRewindCheckpoint.resolves({
        userMessageId: USER_MSG_ID,
        files: {
          '/gone.tex': {
            originalContent: 'L1\nL2',
            docId: 'doc_gone',
            isNew: false,
          },
        },
      })

      const req = mockReq({
        body: { userMessageId: USER_MSG_ID, restoreCode: true },
      })
      const res = mockRes()

      await controller.rewind(req, res)
      expect(res.statusCode).to.equal(200)
      expect(res.body.restoredFiles).to.deep.equal(['gone.tex'])
      expect(res.body.failedFiles).to.deep.equal([])
      expect(mockEditorController.promises.upsertDocWithPath.calledOnce).to.be.true
      expect(mockEditorController.promises.upsertDocWithPath.firstCall.args).to.deep.equal([
        PROJECT,
        '/gone.tex',
        ['L1', 'L2'],
        'ai-assist',
        USER,
      ])
      expect(mockDocUpdater.setDocument.called).to.be.false
    })

    it('reports a file as failed when it cannot be recreated', async function () {
      delete mockEditorController.promises.upsertDocWithPath
      mockEntityHandler.getDocIdByPath.resolves(null)
      mockCheckpointStore.getRewindCheckpoint.resolves({
        userMessageId: USER_MSG_ID,
        files: { 'gone.tex': { originalContent: 'L1', isNew: false } },
      })

      const req = mockReq({
        body: { userMessageId: USER_MSG_ID, restoreCode: true },
      })
      const res = mockRes()

      await controller.rewind(req, res)
      expect(res.statusCode).to.equal(500)
      expect(res.body.error).to.equal('Failed to rewind')
      expect(res.body.failedFiles).to.deep.equal([
        { path: 'gone.tex', error: 'document no longer exists' },
      ])
    })

    it('keeps going after a per-file failure and reports it', async function () {
      mockCheckpointStore.getRewindCheckpoint.resolves({
        userMessageId: USER_MSG_ID,
        files: {
          'ok.tex': { originalContent: 'x', docId: 'd1', isNew: false },
          'bad.tex': { originalContent: 'y', docId: 'd2', isNew: false },
        },
        written: wrote('d1', 'd2'),
      })
      mockDocUpdater.setDocument.callsFake(async (projectId, docId) => {
        if (docId === 'd2') throw new Error('boom')
      })
      const truncated = [{ id: USER_MSG_ID, role: 'user', text: 'Hi' }]
      mockChatHistoryStore.truncateChat.resolves({ transcript: truncated })

      const req = mockReq({
        body: {
          userMessageId: USER_MSG_ID,
          restoreCode: true,
          restoreConversation: true,
        },
      })
      const res = mockRes()

      await controller.rewind(req, res)
      expect(res.statusCode).to.equal(200)
      expect(res.body.success).to.be.true
      expect(res.body.restoredFiles).to.deep.equal(['ok.tex'])
      expect(res.body.failedFiles).to.deep.equal([{ path: 'bad.tex', error: 'boom' }])
      expect(res.body.transcript).to.deep.equal(truncated)
      expect(mockDocUpdater.setDocument.calledTwice).to.be.true
      expect(mockChatHistoryStore.truncateChat.calledOnce).to.be.true
    })

    it('counts a file as restored when only saving it failed', async function () {
      mockCheckpointStore.getRewindCheckpoint.resolves({
        userMessageId: USER_MSG_ID,
        files: { 'a.tex': { originalContent: 'old', docId: 'd1', isNew: false } },
        written: wrote('d1'),
      })
      mockDocUpdater.setDocument.callsFake(async (projectId, docId, userId, lines) => {
        mockDocUpdater.getDocument.resolves({ lines })
        throw new Error('request failed')
      })
      const res = mockRes()
      await controller.rewind(
        mockReq({ body: { userMessageId: USER_MSG_ID, restoreCode: true } }),
        res
      )
      expect(res.statusCode).to.equal(200)
      expect(res.body.restoredFiles).to.deep.equal(['a.tex'])
      expect(res.body.failedFiles).to.deep.equal([])
    })

    it('responds 500 and does not truncate when every file failed', async function () {
      mockCheckpointStore.getRewindCheckpoint.resolves({
        userMessageId: USER_MSG_ID,
        files: { 'bad.tex': { originalContent: 'y', docId: 'd2', isNew: false } },
        written: wrote('d2'),
      })
      mockDocUpdater.setDocument.rejects(new Error('boom'))

      const req = mockReq({
        body: {
          userMessageId: USER_MSG_ID,
          restoreCode: true,
          restoreConversation: true,
        },
      })
      const res = mockRes()

      await controller.rewind(req, res)
      expect(res.statusCode).to.equal(500)
      expect(res.body).to.deep.equal({
        error: 'Failed to rewind',
        failedFiles: [{ path: 'bad.tex', error: 'boom' }],
        skippedFiles: [],
      })
      expect(mockChatHistoryStore.truncateChat.called).to.be.false
    })

    it('truncates conversation when restoreConversation is true', async function () {
      const truncatedTranscript = [
        { id: 'u0', role: 'user', text: 'question 1' },
        { id: 'a0', role: 'assistant', text: 'answer 1' },
        { id: USER_MSG_ID, role: 'user', text: 'question 2' },
      ]
      mockChatHistoryStore.truncateChat.resolves({
        id: CHAT_ID,
        transcript: truncatedTranscript,
      })

      const req = mockReq({
        body: {
          userMessageId: USER_MSG_ID,
          restoreCode: false,
          restoreConversation: true,
        },
      })
      const res = mockRes()

      await controller.rewind(req, res)
      expect(res.statusCode).to.equal(200)
      expect(res.body.success).to.be.true
      expect(res.body.restoredFiles).to.deep.equal([])
      expect(res.body.transcript).to.deep.equal(truncatedTranscript)

      expect(mockChatHistoryStore.truncateChat.calledOnce).to.be.true
      expect(mockChatHistoryStore.truncateChat.firstCall.args[3]).to.equal(USER_MSG_ID)
      expect(mockChatHistoryStore.truncateChat.firstCall.args[4]).to.deep.equal({
        inclusive: true,
      })
    })

    it('passes inclusive: false when requested in rewind body', async function () {
      const req = mockReq({
        body: {
          userMessageId: USER_MSG_ID,
          restoreCode: false,
          restoreConversation: true,
          inclusive: false,
        },
      })
      const res = mockRes()

      await controller.rewind(req, res)
      expect(res.statusCode).to.equal(200)
      expect(mockChatHistoryStore.truncateChat.firstCall.args[4]).to.deep.equal({
        inclusive: false,
      })
    })

    it('restores both code and conversation together', async function () {
      mockCheckpointStore.getRewindCheckpoint.resolves({
        userMessageId: USER_MSG_ID,
        files: {
          'chapter1.tex': {
            originalContent: 'Chapter 1 text',
            docId: 'c1',
            isNew: false,
          },
        },
        written: wrote('c1'),
      })
      const truncated = [{ id: USER_MSG_ID, role: 'user', text: 'Hi' }]
      mockChatHistoryStore.truncateChat.resolves({ transcript: truncated })

      const req = mockReq({
        body: {
          userMessageId: USER_MSG_ID,
          restoreCode: true,
          restoreConversation: true,
        },
      })
      const res = mockRes()

      await controller.rewind(req, res)
      expect(res.statusCode).to.equal(200)
      expect(res.body.success).to.be.true
      expect(res.body.restoredFiles).to.deep.equal(['chapter1.tex'])
      expect(res.body.transcript).to.deep.equal(truncated)
      expect(mockDocUpdater.setDocument.calledOnce).to.be.true
      expect(mockChatHistoryStore.truncateChat.calledOnce).to.be.true
    })

    it('returns 500 when rewind throws', async function () {
      mockCheckpointStore.getRewindCheckpoint.rejects(new Error('write fail'))
      const req = mockReq({
        body: { userMessageId: USER_MSG_ID, restoreCode: true },
      })
      const res = mockRes()

      await controller.rewind(req, res)
      expect(res.statusCode).to.equal(500)
      expect(res.body.error).to.equal('Failed to rewind')
    })
  })

  describe('fork endpoint', function () {
    it('returns 403 when aiAssist is disabled', async function () {
      Settings.aiAssist.enabled = false
      const req = mockReq({
        body: { targetChatId: 'fork_chat', userMessageIds: [USER_MSG_ID] },
      })
      const res = mockRes()

      await controller.fork(req, res)
      expect(res.statusCode).to.equal(403)
      expect(res.body.error).to.equal('AI Assist is disabled')
    })

    it('returns 400 for an invalid source chat id', async function () {
      const req = mockReq({
        params: { Project_id: PROJECT, chatId: '../bad' },
        body: { targetChatId: 'fork_chat', userMessageIds: [USER_MSG_ID] },
      })
      const res = mockRes()

      await controller.fork(req, res)
      expect(res.statusCode).to.equal(400)
      expect(res.body.error).to.equal('Invalid chat id')
    })

    it('returns 400 for an invalid or missing targetChatId', async function () {
      for (const targetChatId of ['../escape', '', undefined]) {
        const req = mockReq({
          body: { targetChatId, userMessageIds: [USER_MSG_ID] },
        })
        const res = mockRes()

        await controller.fork(req, res)
        expect(res.statusCode).to.equal(400)
        expect(res.body.error).to.equal('Invalid target chat id')
      }
      expect(mockCheckpointStore.copyCheckpoints.called).to.be.false
    })

    it('returns 400 when userMessageIds is not an array', async function () {
      const req = mockReq({
        body: { targetChatId: 'fork_chat', userMessageIds: USER_MSG_ID },
      })
      const res = mockRes()

      await controller.fork(req, res)
      expect(res.statusCode).to.equal(400)
      expect(res.body.error).to.equal('userMessageIds must be an array')
      expect(mockCheckpointStore.copyCheckpoints.called).to.be.false
    })

    it('copies checkpoints into the target chat and responds with the copied ids', async function () {
      mockCheckpointStore.copyCheckpoints.resolves([USER_MSG_ID])
      const req = mockReq({
        body: { targetChatId: 'fork_chat', userMessageIds: [USER_MSG_ID, 'u_gone'] },
      })
      const res = mockRes()

      await controller.fork(req, res)
      expect(res.statusCode).to.equal(200)
      expect(res.body).to.deep.equal({ copied: [USER_MSG_ID] })
      expect(mockCheckpointStore.copyCheckpoints.firstCall.args).to.deep.equal([
        PROJECT,
        USER,
        CHAT_ID,
        'fork_chat',
        [USER_MSG_ID, 'u_gone'],
      ])
    })

    describe('when the target chat is not in the history', function () {
      const forkReq = () =>
        mockReq({
          body: { targetChatId: 'fork_chat', userMessageIds: [USER_MSG_ID] },
        })

      it('copies nothing into a chat that never comes to exist', async function () {
        mockChatHistoryStore.getChat.resolves(null)
        controller.forkWaitMs = 0
        const res = mockRes()

        await controller.fork(forkReq(), res)
        expect(res.statusCode).to.equal(404)
        expect(mockCheckpointStore.copyCheckpoints.called).to.be.false
        expect(mockChatHistoryStore.getChat.firstCall.args).to.deep.equal([
          PROJECT,
          USER,
          'fork_chat',
        ])
      })

      it('waits for the save of the fork, which the panel sends at the same time', async function () {
        mockChatHistoryStore.getChat.onFirstCall().resolves(null)
        mockCheckpointStore.copyCheckpoints.resolves([USER_MSG_ID])
        const res = mockRes()

        await controller.fork(forkReq(), res)
        expect(res.body).to.deep.equal({ copied: [USER_MSG_ID] })
      })

      it('removes the copies when the chat is deleted while they are made', async function () {
        mockChatHistoryStore.getChat.onSecondCall().resolves(null)
        mockCheckpointStore.copyCheckpoints.resolves([USER_MSG_ID])
        const res = mockRes()

        await controller.fork(forkReq(), res)
        expect(mockCheckpointStore.deleteChatCheckpoints.args).to.deep.equal([
          [PROJECT, USER, 'fork_chat'],
        ])
        expect(res.statusCode).to.equal(404)
      })
    })

    it('returns 500 when copying fails', async function () {
      mockCheckpointStore.copyCheckpoints.rejects(new Error('disk fail'))
      const req = mockReq({
        body: { targetChatId: 'fork_chat', userMessageIds: [USER_MSG_ID] },
      })
      const res = mockRes()

      await controller.fork(req, res)
      expect(res.statusCode).to.equal(500)
      expect(res.body.error).to.equal('Failed to fork checkpoints')
    })
  })
})
