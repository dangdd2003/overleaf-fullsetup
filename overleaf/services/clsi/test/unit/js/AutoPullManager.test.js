import { vi, expect, describe, beforeEach, afterEach, it } from 'vitest'
import Path from 'node:path'

const modulePath = Path.join(
  import.meta.dirname,
  '../../../app/js/AutoPullManager'
)

describe('AutoPullManager', () => {
  beforeEach(ctx => {
    ctx.Settings = { clsi: { docker: {} } }
    vi.doMock('@overleaf/settings', () => ({ default: ctx.Settings }))
    vi.doMock('dockerode', () => ({
      default: class Docker {
        constructor(opts) {
          ctx.dockerOpts = opts
        }

        getImage() {
          return { inspect: async () => ({}) }
        }
      },
    }))
  })

  describe('resolveImageName', () => {
    it('should keep the name without an override', async ctx => {
      const { resolveImageName } = await import(modulePath)
      expect(resolveImageName('quay.io/sharelatex/texlive-full:2026')).to.equal(
        'quay.io/sharelatex/texlive-full:2026'
      )
    })

    it('should apply the registry override and keep the tag', async ctx => {
      ctx.Settings.texliveImageNameOveride = 'mirror.example.com/ol'
      const { resolveImageName } = await import(modulePath)
      expect(resolveImageName('quay.io/sharelatex/texlive-full:2026')).to.equal(
        'mirror.example.com/ol/texlive-full:2026'
      )
    })
  })

  it('should use clsi.docker.clientConfig for the docker client', async ctx => {
    ctx.Settings.clsi.docker.clientConfig = { host: '10.0.0.5', port: 2375 }
    const { imageExists } = await import(modulePath)
    expect(await imageExists('x:1')).to.equal(true)
    expect(ctx.dockerOpts).to.deep.equal({ host: '10.0.0.5', port: 2375 })
  })

  it('should pull clsi.docker.image and allowedImages in checkAndPullImages', async ctx => {
    const pulled = []
    vi.doMock('dockerode', () => ({
      default: class Docker {
        constructor() {
          this.modem = {
            followProgress: (_stream, onFinished) => onFinished(null, []),
          }
        }
        pull(name, cb) {
          pulled.push(name)
          cb(null, {})
        }
        async listImages() {
          return []
        }
        getImage() {
          return { inspect: async () => ({}) }
        }
      },
    }))

    ctx.Settings.clsi.docker.image = 'repo/texlive-slim:1'
    ctx.Settings.clsi.docker.allowedImages = [
      'repo/texlive-slim:1',
      'repo/texlive-full:2',
    ]
    ctx.Settings.clsi.docker.autoPullImages = true

    const { checkAndPullImages } = await import(modulePath)
    await checkAndPullImages()
    expect(pulled).to.deep.equal(['repo/texlive-slim:1', 'repo/texlive-full:2'])
  })

  it('should only warn about missing images when auto-pull is off', async ctx => {
    const pulled = []
    const warn = vi.fn()
    vi.doMock('@overleaf/logger', () => ({
      default: { info() {}, warn, error() {} },
    }))
    vi.doMock('dockerode', () => ({
      default: class Docker {
        pull(name, cb) {
          pulled.push(name)
          cb(null, {})
        }
        getImage(name) {
          return {
            inspect: async () => {
              if (name === 'repo/texlive-full:2') {
                throw Object.assign(new Error('no such image'), {
                  statusCode: 404,
                })
              }
            },
          }
        }
      },
    }))

    ctx.Settings.clsi.docker.image = 'repo/texlive-slim:1'
    ctx.Settings.clsi.docker.allowedImages = [
      'repo/texlive-slim:1',
      'repo/texlive-full:2',
    ]
    ctx.Settings.clsi.docker.autoPullImages = false

    const { checkAndPullImages } = await import(modulePath)
    await checkAndPullImages()
    expect(pulled).to.deep.equal([])
    expect(warn).toHaveBeenCalledOnce()
    expect(warn.mock.calls[0][1]).to.contain('not on the Docker host')
    expect(warn.mock.calls[0][0]).to.deep.include({
      imageName: 'repo/texlive-full:2',
    })
  })

  describe('with auto-pull on', () => {
    beforeEach(ctx => {
      vi.useFakeTimers()
      ctx.ids = { 'repo/texlive-full:1': 'old' }
      ctx.registry = { 'repo/texlive-full:1': 'old' }
      ctx.untagged = []
      ctx.removed = []
      ctx.pulls = 0
      vi.doMock('dockerode', () => ({
        default: class Docker {
          modem = { followProgress: (_stream, done) => done(null, []) }

          pull(name, cb) {
            ctx.pulls++
            ctx.ids[name] = ctx.registry[name]
            cb(null, {})
          }

          async listImages(options) {
            expect(options).to.deep.equal({ filters: { dangling: ['true'] } })
            return ctx.untagged
          }

          getImage(name) {
            return {
              inspect: async () => ({ Id: ctx.ids[name] }),
              remove: async options => {
                expect(options).to.equal(undefined)
                if (name === ctx.inUse) {
                  throw Object.assign(new Error('in use'), { statusCode: 409 })
                }
                ctx.removed.push(name)
              },
            }
          }
        },
      }))
      ctx.Settings.clsi.docker.image = 'repo/texlive-full:1'
      ctx.Settings.clsi.docker.autoPullImages = true
    })

    afterEach(() => {
      vi.useRealTimers()
    })

    it('should check at the start and every hour, and see a new build', async ctx => {
      const { startAutoPull, getImageId } = await import(modulePath)
      startAutoPull()
      await vi.advanceTimersByTimeAsync(0)
      expect(ctx.pulls).to.equal(1)
      expect(getImageId('repo/texlive-full:1')).to.equal('old')

      ctx.registry['repo/texlive-full:1'] = 'new'
      await vi.advanceTimersByTimeAsync(60 * 60 * 1000)
      expect(ctx.pulls).to.equal(2)
      expect(getImageId('repo/texlive-full:1')).to.equal('new')
    })

    it('should not start when auto-pull is off', async ctx => {
      ctx.Settings.clsi.docker.autoPullImages = false
      const { startAutoPull } = await import(modulePath)
      startAutoPull()
      await vi.advanceTimersByTimeAsync(2 * 60 * 60 * 1000)
      expect(ctx.pulls).to.equal(0)
    })

    it('should remove only replaced builds of its own images', async ctx => {
      ctx.untagged = [
        { Id: 'replaced', RepoDigests: ['repo/texlive-full@sha256:1'] },
        { Id: 'in-use', RepoDigests: ['repo/texlive-full@sha256:2'] },
        { Id: 'other', RepoDigests: ['repo/something@sha256:3'] },
        { Id: 'local-build', RepoDigests: [] },
        { Id: 'local-build-2', RepoDigests: null },
      ]
      ctx.inUse = 'in-use'
      const { checkAndPullImages } = await import(modulePath)
      await checkAndPullImages()
      expect(ctx.removed).to.deep.equal(['replaced'])

      ctx.inUse = null
      ctx.untagged = [ctx.untagged[1]]
      await checkAndPullImages()
      expect(ctx.removed).to.deep.equal(['replaced', 'in-use'])
    })
  })
})
