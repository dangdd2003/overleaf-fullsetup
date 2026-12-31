const sinon = require('sinon')
const { expect } = require('chai')
const { computeDocHash } = require('../../../../app/js/Utils')
const modulePath = '../../../../app/js/DocumentManager.js'
const SandboxedModule = require('sandboxed-module')
const Errors = require('../../../../app/js/Errors')
const tk = require('timekeeper')

describe('DocumentManager', function () {
  beforeEach(function () {
    tk.freeze(new Date())
    this.Metrics = {
      Timer: class Timer {},
      inc: sinon.stub(),
    }
    this.Metrics.Timer.prototype.done = sinon.stub()

    this.RedisManager = {
      promises: {
        clearUnflushedTime: sinon.stub().resolves(),
        getDoc: sinon.stub(),
        getPreviousDocOps: sinon.stub(),
        putDocInMemory: sinon.stub().resolves(),
        removeDocFromMemory: sinon.stub().resolves(),
        removeDocOps: sinon.stub().resolves(),
        renameDoc: sinon.stub().resolves(),
        updateCommentState: sinon.stub().resolves(),
        updateDocument: sinon.stub().resolves(),
      },
    }
    this.ProjectHistoryRedisManager = {
      promises: {
        queueOps: sinon.stub().resolves(),
        queueResyncDocContent: sinon.stub().resolves(),
      },
    }
    this.PersistenceManager = {
      promises: {
        getDoc: sinon.stub(),
        setDoc: sinon.stub().resolves(),
      },
    }
    this.StaleCopyGuard = {
      isStale: sinon.stub().resolves(false),
      noteSave: sinon.stub(),
      markChecked: sinon.stub(),
      forget: sinon.stub(),
    }
    this.HistoryManager = {
      flushProjectChangesAsync: sinon.stub(),
    }
    this.DiffCodec = {
      diffAsShareJsOp: sinon.stub(),
    }
    this.UpdateManager = {
      promises: {
        applyUpdate: sinon.stub().resolves(),
      },
    }
    this.HistoryOTUpdateManager = {
      applyUpdate: sinon.stub().resolves(),
    }
    this.RangesManager = {
      acceptChanges: sinon.stub(),
      deleteComment: sinon.stub(),
    }
    this.Settings = {
      max_doc_length: 2 * 1024 * 1024, // 2mb
      maxUnflushedAgeMs: 300 * 1000, // 5 minutes
    }

    this.buildSparseChangePreviews = sinon.stub().returns([])
    this.queue = { hasPendingDocUpdates: sinon.stub().resolves(false) }
    this.DocumentManager = SandboxedModule.require(modulePath, {
      requires: {
        './RealTimeRedisManager': { promises: this.queue },
        './RedisManager': this.RedisManager,
        './ProjectHistoryRedisManager': this.ProjectHistoryRedisManager,
        './PersistenceManager': this.PersistenceManager,
        './StaleCopyGuard': this.StaleCopyGuard,
        './HistoryManager': this.HistoryManager,
        './Metrics': this.Metrics,
        './DiffCodec': this.DiffCodec,
        './UpdateManager': this.UpdateManager,
        './HistoryOTUpdateManager': this.HistoryOTUpdateManager,
        './RangesManager': this.RangesManager,
        './Errors': Errors,
        './TrackedChangePreview': {
          buildSparseChangePreviews: this.buildSparseChangePreviews,
        },
        '@overleaf/settings': this.Settings,
      },
    })
    this.project_id = 'project-id-123'
    this.projectHistoryId = 'history-id-123'
    this.doc_id = 'doc-id-123'
    this.user_id = 1234
    this.lines = ['one', 'two', 'three']
    this.version = 42
    this.ranges = { comments: 'mock', entries: 'mock' }
    this.resolvedCommentIds = ['comment-1']
    this.pathname = '/a/b/c.tex'
    this.unflushedTime = Date.now()
    this.lastUpdatedAt = Date.now()
    this.lastUpdatedBy = 'last-author-id'
    this.source = 'external-source'
    this.historyRangesSupport = false
  })

  afterEach(function () {
    tk.reset()
  })

  describe('conditional deletion', function () {
    beforeEach(function () {
      this.snapshot = `doc:${computeDocHash(this.lines)}`
      this.RedisManager.promises.getDoc.resolves({ lines: this.lines, version: 42 })
      this.RedisManager.promises.reserveDocDeletion = sinon.stub().resolves('token')
      this.RedisManager.promises.releaseDocDeletion = sinon.stub().resolves()
      this.UpdateManager.promises.lockUpdatesAndDo = async (method, ...args) => method(...args)
      this.reserve = () => this.DocumentManager.promises.reserveDocDeletionWithLock(
        this.project_id, this.doc_id, this.snapshot
      )
    })

    it('checks the snapshot after queued keystrokes, before eviction', async function () {
      this.UpdateManager.promises.lockUpdatesAndDo = async (method, ...args) => {
        this.RedisManager.promises.getDoc.resolves({ lines: ['new'], version: 43 })
        return method(...args)
      }
      expect(await this.reserve()).to.equal(null)
      this.RedisManager.promises.removeDocFromMemory.should.not.have.been.called
      this.RedisManager.promises.reserveDocDeletion.should.not.have.been.called
    })

    it('matches the same visible history-OT content as a conditional write', async function () {
      this.RedisManager.promises.getDoc.resolves({
        lines: { content: 'one old\ntwo\nthree', trackedChanges: [{
          range: { pos: 3, length: 4 },
          tracking: { type: 'delete', userId: 'editor', ts: new Date().toISOString() },
        }] }, version: 42,
      })
      expect(await this.reserve()).to.equal('token')
      sinon.assert.callOrder(this.RedisManager.promises.removeDocFromMemory, this.RedisManager.promises.reserveDocDeletion)
    })

    it('does not reserve ahead of a second batch of pending edits', async function () {
      this.queue.hasPendingDocUpdates.resolves(true)
      expect(await this.reserve()).to.equal(null)
      this.queue.hasPendingDocUpdates.should.have.been.calledWith(this.project_id, this.doc_id)
      this.RedisManager.promises.releaseDocDeletion.should.have.been.calledWith(this.doc_id, 'token')
    })

    it('reserves while only other docs in the project have pending edits', async function () {
      this.queue.hasPendingDocUpdates.resolves(false)
      expect(await this.reserve()).to.equal('token')
      this.RedisManager.promises.releaseDocDeletion.should.not.have.been.called
    })

    it('releases the marker if checking the queue fails', async function () {
      this.queue.hasPendingDocUpdates.rejects(new Error('queue unavailable'))
      await expect(this.reserve()).to.be.rejectedWith('queue unavailable')
      this.RedisManager.promises.releaseDocDeletion.should.have.been.calledWith(this.doc_id, 'token')
    })

    it('rejects reloads while reserved but permits ordinary cache cleanup', async function () {
      this.RedisManager.promises.getDoc.resolves({ deletionReserved: true, lines: null })
      await expect(this.DocumentManager.promises.getDoc(this.project_id, this.doc_id))
        .to.be.rejectedWith(Errors.DeletionReservedError)
      this.PersistenceManager.promises.getDoc.should.not.have.been.called
      await this.DocumentManager.promises.flushAndDeleteDoc(this.project_id, this.doc_id, {})
      this.RedisManager.promises.removeDocFromMemory.should.have.been.calledOnce
    })
  })

  describe('flushAndDeleteDoc', function () {
    describe('successfully', function () {
      beforeEach(async function () {
        this.DocumentManager.promises.flushDocIfLoaded = sinon.stub().resolves()
        await this.DocumentManager.promises.flushAndDeleteDoc(
          this.project_id,
          this.doc_id,
          {}
        )
      })

      it('should flush the doc', function () {
        this.DocumentManager.promises.flushDocIfLoaded
          .calledWith(this.project_id, this.doc_id)
          .should.equal(true)
      })

      it('should remove the doc from redis', function () {
        this.RedisManager.promises.removeDocFromMemory
          .calledWith(this.project_id, this.doc_id)
          .should.equal(true)
      })
    })

    describe('when a flush error occurs', function () {
      beforeEach(async function () {
        this.DocumentManager.promises.flushDocIfLoaded = sinon
          .stub()
          .rejects(new Error('boom!'))
        await expect(
          this.DocumentManager.promises.flushAndDeleteDoc(
            this.project_id,
            this.doc_id,
            {}
          )
        ).to.be.rejected
      })

      it('should not remove the doc from redis', function () {
        this.RedisManager.promises.removeDocFromMemory.called.should.equal(
          false
        )
      })

      describe('when ignoring flush errors', function () {
        it('should remove the doc from redis', async function () {
          await this.DocumentManager.promises.flushAndDeleteDoc(
            this.project_id,
            this.doc_id,
            { ignoreFlushErrors: true }
          )
          this.RedisManager.promises.removeDocFromMemory.called.should.equal(
            true
          )
        })
      })
    })
  })

  describe('flushDocIfLoaded', function () {
    describe('when the doc is in Redis', function () {
      beforeEach(async function () {
        this.RedisManager.promises.getDoc.resolves({
          lines: this.lines,
          version: this.version,
          ranges: this.ranges,
          pathname: this.pathname,
          projectHistoryId: this.projectHistoryId,
          unflushedTime: this.unflushedTime,
          lastUpdatedAt: this.lastUpdatedAt,
          lastUpdatedBy: this.lastUpdatedBy,
        })
        await this.DocumentManager.promises.flushDocIfLoaded(
          this.project_id,
          this.doc_id
        )
      })

      it('should get the doc from redis', function () {
        this.RedisManager.promises.getDoc
          .calledWith(this.project_id, this.doc_id)
          .should.equal(true)
      })

      it('should write the doc lines to the persistence layer', function () {
        this.PersistenceManager.promises.setDoc.should.have.been.calledWith(
          this.project_id,
          this.doc_id,
          this.lines,
          this.version,
          this.ranges,
          this.lastUpdatedAt,
          this.lastUpdatedBy
        )
      })

      it('should note the save before it is sent', function () {
        sinon.assert.calledWithExactly(
          this.StaleCopyGuard.noteSave,
          this.doc_id,
          this.version,
          this.lines
        )
        sinon.assert.callOrder(
          this.StaleCopyGuard.noteSave,
          this.PersistenceManager.promises.setDoc
        )
      })
    })

    describe('when the document is not in Redis', function () {
      beforeEach(async function () {
        this.RedisManager.promises.getDoc.resolves({
          lines: null,
          version: null,
          ranges: null,
        })
        await this.DocumentManager.promises.flushDocIfLoaded(
          this.project_id,
          this.doc_id
        )
      })

      it('should get the doc from redis', function () {
        this.RedisManager.promises.getDoc
          .calledWith(this.project_id, this.doc_id)
          .should.equal(true)
      })

      it('should not write anything to the persistence layer', function () {
        this.PersistenceManager.promises.setDoc.called.should.equal(false)
      })
    })
  })

  describe('a doc in redis that is older than the stored one', function () {
    beforeEach(function () {
      this.StaleCopyGuard.isStale.resolves(true)
      this.stored = { lines: ['newer'], version: 50, pathname: this.pathname }
      this.PersistenceManager.promises.getDoc.resolves(this.stored)
      this.inRedis = unflushedTime =>
        this.RedisManager.promises.getDoc.resolves({
          lines: this.lines,
          version: this.version,
          unflushedTime,
        })
    })

    it('is loaded again when it has no unsaved changes', async function () {
      this.inRedis(null)
      const doc = await this.DocumentManager.promises.getDoc(
        this.project_id,
        this.doc_id
      )
      expect(doc).to.include({ version: 50, alreadyLoaded: false })
      expect(doc.lines).to.deep.equal(['newer'])
      sinon.assert.callOrder(
        this.RedisManager.promises.removeDocOps,
        this.RedisManager.promises.removeDocFromMemory,
        this.RedisManager.promises.putDocInMemory
      )
    })

    it('is refused, and kept, when it has unsaved changes', async function () {
      this.inRedis(this.unflushedTime)
      const { promises } = this.DocumentManager
      const ids = [this.project_id, this.doc_id]
      await expect(promises.getDoc(...ids)).to.be.rejectedWith(
        Errors.StaleDocError
      )
      await expect(promises.flushDocIfLoaded(...ids)).to.be.rejectedWith(
        Errors.StaleDocError
      )
      await expect(promises.flushAndDeleteDoc(...ids, {})).to.be.rejectedWith(
        Errors.StaleDocError
      )
      sinon.assert.notCalled(this.PersistenceManager.promises.setDoc)
      sinon.assert.notCalled(this.RedisManager.promises.removeDocFromMemory)
    })

    it('can be dropped with its unsaved changes', async function () {
      this.inRedis(this.unflushedTime)
      await this.DocumentManager.promises.flushAndDeleteDoc(
        this.project_id,
        this.doc_id,
        { ignoreFlushErrors: true }
      )
      sinon.assert.notCalled(this.PersistenceManager.promises.setDoc)
      sinon.assert.calledOnce(this.RedisManager.promises.removeDocFromMemory)
      sinon.assert.calledWith(this.StaleCopyGuard.forget, this.doc_id)
    })
  })

  describe('getDocAndRecentOps', function () {
    describe('with a previous version specified', function () {
      beforeEach(async function () {
        this.DocumentManager.promises.getDoc = sinon.stub().resolves({
          lines: this.lines,
          version: this.version,
          ranges: this.ranges,
          pathname: this.pathname,
          projectHistoryId: this.projectHistoryId,
          type: 'sharejs-text-ot',
        })
        this.RedisManager.promises.getPreviousDocOps.resolves(this.ops)
        this.result = await this.DocumentManager.promises.getDocAndRecentOps(
          this.project_id,
          this.doc_id,
          this.fromVersion
        )
      })

      it('should get the doc', function () {
        this.DocumentManager.promises.getDoc
          .calledWith(this.project_id, this.doc_id)
          .should.equal(true)
      })

      it('should get the doc ops', function () {
        this.RedisManager.promises.getPreviousDocOps
          .calledWith(this.doc_id, this.fromVersion, this.version)
          .should.equal(true)
      })

      it('should return the doc info', function () {
        expect(this.result).to.deep.equal({
          lines: this.lines,
          version: this.version,
          ops: this.ops,
          ranges: this.ranges,
          pathname: this.pathname,
          projectHistoryId: this.projectHistoryId,
          type: 'sharejs-text-ot',
        })
      })
    })

    describe('with no previous version specified', function () {
      beforeEach(async function () {
        this.DocumentManager.promises.getDoc = sinon.stub().resolves({
          lines: this.lines,
          version: this.version,
          ranges: this.ranges,
          pathname: this.pathname,
          projectHistoryId: this.projectHistoryId,
          type: 'sharejs-text-ot',
        })
        this.RedisManager.promises.getPreviousDocOps.resolves(this.ops)
        this.result = await this.DocumentManager.promises.getDocAndRecentOps(
          this.project_id,
          this.doc_id,
          -1
        )
      })

      it('should get the doc', function () {
        this.DocumentManager.promises.getDoc
          .calledWith(this.project_id, this.doc_id)
          .should.equal(true)
      })

      it('should not need to get the doc ops', function () {
        this.RedisManager.promises.getPreviousDocOps.called.should.equal(false)
      })

      it('should return the doc info', function () {
        expect(this.result).to.deep.equal({
          lines: this.lines,
          version: this.version,
          ops: [],
          ranges: this.ranges,
          pathname: this.pathname,
          projectHistoryId: this.projectHistoryId,
          type: 'sharejs-text-ot',
        })
      })
    })
  })

  describe('getDoc', function () {
    describe('when the doc exists in Redis', function () {
      beforeEach(async function () {
        this.RedisManager.promises.getDoc.resolves({
          lines: this.lines,
          version: this.version,
          ranges: this.ranges,
          resolvedCommentIds: this.resolvedCommentIds,
          pathname: this.pathname,
          projectHistoryId: this.projectHistoryId,
          unflushedTime: this.unflushedTime,
          lastUpdatedAt: this.lastUpdatedAt,
          lastUpdatedBy: this.lastUpdatedBy,
          historyRangesSupport: this.historyRangesSupport,
        })
        this.result = await this.DocumentManager.promises.getDoc(
          this.project_id,
          this.doc_id
        )
      })

      it('should get the doc from Redis', function () {
        this.RedisManager.promises.getDoc
          .calledWith(this.project_id, this.doc_id)
          .should.equal(true)
      })

      it('should return the doc info', function () {
        expect(this.result).to.deep.equal({
          lines: this.lines,
          version: this.version,
          ranges: this.ranges,
          resolvedCommentIds: this.resolvedCommentIds,
          pathname: this.pathname,
          projectHistoryId: this.projectHistoryId,
          unflushedTime: this.unflushedTime,
          alreadyLoaded: true,
          historyRangesSupport: this.historyRangesSupport,
          type: 'sharejs-text-ot',
        })
      })
    })

    describe('when the doc does not exist in Redis', function () {
      beforeEach(async function () {
        this.RedisManager.promises.getDoc.resolves({
          lines: null,
          version: null,
          ranges: null,
          pathname: null,
          projectHistoryId: null,
        })
        this.PersistenceManager.promises.getDoc.resolves({
          lines: this.lines,
          version: this.version,
          ranges: this.ranges,
          resolvedCommentIds: this.resolvedCommentIds,
          pathname: this.pathname,
          projectHistoryId: this.projectHistoryId,
          historyRangesSupport: this.historyRangesSupport,
        })
        this.result = await this.DocumentManager.promises.getDoc(
          this.project_id,
          this.doc_id
        )
      })

      it('should try to get the doc from Redis', function () {
        this.RedisManager.promises.getDoc
          .calledWith(this.project_id, this.doc_id)
          .should.equal(true)
      })

      it('should get the doc from the PersistenceManager', function () {
        this.PersistenceManager.promises.getDoc
          .calledWith(this.project_id, this.doc_id)
          .should.equal(true)
      })

      it('should set the doc in Redis', function () {
        this.RedisManager.promises.putDocInMemory
          .calledWith(
            this.project_id,
            this.doc_id,
            this.lines,
            this.version,
            this.ranges,
            this.resolvedCommentIds,
            this.pathname,
            this.projectHistoryId,
            this.historyRangesSupport
          )
          .should.equal(true)
      })

      it('should return doc info', function () {
        expect(this.result).to.deep.equal({
          lines: this.lines,
          version: this.version,
          ranges: this.ranges,
          resolvedCommentIds: this.resolvedCommentIds,
          pathname: this.pathname,
          projectHistoryId: this.projectHistoryId,
          unflushedTime: null,
          alreadyLoaded: false,
          historyRangesSupport: this.historyRangesSupport,
          type: 'sharejs-text-ot',
        })
      })
    })
  })

  describe('setDoc', function () {
    describe('with plain tex lines', function () {
      beforeEach(function () {
        this.beforeLines = ['before', 'lines']
        this.afterLines = ['after', 'lines']
        this.ops = [
          { i: 'foo', p: 4 },
          { d: 'bar', p: 42 },
        ]
        this.DocumentManager.promises.getDoc = sinon.stub().resolves({
          lines: this.beforeLines,
          version: this.version,
          ranges: this.ranges,
          resolvedCommentIds: this.resolvedCommentIds,
          pathname: this.pathname,
          projectHistoryId: this.projectHistoryId,
          unflushedTime: this.unflushedTime,
          alreadyLoaded: true,
        })
        this.DiffCodec.diffAsShareJsOp.returns(this.ops)
        this.DocumentManager.promises.flushDocIfLoaded = sinon.stub().resolves()
        this.DocumentManager.promises.flushAndDeleteDoc = sinon
          .stub()
          .resolves()
      })

      it('checks the run snapshot after queued edits drain under the write lock', async function () {
        const snapshot = `doc:${computeDocHash(this.beforeLines)}`
        this.UpdateManager.promises.lockUpdatesAndDo = async (
          method,
          ...args
        ) => {
          // A collaborator's edit was queued while the script was running.
          this.DocumentManager.promises.getDoc.resolves({
            lines: ['collaborator edit'],
            version: this.version + 1,
            alreadyLoaded: true,
          })
          return method(...args)
        }
        const result = await this.DocumentManager.promises.setDocWithLock(
          this.project_id,
          this.doc_id,
          this.afterLines,
          'upload',
          this.user_id,
          false,
          true,
          false,
          snapshot
        )
        expect(result).to.deep.equal({ versionConflict: true })
        this.DiffCodec.diffAsShareJsOp.called.should.equal(false)
        this.UpdateManager.promises.applyUpdate.called.should.equal(false)
      })

      for (const type of ['sharejs-text-ot', 'history-ot']) {
        it(`writes a matching ${type} snapshot at the locked version`, async function () {
          const history = {
            content: 'before old\nlines',
            trackedChanges: [
              {
                range: { pos: 6, length: 4 },
                tracking: {
                  type: 'delete',
                  userId: 'editor',
                  ts: new Date().toISOString(),
                },
              },
            ],
          }
          this.DocumentManager.promises.getDoc.resolves({
            lines: type === 'history-ot' ? history : this.beforeLines,
            version: this.version,
            alreadyLoaded: true,
            type,
          })
          await this.DocumentManager.promises.setDoc(
            this.project_id,
            this.doc_id,
            this.afterLines,
            'upload',
            this.user_id,
            false,
            true,
            false,
            `doc:${computeDocHash(this.beforeLines)}`
          )
          const manager =
            type === 'history-ot'
              ? this.HistoryOTUpdateManager
              : this.UpdateManager.promises
          manager.applyUpdate.should.have.been.calledOnce
          expect(manager.applyUpdate.firstCall.args[2].v).to.equal(this.version)
        })
      }

      it('refuses to diff or apply a write against a stale version', async function () {
        const result = await this.DocumentManager.promises.setDoc(
          this.project_id, this.doc_id, this.afterLines, this.source,
          this.user_id, false, true, false, this.version + 1
        )
        expect(result).to.deep.equal({ versionConflict: true })
        this.DiffCodec.diffAsShareJsOp.called.should.equal(false)
        this.UpdateManager.promises.applyUpdate.called.should.equal(false)
      })

      it('applies a write when the expected version matches', async function () {
        await this.DocumentManager.promises.setDoc(
          this.project_id, this.doc_id, this.afterLines, this.source,
          this.user_id, false, true, false, this.version
        )
        this.DiffCodec.diffAsShareJsOp.calledOnce.should.equal(true)
        this.UpdateManager.promises.applyUpdate.calledOnce.should.equal(true)
      })

      describe('when not loaded but with the same content', function () {
        beforeEach(async function () {
          this.DiffCodec.diffAsShareJsOp.returns([])
          this.DocumentManager.promises.getDoc = sinon.stub().resolves({
            lines: this.beforeLines,
            version: this.version,
            ranges: this.ranges,
            resolvedCommentIds: this.resolvedCommentIds,
            pathname: this.pathname,
            projectHistoryId: this.projectHistoryId,
            unflushedTime: this.unflushedTime,
            alreadyLoaded: false,
          })
          await this.DocumentManager.promises.setDoc(
            this.project_id,
            this.doc_id,
            this.beforeLines,
            this.source,
            this.user_id,
            false,
            true
          )
        })

        it('should not apply the diff as a ShareJS op', function () {
          this.UpdateManager.promises.applyUpdate.called.should.equal(false)
        })

        it('should increment the external update metric', function () {
          this.Metrics.inc
            .calledWith('external-update', 1, {
              status: 'noop',
              method: 'evict',
              path: this.source,
            })
            .should.equal(true)
        })

        it('should flush and delete the doc from redis', function () {
          this.DocumentManager.promises.flushAndDeleteDoc
            .calledWith(this.project_id, this.doc_id)
            .should.equal(true)
        })
      })

      describe('when already loaded with the same content', function () {
        beforeEach(async function () {
          this.DiffCodec.diffAsShareJsOp.returns([])
          await this.DocumentManager.promises.setDoc(
            this.project_id,
            this.doc_id,
            this.beforeLines,
            this.source,
            this.user_id,
            false,
            true
          )
        })

        it('should not apply the diff as a ShareJS op', function () {
          this.UpdateManager.promises.applyUpdate.called.should.equal(false)
        })

        it('should increment the external update metric', function () {
          this.Metrics.inc
            .calledWith('external-update', 1, {
              status: 'noop',
              method: 'flush',
              path: this.source,
            })
            .should.equal(true)
        })

        it('should flush the doc to Mongo', function () {
          this.DocumentManager.promises.flushDocIfLoaded
            .calledWith(this.project_id, this.doc_id)
            .should.equal(true)
        })
      })

      describe('when already loaded', function () {
        beforeEach(async function () {
          await this.DocumentManager.promises.setDoc(
            this.project_id,
            this.doc_id,
            this.afterLines,
            this.source,
            this.user_id,
            false,
            true
          )
        })

        it('should get the current doc lines', function () {
          this.DocumentManager.promises.getDoc
            .calledWith(this.project_id, this.doc_id)
            .should.equal(true)
        })

        it('should return a diff of the old and new lines', function () {
          this.DiffCodec.diffAsShareJsOp
            .calledWith(this.beforeLines, this.afterLines)
            .should.equal(true)
        })

        it('should apply the diff as a ShareJS op', function () {
          this.UpdateManager.promises.applyUpdate
            .calledWith(this.project_id, this.doc_id, {
              doc: this.doc_id,
              v: this.version,
              op: this.ops,
              meta: {
                type: 'external',
                source: this.source,
                user_id: this.user_id,
              },
            })
            .should.equal(true)
        })

        it('should increment the external update metric', function () {
          this.Metrics.inc
            .calledWith('external-update', 1, {
              status: 'diff',
              method: 'flush',
              path: this.source,
            })
            .should.equal(true)
        })

        it('should flush the doc to Mongo', function () {
          this.DocumentManager.promises.flushDocIfLoaded
            .calledWith(this.project_id, this.doc_id)
            .should.equal(true)
        })

        it('should not flush the project history', function () {
          this.HistoryManager.flushProjectChangesAsync.called.should.equal(
            false
          )
        })
      })

      describe('with track changes enabled', function () {
        beforeEach(async function () {
          await this.DocumentManager.promises.setDoc(
            this.project_id,
            this.doc_id,
            this.afterLines,
            this.source,
            this.user_id,
            false,
            true,
            true
          )
        })

        it('should apply the diff with a track changes id seed', function () {
          this.UpdateManager.promises.applyUpdate.should.have.been.calledWith(
            this.project_id,
            this.doc_id,
            sinon.match({
              doc: this.doc_id,
              v: this.version,
              op: this.ops,
              meta: sinon.match({
                type: 'external',
                source: this.source,
                user_id: this.user_id,
                tc: sinon.match(/^[0-9a-f]{18}$/),
              }),
            })
          )
        })
      })

      describe('when not already loaded', function () {
        beforeEach(async function () {
          this.DocumentManager.promises.getDoc = sinon.stub().resolves({
            lines: this.beforeLines,
            version: this.version,
            pathname: this.pathname,
            unflushedTime: null,
            alreadyLoaded: false,
          })
          await this.DocumentManager.promises.setDoc(
            this.project_id,
            this.doc_id,
            this.afterLines,
            this.source,
            this.user_id,
            false,
            true
          )
        })

        it('should flush and delete the doc from the doc updater', function () {
          this.DocumentManager.promises.flushAndDeleteDoc
            .calledWith(this.project_id, this.doc_id, {})
            .should.equal(true)
        })

        it('should increment the external update metric', function () {
          this.Metrics.inc
            .calledWith('external-update', 1, {
              status: 'diff',
              method: 'evict',
              path: this.source,
            })
            .should.equal(true)
        })

        it('should not flush the project history', function () {
          this.HistoryManager.flushProjectChangesAsync
            .calledWithExactly(this.project_id)
            .should.equal(true)
        })
      })

      describe('without new lines', function () {
        beforeEach(async function () {
          await expect(
            this.DocumentManager.promises.setDoc(
              this.project_id,
              this.doc_id,
              null,
              this.source,
              this.user_id,
              false,
              true
            )
          ).to.be.rejectedWith('No lines were provided to setDoc')
        })

        it('should not try to get the doc lines', function () {
          this.DocumentManager.promises.getDoc.called.should.equal(false)
        })
      })

      describe('with the undoing flag', function () {
        beforeEach(async function () {
          // Copy ops so we don't interfere with other tests
          this.ops = [
            { i: 'foo', p: 4 },
            { d: 'bar', p: 42 },
          ]
          this.DiffCodec.diffAsShareJsOp.returns(this.ops)
          await this.DocumentManager.promises.setDoc(
            this.project_id,
            this.doc_id,
            this.afterLines,
            this.source,
            this.user_id,
            true,
            true
          )
        })

        it('should set the undo flag on each op', function () {
          this.ops.map(op => op.u.should.equal(true))
        })
      })

      describe('with the external flag', function () {
        beforeEach(async function () {
          this.undoing = false
          // Copy ops so we don't interfere with other tests
          this.ops = [
            { i: 'foo', p: 4 },
            { d: 'bar', p: 42 },
          ]
          this.DiffCodec.diffAsShareJsOp.returns(this.ops)
          await this.DocumentManager.promises.setDoc(
            this.project_id,
            this.doc_id,
            this.afterLines,
            this.source,
            this.user_id,
            this.undoing,
            true
          )
        })

        it('should add the external type to update metadata', function () {
          this.UpdateManager.promises.applyUpdate
            .calledWith(this.project_id, this.doc_id, {
              doc: this.doc_id,
              v: this.version,
              op: this.ops,
              meta: {
                type: 'external',
                source: this.source,
                user_id: this.user_id,
              },
            })
            .should.equal(true)
        })
      })

      describe('without the external flag', function () {
        beforeEach(async function () {
          this.undoing = false
          // Copy ops so we don't interfere with other tests
          this.ops = [
            { i: 'foo', p: 4 },
            { d: 'bar', p: 42 },
          ]
          this.DiffCodec.diffAsShareJsOp.returns(this.ops)
          await this.DocumentManager.promises.setDoc(
            this.project_id,
            this.doc_id,
            this.afterLines,
            this.source,
            this.user_id,
            this.undoing,
            false
          )
        })

        it('should not add the external type to update metadata', function () {
          this.UpdateManager.promises.applyUpdate
            .calledWith(this.project_id, this.doc_id, {
              doc: this.doc_id,
              v: this.version,
              op: this.ops,
              meta: {
                source: this.source,
                user_id: this.user_id,
              },
            })
            .should.equal(true)
        })
      })
    })
  })

  describe('acceptChanges', function () {
    beforeEach(function () {
      this.change_id = 'mock-change-id'
      this.change_ids = [
        'mock-change-id-1',
        'mock-change-id-2',
        'mock-change-id-3',
        'mock-change-id-4',
      ]
      this.version = 34
      this.lines = ['original', 'lines']
      this.ranges = {
        entries: 'mock',
        comments: 'mock',
        changes: [
          { id: 'mock-change-id', metadata: { user_id: 'mock-user-id-0' } },
          { id: 'mock-change-id-1', metadata: { user_id: 'mock-user-id-1' } },
          { id: 'mock-change-id-2', metadata: { user_id: 'mock-user-id-2' } },
          { id: 'mock-change-id-3', metadata: { user_id: 'mock-user-id-3' } },
          { id: 'mock-change-id-4', metadata: { user_id: 'mock-user-id-4' } },
          { id: 'other-change-id', metadata: { user_id: 'other-user-id' } },
        ],
      }
      this.updated_ranges = { entries: 'updated', comments: 'updated' }
      this.DocumentManager.promises.getDoc = sinon.stub().resolves({
        lines: this.lines,
        version: this.version,
        ranges: this.ranges,
      })
      this.RangesManager.acceptChanges.returns(this.updated_ranges)
    })

    describe('successfully with a single change', function () {
      beforeEach(async function () {
        this.result = await this.DocumentManager.promises.acceptChanges(
          this.project_id,
          this.doc_id,
          [this.change_id]
        )
      })

      it("should get the document's current ranges", function () {
        this.DocumentManager.promises.getDoc
          .calledWith(this.project_id, this.doc_id)
          .should.equal(true)
      })

      it('should apply the accept change to the ranges', function () {
        this.RangesManager.acceptChanges.should.have.been.calledWith(
          this.project_id,
          this.doc_id,
          [this.change_id],
          this.ranges
        )
      })

      it('should save the updated ranges', function () {
        this.RedisManager.promises.updateDocument
          .calledWith(
            this.project_id,
            this.doc_id,
            this.lines,
            this.version,
            [],
            this.updated_ranges,
            {}
          )
          .should.equal(true)
      })

      it('should return the change contributors', function () {
        expect(this.result.changeContributors).to.deep.equal(['mock-user-id-0'])
      })
    })

    describe('successfully with multiple changes', function () {
      beforeEach(async function () {
        this.result = await this.DocumentManager.promises.acceptChanges(
          this.project_id,
          this.doc_id,
          this.change_ids
        )
      })

      it('should apply the accept change to the ranges', function () {
        this.RangesManager.acceptChanges
          .calledWith(
            this.project_id,
            this.doc_id,
            this.change_ids,
            this.ranges
          )
          .should.equal(true)
      })

      it('should return the change contributors', function () {
        expect(this.result.changeContributors).to.deep.equal([
          'mock-user-id-1',
          'mock-user-id-2',
          'mock-user-id-3',
          'mock-user-id-4',
        ])
      })
    })

    describe('preview building', function () {
      beforeEach(async function () {
        this.mockPreviews = [
          {
            sectionPath: ['Intro'],
            startLine: 1,
            changes: [{ i: 'x', p: 0 }],
            slice: 'x',
            sliceStart: 0,
            userIds: ['mock-user-id-0'],
          },
        ]
        this.buildSparseChangePreviews.returns(this.mockPreviews)
        this.result = await this.DocumentManager.promises.acceptChanges(
          this.project_id,
          this.doc_id,
          [this.change_id]
        )
      })

      it('should call buildSparseChangePreviews with the accepted changes and doc lines', function () {
        this.buildSparseChangePreviews.should.have.been.calledWith({
          changes: [
            { id: 'mock-change-id', metadata: { user_id: 'mock-user-id-0' } },
          ],
          lines: this.lines,
        })
      })

      it('should return the previews from the helper', function () {
        expect(this.result.previews).to.equal(this.mockPreviews)
      })
    })

    describe('when the doc is not found', function () {
      beforeEach(async function () {
        this.DocumentManager.promises.getDoc = sinon
          .stub()
          .resolves({ lines: null, version: null, ranges: null })
        await expect(
          this.DocumentManager.promises.acceptChanges(
            this.project_id,
            this.doc_id,
            [this.change_id]
          )
        ).to.be.rejectedWith(Errors.NotFoundError)
      })

      it('should not save anything', function () {
        this.RedisManager.promises.updateDocument.called.should.equal(false)
      })
    })
  })

  describe('getComment', function () {
    beforeEach(function () {
      this.ranges.comments = [
        {
          id: 'mock-comment-id-1',
        },
        {
          id: 'mock-comment-id-2',
        },
      ]
      this.DocumentManager.promises.getDoc = sinon.stub().resolves({
        lines: this.lines,
        version: this.version,
        ranges: this.ranges,
      })
    })

    describe('when comment exists', function () {
      beforeEach(async function () {
        await expect(
          this.DocumentManager.promises.getComment(
            this.project_id,
            this.doc_id,
            'mock-comment-id-1'
          )
        ).to.eventually.deep.equal({ id: 'mock-comment-id-1' })
      })

      it("should get the document's current ranges", function () {
        this.DocumentManager.promises.getDoc
          .calledWith(this.project_id, this.doc_id)
          .should.equal(true)
      })
    })

    describe('when comment doesnt exists', function () {
      beforeEach(async function () {
        await expect(
          this.DocumentManager.promises.getComment(
            this.project_id,
            this.doc_id,
            'mock-comment-id-x'
          )
        ).to.be.rejectedWith(Errors.NotFoundError)
      })

      it("should get the document's current ranges", function () {
        this.DocumentManager.promises.getDoc
          .calledWith(this.project_id, this.doc_id)
          .should.equal(true)
      })
    })

    describe('when the doc is not found', function () {
      beforeEach(async function () {
        this.DocumentManager.promises.getDoc = sinon
          .stub()
          .resolves({ lines: null, version: null, ranges: null })
        await expect(
          this.DocumentManager.promises.acceptChanges(
            this.project_id,
            this.doc_id,
            [this.change_id]
          )
        ).to.be.rejectedWith(Errors.NotFoundError)
      })
    })

    describe('when the doc uses history-ot', function () {
      beforeEach(function () {
        this.lines = {
          content: 'the quick brown fox',
          comments: [
            {
              id: 'mock-comment-id-1',
              ranges: [{ pos: 4, length: 5 }],
              resolved: true,
            },
          ],
        }
        this.DocumentManager.promises.getDoc = sinon.stub().resolves({
          lines: this.lines,
          version: this.version,
          ranges: {},
          type: 'history-ot',
        })
      })

      describe('when comment exists', function () {
        it('should return the comment in doc-updater format', async function () {
          await expect(
            this.DocumentManager.promises.getComment(
              this.project_id,
              this.doc_id,
              'mock-comment-id-1'
            )
          ).to.eventually.deep.equal({
            id: 'mock-comment-id-1',
            op: { p: 4, c: 'quick', t: 'mock-comment-id-1', resolved: true },
          })
        })
      })

      describe('when comment doesnt exists', function () {
        it('should throw a NotFoundError', async function () {
          await expect(
            this.DocumentManager.promises.getComment(
              this.project_id,
              this.doc_id,
              'mock-comment-id-x'
            )
          ).to.be.rejectedWith(Errors.NotFoundError)
        })
      })
    })
  })

  describe('deleteComment', function () {
    beforeEach(function () {
      this.comment_id = 'mock-comment-id'
      this.version = 34
      this.lines = ['original', 'lines']
      this.ranges = { comments: ['one', 'two', 'three'] }
      this.resolvedCommentIds = ['comment1']
      this.updated_ranges = { comments: ['one', 'three'] }
      this.historyRangesSupport = true
      this.DocumentManager.promises.getDoc = sinon.stub().resolves({
        lines: this.lines,
        version: this.version,
        ranges: this.ranges,
        resolvedCommentIds: this.resolvedCommentIds,
        pathname: this.pathname,
        projectHistoryId: this.projectHistoryId,
        unflushedTime: Date.now() - 1e9,
        alreadyLoaded: true,
        historyRangesSupport: this.historyRangesSupport,
      })
      this.RangesManager.deleteComment.returns(this.updated_ranges)
    })

    describe('successfully', function () {
      beforeEach(async function () {
        await this.DocumentManager.promises.deleteComment(
          this.project_id,
          this.doc_id,
          this.comment_id,
          this.user_id
        )
      })

      it("should get the document's current ranges", function () {
        this.DocumentManager.promises.getDoc
          .calledWith(this.project_id, this.doc_id)
          .should.equal(true)
      })

      it('should delete the comment from the ranges', function () {
        this.RangesManager.deleteComment
          .calledWith(this.comment_id, this.ranges)
          .should.equal(true)
      })

      it('should save the updated ranges', function () {
        this.RedisManager.promises.updateDocument
          .calledWith(
            this.project_id,
            this.doc_id,
            this.lines,
            this.version,
            [],
            this.updated_ranges,
            {}
          )
          .should.equal(true)
      })

      it('should unset the comment resolved state', function () {
        this.RedisManager.promises.updateCommentState.should.have.been.calledWith(
          this.doc_id,
          this.comment_id,
          false
        )
      })

      it('should queue the delete comment operation', function () {
        this.ProjectHistoryRedisManager.promises.queueOps.should.have.been.calledWith(
          this.project_id,
          JSON.stringify({
            pathname: this.pathname,
            deleteComment: this.comment_id,
            meta: {
              ts: new Date(),
              user_id: this.user_id,
            },
          })
        )
      })
    })

    describe('when the doc uses history-ot', function () {
      beforeEach(async function () {
        this.lines = {
          content: 'the quick brown fox',
          comments: [{ id: this.comment_id, ranges: [{ pos: 4, length: 5 }] }],
        }
        this.DocumentManager.promises.getDoc = sinon.stub().resolves({
          lines: this.lines,
          version: this.version,
          ranges: {},
          pathname: this.pathname,
          historyRangesSupport: true,
          type: 'history-ot',
        })
        await this.DocumentManager.promises.deleteComment(
          this.project_id,
          this.doc_id,
          this.comment_id,
          this.user_id
        )
      })

      it('should apply a deleteComment operation', function () {
        this.HistoryOTUpdateManager.applyUpdate.should.have.been.calledWith(
          this.project_id,
          this.doc_id,
          {
            doc: this.doc_id,
            op: [{ deleteComment: this.comment_id }],
            v: this.version,
            meta: { user_id: this.user_id },
          }
        )
      })

      it('should not update the document in redis directly', function () {
        this.RangesManager.deleteComment.called.should.equal(false)
        this.RedisManager.promises.updateDocument.called.should.equal(false)
        this.RedisManager.promises.updateCommentState.called.should.equal(false)
        this.ProjectHistoryRedisManager.promises.queueOps.called.should.equal(
          false
        )
      })
    })

    describe('when the doc is not found', function () {
      beforeEach(async function () {
        this.DocumentManager.promises.getDoc = sinon
          .stub()
          .resolves({ lines: null, version: null, ranges: null })
        await expect(
          this.DocumentManager.promises.acceptChanges(
            this.project_id,
            this.doc_id,
            [this.comment_id]
          )
        ).to.be.rejectedWith(Errors.NotFoundError)
      })

      it('should not save anything', function () {
        this.RedisManager.promises.updateDocument.called.should.equal(false)
      })
    })
  })

  describe('addComment', function () {
    beforeEach(function () {
      this.comment_id = 'mock-comment-id'
      this.version = 34
      this.lines = ['the quick', 'brown fox']
      this.offset = 4
      this.content = 'quick'
      this.DocumentManager.promises.getDoc = sinon.stub().resolves({
        lines: this.lines,
        version: this.version,
        ranges: {},
        pathname: this.pathname,
        projectHistoryId: this.projectHistoryId,
        unflushedTime: Date.now() - 1e9,
        alreadyLoaded: true,
        historyRangesSupport: false,
        type: 'sharejs-text-ot',
      })
      this.DocumentManager.promises.flushDocIfLoaded = sinon.stub().resolves()
      this.DocumentManager.promises.flushAndDeleteDoc = sinon.stub().resolves()
    })

    describe('successfully', function () {
      beforeEach(async function () {
        this.result = await this.DocumentManager.promises.addComment(
          this.project_id,
          this.doc_id,
          this.comment_id,
          this.user_id,
          this.offset,
          this.content
        )
      })

      it('should apply a comment op at the offset', function () {
        this.UpdateManager.promises.applyUpdate.should.have.been.calledWith(
          this.project_id,
          this.doc_id,
          {
            doc: this.doc_id,
            op: [{ c: this.content, p: this.offset, t: this.comment_id }],
            v: this.version,
            meta: { user_id: this.user_id },
          }
        )
      })

      it('should return no conflict', function () {
        expect(this.result).to.deep.equal({})
      })

      it('should flush the doc when it is already loaded', function () {
        this.DocumentManager.promises.flushDocIfLoaded
          .calledWith(this.project_id, this.doc_id)
          .should.equal(true)
        this.DocumentManager.promises.flushAndDeleteDoc.called.should.equal(
          false
        )
      })
    })

    describe('when the doc was not loaded', function () {
      beforeEach(async function () {
        this.DocumentManager.promises.getDoc = sinon.stub().resolves({
          lines: this.lines,
          version: this.version,
          ranges: {},
          pathname: this.pathname,
          projectHistoryId: this.projectHistoryId,
          alreadyLoaded: false,
          historyRangesSupport: false,
          type: 'sharejs-text-ot',
        })
        await this.DocumentManager.promises.addComment(
          this.project_id,
          this.doc_id,
          this.comment_id,
          this.user_id,
          this.offset,
          this.content
        )
      })

      it('should flush and delete the doc', function () {
        this.DocumentManager.promises.flushAndDeleteDoc
          .calledWith(this.project_id, this.doc_id, {})
          .should.equal(true)
        this.DocumentManager.promises.flushDocIfLoaded.called.should.equal(
          false
        )
      })

      it('should flush the project changes to history', function () {
        this.HistoryManager.flushProjectChangesAsync
          .calledWith(this.project_id)
          .should.equal(true)
      })
    })

    describe('when flushing a doc that was not loaded fails', function () {
      beforeEach(function () {
        this.DocumentManager.promises.getDoc = sinon.stub().resolves({
          lines: this.lines,
          version: this.version,
          ranges: {},
          pathname: this.pathname,
          alreadyLoaded: false,
          historyRangesSupport: false,
          type: 'sharejs-text-ot',
        })
        this.DocumentManager.promises.flushAndDeleteDoc = sinon
          .stub()
          .rejects(new Error('boom!'))
      })

      it('should still flush the project changes to history', async function () {
        await expect(
          this.DocumentManager.promises.addComment(
            this.project_id,
            this.doc_id,
            this.comment_id,
            this.user_id,
            this.offset,
            this.content
          )
        ).to.be.rejectedWith('boom!')
        this.HistoryManager.flushProjectChangesAsync
          .calledWith(this.project_id)
          .should.equal(true)
      })
    })

    describe('when the text at the offset has changed', function () {
      beforeEach(function () {
        this.DocumentManager.promises.getDoc = sinon.stub().resolves({
          lines: ['the slow', 'brown fox'],
          version: this.version,
          ranges: {},
          pathname: this.pathname,
          alreadyLoaded: true,
          historyRangesSupport: false,
          type: 'sharejs-text-ot',
        })
      })

      it('should return a conflict and change nothing', async function () {
        const result = await this.DocumentManager.promises.addComment(
          this.project_id,
          this.doc_id,
          this.comment_id,
          this.user_id,
          this.offset,
          this.content
        )
        expect(result).to.deep.equal({ conflict: true })
        this.UpdateManager.promises.applyUpdate.called.should.equal(false)
        this.DocumentManager.promises.flushDocIfLoaded.called.should.equal(
          false
        )
      })
    })

    describe('when the doc is not found', function () {
      beforeEach(function () {
        this.DocumentManager.promises.getDoc = sinon
          .stub()
          .resolves({ lines: null, version: null, ranges: null })
      })

      it('should throw a NotFoundError and change nothing', async function () {
        await expect(
          this.DocumentManager.promises.addComment(
            this.project_id,
            this.doc_id,
            this.comment_id,
            this.user_id,
            this.offset,
            this.content
          )
        ).to.be.rejectedWith(Errors.NotFoundError)
        this.UpdateManager.promises.applyUpdate.called.should.equal(false)
      })
    })

    describe('when the doc uses history-ot', function () {
      beforeEach(function () {
        this.DocumentManager.promises.getDoc = sinon.stub().resolves({
          lines: { content: 'the quick brown fox', comments: [] },
          version: this.version,
          ranges: {},
          pathname: this.pathname,
          alreadyLoaded: true,
          historyRangesSupport: true,
          type: 'history-ot',
        })
      })

      it('should throw an OTTypeMismatchError and change nothing', async function () {
        await expect(
          this.DocumentManager.promises.addComment(
            this.project_id,
            this.doc_id,
            this.comment_id,
            this.user_id,
            this.offset,
            this.content
          )
        ).to.be.rejectedWith(Errors.OTTypeMismatchError)
        this.UpdateManager.promises.applyUpdate.called.should.equal(false)
      })
    })
  })

  describe('updateCommentState', function () {
    beforeEach(function () {
      this.comment_id = 'mock-comment-id'
      this.version = 34
    })

    describe('with sharejs-text-ot and history ranges support', function () {
      beforeEach(async function () {
        this.DocumentManager.promises.getDoc = sinon.stub().resolves({
          lines: this.lines,
          version: this.version,
          ranges: this.ranges,
          pathname: this.pathname,
          historyRangesSupport: true,
          type: 'sharejs-text-ot',
        })
        await this.DocumentManager.promises.updateCommentState(
          this.project_id,
          this.doc_id,
          this.comment_id,
          this.user_id,
          true
        )
      })

      it('should update the comment state in redis', function () {
        this.RedisManager.promises.updateCommentState.should.have.been.calledWith(
          this.doc_id,
          this.comment_id,
          true
        )
      })

      it('should queue the comment state operation', function () {
        this.ProjectHistoryRedisManager.promises.queueOps.should.have.been.calledWith(
          this.project_id,
          JSON.stringify({
            pathname: this.pathname,
            commentId: this.comment_id,
            resolved: true,
            meta: {
              ts: new Date(),
              user_id: this.user_id,
            },
          })
        )
      })
    })

    describe('when the doc uses history-ot', function () {
      beforeEach(async function () {
        this.lines = {
          content: 'the quick brown fox',
          comments: [{ id: this.comment_id, ranges: [{ pos: 4, length: 5 }] }],
        }
        this.DocumentManager.promises.getDoc = sinon.stub().resolves({
          lines: this.lines,
          version: this.version,
          ranges: {},
          pathname: this.pathname,
          historyRangesSupport: true,
          type: 'history-ot',
        })
        await this.DocumentManager.promises.updateCommentState(
          this.project_id,
          this.doc_id,
          this.comment_id,
          this.user_id,
          true
        )
      })

      it('should apply a commentState operation', function () {
        this.HistoryOTUpdateManager.applyUpdate.should.have.been.calledWith(
          this.project_id,
          this.doc_id,
          {
            doc: this.doc_id,
            op: [{ resolved: true, commentId: this.comment_id }],
            v: this.version,
            meta: { user_id: this.user_id },
          }
        )
      })

      it('should not update the comment state in redis directly', function () {
        this.RedisManager.promises.updateCommentState.called.should.equal(false)
        this.ProjectHistoryRedisManager.promises.queueOps.called.should.equal(
          false
        )
      })
    })

    describe('when the doc is not found', function () {
      beforeEach(async function () {
        this.DocumentManager.promises.getDoc = sinon
          .stub()
          .resolves({ lines: null, version: null, ranges: null })
        await expect(
          this.DocumentManager.promises.updateCommentState(
            this.project_id,
            this.doc_id,
            this.comment_id,
            this.user_id,
            true
          )
        ).to.be.rejectedWith(Errors.NotFoundError)
      })

      it('should not update anything', function () {
        this.RedisManager.promises.updateCommentState.called.should.equal(false)
        this.ProjectHistoryRedisManager.promises.queueOps.called.should.equal(
          false
        )
      })
    })
  })

  describe('getDocAndFlushIfOld', function () {
    beforeEach(function () {
      this.DocumentManager.promises.flushDocIfLoaded = sinon.stub().resolves()
    })

    describe('when the doc is in Redis', function () {
      describe('and has changes to be flushed', function () {
        beforeEach(async function () {
          this.DocumentManager.promises.getDoc = sinon.stub().resolves({
            lines: this.lines,
            version: this.version,
            ranges: this.ranges,
            projectHistoryId: this.projectHistoryId,
            pathname: this.pathname,
            unflushedTime: Date.now() - 2 * this.Settings.maxUnflushedAgeMs, // document is older than max unflushed age
            alreadyLoaded: true,
          })
          this.result = await this.DocumentManager.promises.getDocAndFlushIfOld(
            this.project_id,
            this.doc_id
          )
        })

        it('should get the doc', function () {
          this.DocumentManager.promises.getDoc
            .calledWith(this.project_id, this.doc_id)
            .should.equal(true)
        })

        it('should flush the doc', function () {
          this.DocumentManager.promises.flushDocIfLoaded
            .calledWith(this.project_id, this.doc_id)
            .should.equal(true)
        })

        it('should return the lines and versions', function () {
          expect(this.result).to.deep.equal({
            lines: this.lines,
            version: this.version,
          })
        })
      })

      describe("and has only changes that don't need to be flushed", function () {
        beforeEach(async function () {
          this.DocumentManager.promises.getDoc = sinon.stub().resolves({
            lines: this.lines,
            version: this.version,
            ranges: this.ranges,
            pathname: this.pathname,
            unflushedTime: Date.now() - 0.5 * this.Settings.maxUnflushedAgeMs, // document is not old enough to trigger flush
            alreadyLoaded: true,
          })
          this.result = await this.DocumentManager.promises.getDocAndFlushIfOld(
            this.project_id,
            this.doc_id
          )
        })

        it('should get the doc', function () {
          this.DocumentManager.promises.getDoc
            .calledWith(this.project_id, this.doc_id)
            .should.equal(true)
        })

        it('should not flush the doc', function () {
          this.DocumentManager.promises.flushDocIfLoaded.called.should.equal(
            false
          )
        })

        it('should return the lines and versions', function () {
          expect(this.result).to.deep.equal({
            lines: this.lines,
            version: this.version,
          })
        })
      })
    })

    describe('when the doc is not in Redis', function () {
      beforeEach(async function () {
        this.DocumentManager.promises.getDoc = sinon.stub().resolves({
          lines: this.lines,
          version: this.version,
          ranges: this.ranges,
          alreadyLoaded: false,
        })
        this.result = await this.DocumentManager.promises.getDocAndFlushIfOld(
          this.project_id,
          this.doc_id
        )
      })

      it('should get the doc', function () {
        this.DocumentManager.promises.getDoc
          .calledWith(this.project_id, this.doc_id)
          .should.equal(true)
      })

      it('should not flush the doc', function () {
        this.DocumentManager.promises.flushDocIfLoaded.called.should.equal(
          false
        )
      })

      it('should return the lines and versions', function () {
        expect(this.result).to.deep.equal({
          lines: this.lines,
          version: this.version,
        })
      })
    })
  })

  describe('renameDoc', function () {
    beforeEach(function () {
      this.update = 'some-update'
    })

    describe('successfully', function () {
      beforeEach(async function () {
        await this.DocumentManager.promises.renameDoc(
          this.project_id,
          this.doc_id,
          this.user_id,
          this.update,
          this.projectHistoryId
        )
      })

      it('should rename the document', function () {
        this.RedisManager.promises.renameDoc
          .calledWith(
            this.project_id,
            this.doc_id,
            this.user_id,
            this.update,
            this.projectHistoryId
          )
          .should.equal(true)
      })
    })
  })

  describe('resyncDocContents', function () {
    describe('when doc is loaded in redis', function () {
      beforeEach(async function () {
        this.pathnameFromProjectStructureUpdate = '/foo/bar.tex'
        this.RedisManager.promises.getDoc.resolves({
          lines: this.lines,
          version: this.version,
          ranges: this.ranges,
          resolvedCommentIds: this.resolvedCommentIds,
          pathname: this.pathname,
          projectHistoryId: this.projectHistoryId,
          historyRangesSupport: this.historyRangesSupport,
        })
        await this.DocumentManager.promises.resyncDocContents(
          this.project_id,
          this.doc_id,
          this.pathnameFromProjectStructureUpdate
        )
      })

      it('gets the doc contents from redis', function () {
        this.RedisManager.promises.getDoc
          .calledWith(this.project_id, this.doc_id)
          .should.equal(true)
      })

      it('queues a resync doc content update', function () {
        this.ProjectHistoryRedisManager.promises.queueResyncDocContent
          .calledWith(
            this.project_id,
            this.projectHistoryId,
            this.doc_id,
            this.lines,
            this.ranges,
            this.resolvedCommentIds,
            this.version,
            this.pathnameFromProjectStructureUpdate,
            this.historyRangesSupport
          )
          .should.equal(true)
      })
    })

    describe('when doc is not loaded in redis', function () {
      beforeEach(async function () {
        this.pathnameFromProjectStructureUpdate = '/foo/bar.tex'
        this.RedisManager.promises.getDoc.resolves({})
        this.PersistenceManager.promises.getDoc.resolves({
          lines: this.lines,
          version: this.version,
          ranges: this.ranges,
          resolvedCommentIds: this.resolvedCommentIds,
          pathname: this.pathname,
          projectHistoryId: this.projectHistoryId,
          historyRangesSupport: this.historyRangesSupport,
        })
        await this.DocumentManager.promises.resyncDocContents(
          this.project_id,
          this.doc_id,
          this.pathnameFromProjectStructureUpdate
        )
      })

      it('tries to get the doc contents from redis', function () {
        this.RedisManager.promises.getDoc
          .calledWith(this.project_id, this.doc_id)
          .should.equal(true)
      })

      it('gets the doc contents from web', function () {
        this.PersistenceManager.promises.getDoc
          .calledWith(this.project_id, this.doc_id, { peek: true })
          .should.equal(true)
      })

      it('queues a resync doc content update', function () {
        this.ProjectHistoryRedisManager.promises.queueResyncDocContent
          .calledWith(
            this.project_id,
            this.projectHistoryId,
            this.doc_id,
            this.lines,
            this.ranges,
            this.resolvedCommentIds,
            this.version,
            this.pathnameFromProjectStructureUpdate,
            this.historyRangesSupport
          )
          .should.equal(true)
      })
    })

    describe('when a doc has no ranges in docstore', function () {
      beforeEach(async function () {
        this.pathnameFromProjectStructureUpdate = '/foo/bar.tex'
        this.RedisManager.promises.getDoc.resolves({})
        this.PersistenceManager.promises.getDoc.resolves({
          lines: this.lines,
          version: this.version,
          ranges: undefined,
          resolvedCommentIds: [],
          pathname: this.pathname,
          projectHistoryId: this.projectHistoryId,
          historyRangesSupport: this.historyRangesSupport,
        })
        await this.DocumentManager.promises.resyncDocContents(
          this.project_id,
          this.doc_id,
          this.pathnameFromProjectStructureUpdate
        )
      })

      it('gets the doc contents from web', function () {
        this.PersistenceManager.promises.getDoc
          .calledWith(this.project_id, this.doc_id, { peek: true })
          .should.equal(true)
      })

      it('queues a resync doc content update with an empty ranges object', function () {
        this.ProjectHistoryRedisManager.promises.queueResyncDocContent
          .calledWith(
            this.project_id,
            this.projectHistoryId,
            this.doc_id,
            this.lines,
            {},
            [],
            this.version,
            this.pathnameFromProjectStructureUpdate,
            this.historyRangesSupport
          )
          .should.equal(true)
      })
    })
  })

  describe('appendToDoc', function () {
    describe('sucessfully', function () {
      beforeEach(async function () {
        this.lines = ['one', 'two', 'three']
        this.DocumentManager.promises.setDoc = sinon
          .stub()
          .resolves({ rev: '123' })
        this.DocumentManager.promises.getDoc = sinon.stub().resolves({
          lines: this.lines,
        })
        this.result = await this.DocumentManager.promises.appendToDoc(
          this.project_id,
          this.doc_id,
          ['four', 'five', 'six'],
          this.source,
          this.user_id
        )
      })

      it('should call setDoc with concatenated lines', function () {
        this.DocumentManager.promises.setDoc
          .calledWith(
            this.project_id,
            this.doc_id,
            ['one', 'two', 'three', 'four', 'five', 'six'],
            this.source,
            this.user_id,
            false,
            false
          )
          .should.equal(true)
      })

      it('should return output from setDoc', function () {
        this.result.should.deep.equal({ rev: '123' })
      })
    })

    describe('when doc would become too big', function () {
      beforeEach(async function () {
        this.Settings.max_doc_length = 100
        this.lines = ['one', 'two', 'three']
        this.DocumentManager.promises.setDoc = sinon
          .stub()
          .resolves({ rev: '123' })
        this.DocumentManager.promises.getDoc = sinon.stub().resolves({
          lines: this.lines,
        })
      })

      it('should fail with FileTooLarge error', async function () {
        expect(
          this.DocumentManager.promises.appendToDoc(
            this.project_id,
            this.doc_id,
            ['x'.repeat(1000)],
            this.source,
            this.user_id
          )
        ).to.eventually.be.rejectedWith(Errors.FileTooLargeError)
      })
    })
  })
})
