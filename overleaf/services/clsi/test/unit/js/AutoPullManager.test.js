import { vi, expect, describe, beforeEach, it } from 'vitest'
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
})
