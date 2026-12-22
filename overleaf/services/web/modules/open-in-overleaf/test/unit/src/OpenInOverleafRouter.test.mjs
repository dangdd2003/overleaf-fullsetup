import { describe, it, expect, vi, beforeEach } from 'vitest'

const MODULE_PATH = '../../../../../app/src'

describe('OpenInOverleafRouter', function () {
  let routes, whitelist, csrfExempt, noAutostart, controller

  beforeEach(async function () {
    vi.resetModules()
    whitelist = []
    csrfExempt = []
    noAutostart = []
    const requireLogin = () => 'requireLogin'
    vi.doMock(
      `${MODULE_PATH}/Features/Authentication/AuthenticationController.mjs`,
      () => ({
        default: {
          requireLogin,
          addEndpointToLoginWhitelist: entry => whitelist.push(entry),
        },
        __esModule: true,
      })
    )
    vi.doMock(
      `${MODULE_PATH}/Features/Security/RateLimiterMiddleware.mjs`,
      () => ({
        default: {
          rateLimit: (_, opts) => (opts?.ipOnly ? 'ipLimit' : 'rateLimit'),
        },
        __esModule: true,
      })
    )
    vi.doMock(`${MODULE_PATH}/infrastructure/RateLimiter.mjs`, () => ({
      RateLimiter: class {},
    }))
    controller = {
      stashForLogin: 'stashForLogin',
      openProject: 'openProject',
      confirmProject: 'confirmProject',
      devsPage: 'devsPage',
    }
    vi.doMock('../../../app/src/OpenInOverleafController.mjs', () => ({
      default: controller,
      __esModule: true,
    }))
    const { default: OpenInOverleafRouter } =
      await import('../../../app/src/OpenInOverleafRouter.mjs')

    routes = {}
    const record =
      method =>
      (path, ...handlers) => {
        routes[`${method} ${path}`] = handlers
      }
    OpenInOverleafRouter.apply({
      get: record('get'),
      post: record('post'),
      csrf: {
        disableDefaultCsrfProtection: (path, method) =>
          csrfExempt.push(`${method} ${path}`),
      },
      sessionAutostartMiddleware: {
        disableSessionAutostartForRoute: (path, method) =>
          noAutostart.push(`${method} ${path}`),
      },
    })
  })

  it('registers no endpoints unless explicitly enabled', async function () {
    const { default: settings } = await import('@overleaf/settings')
    const previous = settings.enableOpenInOverleaf
    vi.stubEnv('OPEN_IN_APP_API_ENABLED', undefined)
    try {
      delete settings.enableOpenInOverleaf
      const { default: module } = await import('../../../index.mjs')
      const router = { get: vi.fn(), post: vi.fn() }
      module.router.apply(router)
      expect(router.get).not.toHaveBeenCalled()
      expect(router.post).not.toHaveBeenCalled()
      settings.enableOpenInOverleaf = true
      module.router.apply(router)
      expect(router.get).toHaveBeenCalledTimes(2)
      expect(router.post).toHaveBeenCalledTimes(2)
    } finally {
      if (previous === undefined) delete settings.enableOpenInOverleaf
      else settings.enableOpenInOverleaf = previous
      vi.unstubAllEnvs()
    }
  })

  it('registers the import and docs routes', function () {
    expect(Object.keys(routes).sort()).to.deep.equal([
      'get /devs',
      'get /docs',
      'post /docs',
      'post /docs/confirm',
    ])
  })

  it('requires login for link imports', function () {
    expect(routes['get /docs']).to.deep.equal([
      'ipLimit',
      'requireLogin',
      'rateLimit',
      'openProject',
    ])
  })

  it('rate limits and stashes form imports before login', function () {
    expect(routes['post /docs']).to.deep.equal([
      'ipLimit',
      'rateLimit',
      'stashForLogin',
      'requireLogin',
      'openProject',
    ])
  })

  it('requires authenticated, rate-limited confirmation', function () {
    expect(routes['post /docs/confirm']).to.deep.equal([
      'requireLogin',
      'ipLimit',
      'rateLimit',
      'confirmProject',
    ])
  })

  it('exempts only POST /docs from csrf and session autostart', function () {
    expect(csrfExempt).to.deep.equal(['POST /docs'])
    expect(noAutostart).to.deep.equal(['POST /docs'])
  })

  it('whitelists POST /docs and /devs for private instances', function () {
    expect(whitelist).to.have.lengthOf(2)
    expect(whitelist[1]).to.equal('/devs')
    const [entry] = whitelist
    expect(entry('/docs', { method: 'POST' })).to.equal(true)
    expect(entry('/docs', { method: 'GET' })).to.equal(false)
    expect(entry('/devs', { method: 'POST' })).to.equal(false)
  })
})
