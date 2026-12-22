import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'

const settings = { apis: { clsi: { url: 'http://127.0.0.1:3013' } } }
vi.mock('@overleaf/settings', () => ({ default: settings }))
const { isolatedCompilerAvailable, requireIsolatedCompiler } =
  await import('../../../../app/src/infrastructure/RegistrationCompilerGate.mjs')

describe('registration compiler gate', () => {
  beforeEach(() => {
    settings.apis = { clsi: { url: 'http://127.0.0.1:3013' } }
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ dockerRunner: true }),
      }),
    )
  })
  afterEach(() => vi.unstubAllGlobals())

  it('accepts a direct local CLSI using its Docker runner', async () => {
    expect(await isolatedCompilerAvailable()).toBe(true)
    expect(fetch).toHaveBeenCalledOnce()
  })

  it('accepts a dedicated HTTPS CLSI at the configured compiler origin', async () => {
    settings.apis.clsi.url = 'https://clsi.example:3013'
    expect(await isolatedCompilerAvailable()).toBe(true)
    const [url, options] = fetch.mock.calls[0]
    expect(url.href).toBe('https://clsi.example:3013/internal/compiler-capability')
    expect(options.redirect).toBe('error')
  })

  it('fails closed when TLS verification is disabled', async () => {
    settings.apis.clsi.url = 'https://clsi.example:3013'
    vi.stubEnv('NODE_TLS_REJECT_UNAUTHORIZED', '0')
    try {
      expect(await isolatedCompilerAvailable()).toBe(false)
      expect(fetch).not.toHaveBeenCalled()
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('rejects a remote TLS or redirect failure', async () => {
    settings.apis.clsi.url = 'https://clsi.example:3013'
    fetch.mockRejectedValue(new Error('certificate or redirect error'))
    expect(await isolatedCompilerAvailable()).toBe(false)
  })

  it.each([false, 'true', undefined])(
    'rejects an unverified runner: %s',
    async (value) => {
      fetch.mockResolvedValue({
        ok: true,
        json: async () => ({ dockerRunner: value }),
      })
      expect(await isolatedCompilerAvailable()).toBe(false)
    },
  )

  it('rejects unreachable and unhealthy CLSI', async () => {
    fetch
      .mockRejectedValueOnce(new Error('unreachable'))
      .mockResolvedValueOnce({ ok: false })
    expect(await isolatedCompilerAvailable()).toBe(false)
    expect(await isolatedCompilerAvailable()).toBe(false)
  })

  it.each([
    'http://clsi:3013',
    'http://127.0.0.1:3014',
    'http://127.0.0.1:3013/proxy',
  ])('rejects unsupported endpoint %s', async (url) => {
    settings.apis.clsi.url = url
    expect(await isolatedCompilerAvailable()).toBe(false)
    expect(fetch).not.toHaveBeenCalled()
  })

  it('rejects alternate and grouped backends', async () => {
    settings.apis.clsi_new = { url: 'http://clsi:3013' }
    expect(await isolatedCompilerAvailable()).toBe(false)
    delete settings.apis.clsi_new
    settings.apis.clsi.backendGroupName = 'pool'
    expect(await isolatedCompilerAvailable()).toBe(false)
  })

  it('fails registration closed', async () => {
    fetch.mockRejectedValue(new Error('unreachable'))
    const res = { sendStatus: vi.fn() }
    const next = vi.fn()
    await requireIsolatedCompiler({}, res, next)
    expect(res.sendStatus).toHaveBeenCalledWith(503)
    expect(next).not.toHaveBeenCalled()
  })
})
