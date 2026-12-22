import { describe, it, afterEach } from 'vitest'
import { expect } from 'chai'
import sinon from 'sinon'
import { User } from '../../../../../app/src/models/User.mjs'
import SessionManager from '../../../../../app/src/Features/Authentication/SessionManager.mjs'
import { requireAiEnabled } from '../../../app/src/AiAssistPreference.mjs'

describe('AI account preference middleware', function () {
  afterEach(() => sinon.restore())

  async function check(user) {
    sinon.stub(SessionManager, 'getLoggedInUserId').returns('user-id')
    const find = sinon.stub(User, 'findById').returns({
      lean: () => ({ exec: async () => user }),
    })
    const res = { status: sinon.stub().returnsThis(), json: sinon.stub() }
    const next = sinon.spy()
    await requireAiEnabled({ session: {} }, res, next)
    expect(
      find.calledOnceWith('user-id', { aiFeatures: 1, featuresOverrides: 1 })
    ).to.equal(true)
    return { res, next }
  }

  it('allows enabled accounts', async function () {
    const { next } = await check({ aiFeatures: { enabled: true } })
    expect(next.calledOnceWith()).to.equal(true)
  })

  it('denies accounts without an explicit preference', async function () {
    const { res, next } = await check({})
    expect(res.status.calledOnceWith(403)).to.equal(true)
    expect(next.called).to.equal(false)
  })

  it('denies disabled accounts', async function () {
    const { res, next } = await check({ aiFeatures: { enabled: false } })
    expect(res.status.calledOnceWith(403)).to.equal(true)
    expect(res.json.calledOnceWith({ code: 'aiFeaturesDisabled' })).to.equal(
      true
    )
    expect(next.called).to.equal(false)
  })

  it('denies accounts an administrator switched AI off for', async function () {
    const { res, next } = await check({
      aiFeatures: { enabled: true },
      featuresOverrides: [
        { note: 'admin-panel', features: { ai: false } },
      ],
    })
    expect(res.status.calledOnceWith(403)).to.equal(true)
    expect(next.called).to.equal(false)
  })

  it('allows accounts whose admin override does not turn AI off', async function () {
    const { next } = await check({
      aiFeatures: { enabled: true },
      featuresOverrides: [
        { note: 'admin-panel', features: { ai: true, googleDrive: false } },
      ],
    })
    expect(next.calledOnceWith()).to.equal(true)
  })

  it('denies deleted accounts', async function () {
    const { res, next } = await check(null)
    expect(res.status.calledOnceWith(403)).to.equal(true)
    expect(next.called).to.equal(false)
  })
})
