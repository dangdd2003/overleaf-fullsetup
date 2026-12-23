import sinon from 'sinon'
import { expect } from 'chai'
import mongodb from 'mongodb-legacy'
import tk from 'timekeeper'
import { strict as esmock } from 'esmock'
const { ObjectId } = mongodb

const MODULE_PATH = '../../../../app/js/LabelsManager.js'

describe('LabelsManager', function () {
  beforeEach(async function () {
    this.now = new Date()
    tk.freeze(this.now)
    this.db = {
      projectHistoryLabels: {
        deleteOne: sinon.stub(),
        find: sinon.stub(),
        insertOne: sinon.stub(),
      },
    }
    this.mongodb = {
      ObjectId,
      db: this.db,
    }
    this.HistoryStoreManager = {
      getChunkAtVersion: sinon.stub().yields(),
    }
    this.UpdatesProcessor = {
      processUpdatesForProject: sinon.stub().yields(),
    }
    this.WebApiManager = {
      getHistoryId: sinon.stub(),
    }
    this.LabelsManager = await esmock(MODULE_PATH, {
      '../../../../app/js/mongodb.js': this.mongodb,
      '../../../../app/js/HistoryStoreManager.js': this.HistoryStoreManager,
      '../../../../app/js/UpdatesProcessor.js': this.UpdatesProcessor,
      '../../../../app/js/WebApiManager.js': this.WebApiManager,
    })

    this.project_id = new ObjectId().toString()
    this.historyId = 123
    this.user_id = new ObjectId().toString()
    this.label_id = new ObjectId().toString()
    this.callback = sinon.stub()
  })

  afterEach(function () {
    tk.reset()
  })

  describe('getLabels', function () {
    beforeEach(function () {
      this.label = {
        _id: new ObjectId(),
        comment: 'some comment',
        version: 123,
        user_id: new ObjectId(),
        created_at: new Date(),
      }

      this.db.projectHistoryLabels.find.returns({
        toArray: sinon.stub().yields(null, [this.label]),
      })
    })

    describe('with valid project id', function () {
      beforeEach(function () {
        this.LabelsManager.getLabels(this.project_id, this.callback)
      })

      it('gets the labels state from mongo', function () {
        expect(this.db.projectHistoryLabels.find).to.have.been.calledWith({
          project_id: new ObjectId(this.project_id),
        })
      })

      it('returns formatted labels', function () {
        expect(this.callback).to.have.been.calledWith(null, [
          sinon.match({
            id: this.label._id,
            comment: this.label.comment,
            version: this.label.version,
            user_id: this.label.user_id,
            created_at: this.label.created_at,
          }),
        ])
      })
    })

    describe('with invalid project id', function () {
      it('returns an error', function (done) {
        this.LabelsManager.getLabels('invalid id', error => {
          expect(error).to.exist
          done()
        })
      })
    })
  })

  describe('createLabel', function () {
    beforeEach(function () {
      this.version = 123
      this.comment = 'a comment'
      this.WebApiManager.getHistoryId.yields(null, this.historyId)
    })

    describe('with createdAt', function () {
      beforeEach(function () {
        this.createdAt = new Date(1)
        this.db.projectHistoryLabels.insertOne.yields(null, {
          insertedId: new ObjectId(this.label_id),
        })
        this.LabelsManager.createLabel(
          this.project_id,
          this.user_id,
          this.version,
          this.comment,
          this.createdAt,
          true,
          undefined,
          this.callback
        )
      })

      it('flushes unprocessed updates', function () {
        expect(
          this.UpdatesProcessor.processUpdatesForProject
        ).to.have.been.calledWith(this.project_id)
      })

      it('finds the V1 project id', function () {
        expect(this.WebApiManager.getHistoryId).to.have.been.calledWith(
          this.project_id
        )
      })

      it('checks there is a chunk for the project + version', function () {
        expect(
          this.HistoryStoreManager.getChunkAtVersion
        ).to.have.been.calledWith(this.project_id, this.historyId, this.version)
      })

      it('create the label in mongo', function () {
        expect(this.db.projectHistoryLabels.insertOne).to.have.been.calledWith(
          sinon.match({
            project_id: new ObjectId(this.project_id),
            comment: this.comment,
            version: this.version,
            user_id: new ObjectId(this.user_id),
            created_at: this.createdAt,
          }),
          sinon.match.any
        )
      })

      it('returns the label', function () {
        expect(this.callback).to.have.been.calledWith(null, {
          id: new ObjectId(this.label_id),
          comment: this.comment,
          version: this.version,
          user_id: new ObjectId(this.user_id),
          created_at: this.createdAt,
        })
      })
    })

    describe('without createdAt', function () {
      beforeEach(function () {
        this.db.projectHistoryLabels.insertOne.yields(null, {
          insertedId: new ObjectId(this.label_id),
        })
        this.LabelsManager.createLabel(
          this.project_id,
          this.user_id,
          this.version,
          this.comment,
          undefined,
          true,
          undefined,
          this.callback
        )
      })

      it('create the label with the current date', function () {
        expect(this.db.projectHistoryLabels.insertOne).to.have.been.calledWith(
          sinon.match({
            project_id: new ObjectId(this.project_id),
            comment: this.comment,
            version: this.version,
            user_id: new ObjectId(this.user_id),
            created_at: this.now,
          })
        )
      })
    })

    describe('with shouldValidateExists = false', function () {
      beforeEach(function () {
        this.createdAt = new Date(1)
        this.db.projectHistoryLabels.insertOne.yields(null, {
          insertedId: new ObjectId(this.label_id),
        })
        this.LabelsManager.createLabel(
          this.project_id,
          this.user_id,
          this.version,
          this.comment,
          this.createdAt,
          false,
          undefined,
          this.callback
        )
      })

      it('checks there is a chunk for the project + version', function () {
        expect(this.HistoryStoreManager.getChunkAtVersion).to.not.have.been
          .called
      })
    })

    describe('with no userId', function () {
      beforeEach(function () {
        this.db.projectHistoryLabels.insertOne.yields(null, {
          insertedId: new ObjectId(this.label_id),
        })
        const userId = undefined
        this.LabelsManager.createLabel(
          this.project_id,
          userId,
          this.version,
          this.comment,
          this.createdAt,
          false,
          undefined,
          this.callback
        )
      })

      it('creates the label without user_id', function () {
        expect(this.db.projectHistoryLabels.insertOne).to.have.been.calledWith(
          sinon.match({
            project_id: new ObjectId(this.project_id),
            comment: this.comment,
            version: this.version,
            user_id: undefined,
            created_at: this.now,
          })
        )
      })
    })

    describe('with automatic', function () {
      beforeEach(function () {
        this.projectId = new ObjectId(this.project_id)
        this.db.projectHistoryLabels.insertOne.yields(null, {
          insertedId: new ObjectId(this.label_id),
        })
        this.db.projectHistoryLabels.findOne = sinon.stub().yields(null, null)
        this.db.projectHistoryLabels.deleteMany = sinon.stub().yields()
        this.cursor = {
          sort: sinon.stub().returnsThis(),
          skip: sinon.stub().returnsThis(),
          project: sinon.stub().returnsThis(),
          toArray: sinon.stub().yields(null, []),
        }
        this.db.projectHistoryLabels.find.returns(this.cursor)
        this.createAutomaticLabel = () =>
          this.LabelsManager.createLabel(
            this.project_id,
            this.user_id,
            this.version,
            this.comment,
            undefined,
            false,
            'ai-edit',
            this.callback
          )
      })

      it('stores and returns the field', function () {
        this.createAutomaticLabel()
        expect(this.db.projectHistoryLabels.insertOne).to.have.been.calledWith(
          sinon.match({ automatic: 'ai-edit', version: this.version })
        )
        expect(this.callback).to.have.been.calledWith(
          null,
          sinon.match({
            id: new ObjectId(this.label_id),
            automatic: 'ai-edit',
          })
        )
        expect(this.db.projectHistoryLabels.deleteMany).not.to.have.been.called
      })

      it('returns the label a version already has', function () {
        const _id = new ObjectId()
        this.db.projectHistoryLabels.findOne.yields(null, {
          _id,
          comment: 'by hand',
          version: this.version,
        })
        this.createAutomaticLabel()
        expect(this.db.projectHistoryLabels.findOne).to.have.been.calledWith({
          project_id: this.projectId,
          version: this.version,
        })
        expect(this.db.projectHistoryLabels.insertOne).not.to.have.been.called
        expect(this.callback).to.have.been.calledWith(
          null,
          sinon.match({ id: _id, comment: 'by hand' })
        )
        expect(this.callback.firstCall.args[1]).not.to.have.property(
          'automatic'
        )
      })

      it('deletes the automatic labels after the newest 20, and no other', function () {
        const oldest = new ObjectId()
        this.cursor.toArray.yields(null, [{ _id: oldest }])
        this.createAutomaticLabel()
        const automaticLabels = {
          project_id: this.projectId,
          automatic: { $exists: true },
        }
        expect(this.db.projectHistoryLabels.find).to.have.been.calledWith(
          automaticLabels
        )
        expect(this.cursor.sort).to.have.been.calledWith({
          created_at: -1,
          _id: -1,
        })
        expect(this.cursor.skip).to.have.been.calledWith(20)
        expect(this.db.projectHistoryLabels.deleteMany).to.have.been.calledWith(
          { ...automaticLabels, _id: { $in: [oldest] } }
        )
      })

      it('still returns the label when the cleanup fails', function () {
        this.cursor.toArray.yields(new Error('mongo down'))
        this.createAutomaticLabel()
        expect(this.callback).to.have.been.calledOnceWith(
          null,
          sinon.match({ automatic: 'ai-edit' })
        )
      })
    })
  })

  describe('deleteLabelForUser', function () {
    beforeEach(function () {
      this.db.projectHistoryLabels.deleteOne.yields()
      this.LabelsManager.deleteLabelForUser(
        this.project_id,
        this.user_id,
        this.label_id,
        this.callback
      )
    })

    it('removes the label from the database', function () {
      expect(this.db.projectHistoryLabels.deleteOne).to.have.been.calledWith(
        {
          _id: new ObjectId(this.label_id),
          project_id: new ObjectId(this.project_id),
          user_id: new ObjectId(this.user_id),
        },
        this.callback
      )
    })
  })

  describe('deleteLabel', function () {
    beforeEach(function () {
      this.db.projectHistoryLabels.deleteOne.yields()
      this.LabelsManager.deleteLabel(
        this.project_id,
        this.label_id,
        this.callback
      )
    })

    it('removes the label from the database', function () {
      expect(this.db.projectHistoryLabels.deleteOne).to.have.been.calledWith(
        {
          _id: new ObjectId(this.label_id),
          project_id: new ObjectId(this.project_id),
        },
        this.callback
      )
    })
  })
})
