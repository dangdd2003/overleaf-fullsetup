const sinon = require('sinon')
const { expect } = require('chai')
const SandboxedModule = require('sandboxed-module')
const tk = require('timekeeper')
const Errors = require('../../../../app/js/Errors')

const MODULE_PATH = '../../../../app/js/StaleCopyGuard.js'

describe('StaleCopyGuard', function () {
  beforeEach(function () {
    tk.freeze(new Date())
    this.rclient = { on: sinon.stub() }
    this.getDoc = sinon.stub().resolves({ version: 10 })
    this.guard = SandboxedModule.require(MODULE_PATH, {
      requires: {
        './Errors': Errors,
        './Metrics': { inc: sinon.stub() },
        './PersistenceManager': { promises: { getDoc: this.getDoc } },
        './RedisManager': { rclient: this.rclient },
      },
    })
    this.reconnect = () => this.rclient.on.withArgs('ready').firstCall.args[1]()
    this.isStale = version => this.guard.isStale('project', 'doc', version)
  })

  afterEach(function () {
    tk.reset()
  })

  it('finds a doc that is older than the stored one, each time', async function () {
    expect(await this.isStale(9)).to.equal(true)
    // Edits do not make it a newer one
    expect(await this.isStale(12)).to.equal(true)
  })

  it('reads the stored doc once, without unarchiving it', async function () {
    expect(await this.isStale(10)).to.equal(false)
    expect(await this.isStale(11)).to.equal(false)
    sinon.assert.calledOnceWithExactly(this.getDoc, 'project', 'doc', {
      peek: true,
    })
  })

  it('checks again after redis was away', async function () {
    await this.isStale(10)
    this.guard.markChecked('other')
    this.reconnect()
    expect(await this.isStale(8)).to.equal(true)
    expect(await this.guard.isStale('project', 'other', 8)).to.equal(true)
  })

  it('does not check a doc that was just loaded or saved', async function () {
    this.guard.markChecked('doc')
    expect(await this.isStale(1)).to.equal(false)
    sinon.assert.notCalled(this.getDoc)
  })

  it('checks a doc again after it was removed', async function () {
    this.guard.markChecked('doc')
    this.guard.forget('doc')
    expect(await this.isStale(9)).to.equal(true)
  })

  it('uses the doc while storage is down, and then compares the first version', async function () {
    this.getDoc.rejects(new Error('down'))
    expect(await this.isStale(9)).to.equal(false)
    // Not asked at each step of an update
    expect(await this.isStale(10)).to.equal(false)
    sinon.assert.calledOnce(this.getDoc)

    this.getDoc.resolves({ version: 10 })
    tk.freeze(new Date(Date.now() + 5000))
    expect(await this.isStale(12)).to.equal(true)
  })

  it('knows its own save when the reply to it was lost', async function () {
    this.getDoc.rejects(new Error('down'))
    expect(await this.isStale(9)).to.equal(false)
    this.guard.noteSave('doc', 12, ['mine'])

    // Another text with the version of that save is still newer
    tk.freeze(new Date(Date.now() + 5000))
    this.getDoc.resolves({ version: 12, lines: ['other'] })
    expect(await this.isStale(12)).to.equal(true)

    this.getDoc.resolves({ version: 12, lines: ['mine'] })
    expect(await this.isStale(15)).to.equal(false)
  })

  it('knows its own save of a doc in the history format', async function () {
    this.getDoc.rejects(new Error('down'))
    await this.isStale(9)
    this.guard.noteSave('doc', 12, ['one', 'two'])
    tk.freeze(new Date(Date.now() + 5000))
    this.getDoc.resolves({ version: 12, lines: { content: 'one\ntwo' } })
    expect(await this.isStale(12)).to.equal(false)
  })

  it('accepts a doc that is not stored', async function () {
    this.getDoc.rejects(new Errors.NotFoundError())
    expect(await this.isStale(9)).to.equal(false)
    expect(await this.isStale(9)).to.equal(false)
    sinon.assert.calledOnce(this.getDoc)
  })
})
