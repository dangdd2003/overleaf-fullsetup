import { beforeEach, describe, expect, it, vi } from 'vitest'
import sinon from 'sinon'

const MODULE_PATH =
  '../../../../app/src/Features/Compile/PhitexAccess.mjs'

describe('PhitexAccess', function () {
  beforeEach(async function (ctx) {
    vi.resetModules()
    ctx.settings = { safeCompilers: ['pdflatex', 'phitex'] }
    ctx.override = sinon.stub().resolves(undefined)
    vi.doMock('@overleaf/settings', () => ({ default: ctx.settings }))
    vi.doMock(
      '../../../../app/src/Features/Subscription/AdminFeatureOverride.mjs',
      () => ({ getAdminFeatureOverride: ctx.override })
    )
    const module = await import(MODULE_PATH)
    ctx.hasAccess = module.hasPhitexAccess
    ctx.getSafeCompilers = module.getSafeCompilers
  })

  for (const [override, expected] of [
    [undefined, true],
    [true, true],
    [false, false],
  ]) {
    it(`is ${expected} for admin switch ${override}`, async function (ctx) {
      ctx.override.resolves(override)
      expect(await ctx.hasAccess('user-id')).to.equal(expected)
      sinon.assert.calledWith(ctx.override, 'user-id', 'phitex')
    })
  }

  it('does no lookup when the site switch is off', async function (ctx) {
    ctx.settings.safeCompilers.pop()
    expect(await ctx.hasAccess('user-id')).to.equal(false)
    sinon.assert.notCalled(ctx.override)
  })

  it('is off when the check fails', async function (ctx) {
    ctx.override.rejects(new Error('database down'))
    expect(await ctx.hasAccess('user-id')).to.equal(false)
  })

  it('leaves PhiTeX out of the compilers without access', async function (ctx) {
    ctx.override.resolves(false)
    expect(await ctx.getSafeCompilers('user-id')).to.deep.equal(['pdflatex'])
    ctx.override.resolves(undefined)
    expect(await ctx.getSafeCompilers('user-id')).to.deep.equal([
      'pdflatex',
      'phitex',
    ])
  })

  it('leaves Typst out of the compilers of a user switched off', async function (ctx) {
    ctx.settings.safeCompilers = ['pdflatex', 'typst']
    expect(await ctx.getSafeCompilers('user-id')).to.deep.equal([
      'pdflatex',
      'typst',
    ])
    ctx.override.withArgs('user-id', 'typst').resolves(false)
    expect(await ctx.getSafeCompilers('user-id')).to.deep.equal(['pdflatex'])
  })
})
