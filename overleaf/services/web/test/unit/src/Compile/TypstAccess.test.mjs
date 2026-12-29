import fs from 'node:fs'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import sinon from 'sinon'

const MODULE_PATH = '../../../../app/src/Features/Compile/TypstAccess.mjs'

describe('TypstAccess', function () {
  beforeEach(async function (ctx) {
    vi.resetModules()
    ctx.settings = { safeCompilers: ['pdflatex', 'typst'] }
    ctx.override = sinon.stub().resolves(undefined)
    vi.doMock('@overleaf/settings', () => ({ default: ctx.settings }))
    vi.doMock(
      '../../../../app/src/Features/Subscription/AdminFeatureOverride.mjs',
      () => ({ getAdminFeatureOverride: ctx.override })
    )
    ;({ canUseTypst: ctx.canUseTypst, getTypstVersion: ctx.getTypstVersion } =
      await import(MODULE_PATH))
  })

  it('is on for every user when the site has it', async function (ctx) {
    expect(await ctx.canUseTypst('user-id')).to.equal(true)
    sinon.assert.calledWith(ctx.override, 'user-id', 'typst')
  })

  it('is off for a user the admin switched off', async function (ctx) {
    ctx.override.resolves(false)
    expect(await ctx.canUseTypst('user-id')).to.equal(false)
  })

  it('does no lookup when the site switch is off', async function (ctx) {
    ctx.settings.safeCompilers.pop()
    expect(await ctx.canUseTypst('user-id')).to.equal(false)
    sinon.assert.notCalled(ctx.override)
  })

  it('is off when the lookup fails, as the admin may have switched it off', async function (ctx) {
    ctx.override.rejects(new Error('database down'))
    expect(await ctx.canUseTypst('user-id')).to.equal(false)
  })

  it('compiles with the first version when the project has none that is on', function (ctx) {
    ctx.settings.typstVersions = ['0.15.1', '0.12.0']
    expect(ctx.getTypstVersion({ typstVersion: '0.12.0' })).to.equal('0.12.0')
    expect(ctx.getTypstVersion({ typstVersion: '0.13.0' })).to.equal('0.15.1')
    expect(ctx.getTypstVersion({})).to.equal('0.15.1')
  })

  it('offers only the versions in ALL_TYPST_VERSIONS when it is set', async function () {
    vi.stubEnv('ALL_TYPST_VERSIONS', '0.14.2, 0.12.0,')
    try {
      const { default: defaults } =
        await import('../../../../config/settings.defaults.js')
      expect(defaults.typstVersions).to.deep.equal(['0.14.2', '0.12.0'])
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('offers the versions that the Typst image has', async function () {
    const { default: defaults } =
      await import('../../../../config/settings.defaults.js')
    const versions = fs
      .readFileSync(
        new URL(
          '../../../../../../server-ce/typst/versions.txt',
          import.meta.url
        ),
        'utf8'
      )
      .trim()
      .split('\n')
      .map(line => line.split(' ')[0])
    expect(defaults.typstVersions).to.deep.equal(versions.reverse())
  })
})
