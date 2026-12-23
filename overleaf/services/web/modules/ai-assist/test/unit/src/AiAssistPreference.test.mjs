import { describe, it, beforeEach, afterEach } from 'vitest'
import { expect } from 'chai'
import sinon from 'sinon'
import { User } from '../../../../../app/src/models/User.mjs'
import SessionManager from '../../../../../app/src/Features/Authentication/SessionManager.mjs'
import Settings from '@overleaf/settings'
import { requireAiEnabled, reviewToolsRefusal } from '../../../app/src/AiAssistPreference.mjs'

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

describe('AI review tools refusal', function () {
  const original = Settings.enableCollaboration

  beforeEach(function () {
    Settings.enableCollaboration = true
  })

  afterEach(function () {
    Settings.enableCollaboration = original
    sinon.restore()
  })

  function stubUser(user) {
    const find = sinon.stub(User, 'findById').returns({
      lean: () => ({ exec: async () => user }),
    })
    return find
  }

  it('refuses when collaboration is off on this server', async function () {
    Settings.enableCollaboration = false
    const find = stubUser({ aiFeatures: { reviewTools: true } })
    expect(await reviewToolsRefusal('user-id')).to.equal(
      'Comments and tracked changes are not enabled on this server.'
    )
    expect(find.called).to.equal(false)
  })

  it('refuses without a user id', async function () {
    expect(await reviewToolsRefusal(undefined)).to.equal(
      'A signed-in user is required.'
    )
  })

  it('refuses when an administrator switched AI off for the account', async function () {
    stubUser({
      aiFeatures: { reviewTools: true },
      featuresOverrides: [{ note: 'admin-panel', features: { ai: false } }],
    })
    expect(await reviewToolsRefusal('user-id')).to.equal(
      'An administrator turned AI features off for this account.'
    )
  })

  it('refuses when the user has no review tools setting', async function () {
    stubUser({ aiFeatures: { enabled: true } })
    expect(await reviewToolsRefusal('user-id')).to.equal(
      'AI comments and suggestions are off. The user can turn them on in Account settings, under AI features.'
    )
  })

  it('refuses when the review tools setting is false', async function () {
    stubUser({ aiFeatures: { enabled: true, reviewTools: false } })
    expect(await reviewToolsRefusal('user-id')).to.equal(
      'AI comments and suggestions are off. The user can turn them on in Account settings, under AI features.'
    )
  })

  it('allows the account when the setting is on', async function () {
    stubUser({ aiFeatures: { enabled: true, reviewTools: true } })
    expect(await reviewToolsRefusal('user-id')).to.equal(null)
  })
})
