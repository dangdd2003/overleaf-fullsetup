import { beforeEach, describe, expect, it, vi } from 'vitest'
import sinon from 'sinon'

const MODULE_PATH =
  '../../../../app/src/Features/Compile/CurrentPageCompileAccess.mjs'

describe('CurrentPageCompileAccess', function () {
  beforeEach(async function (ctx) {
    vi.resetModules()
    ctx.settings = { enableCurrentPageCompile: true }
    ctx.override = sinon.stub().resolves(undefined)
    vi.doMock('@overleaf/settings', () => ({ default: ctx.settings }))
    vi.doMock(
      '../../../../app/src/Features/Subscription/AdminFeatureOverride.mjs',
      () => ({ getAdminFeatureOverride: ctx.override })
    )
    ctx.hasAccess = (await import(MODULE_PATH)).hasCurrentPageCompileAccess
  })

  for (const [override, expected] of [
    [undefined, true],
    [true, true],
    [false, false],
  ]) {
    it(`is ${expected} for admin switch ${override}`, async function (ctx) {
      ctx.override.resolves(override)
      expect(await ctx.hasAccess('user-id')).to.equal(expected)
      sinon.assert.calledWith(ctx.override, 'user-id', 'currentPageCompile')
    })
  }

  it('does no lookup when the site switch is off', async function (ctx) {
    ctx.settings.enableCurrentPageCompile = false
    expect(await ctx.hasAccess('user-id')).to.equal(false)
    sinon.assert.notCalled(ctx.override)
  })

  it('gives anonymous users nothing', async function (ctx) {
    expect(await ctx.hasAccess(undefined)).to.equal(false)
    sinon.assert.notCalled(ctx.override)
  })

  it('is off when the check fails', async function (ctx) {
    ctx.override.rejects(new Error('database down'))
    expect(await ctx.hasAccess('user-id')).to.equal(false)
  })
})
