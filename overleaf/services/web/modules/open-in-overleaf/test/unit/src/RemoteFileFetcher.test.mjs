import { describe, it, expect, vi, beforeEach } from 'vitest'

const corePath = '../../../../../app/src/infrastructure/RemoteFileFetcher.mjs'

describe('RemoteFileFetcher (Open in Overleaf)', function () {
  let RemoteFileFetcher, OpenInOverleafError, RemoteFetchError, fetchToFile

  beforeEach(async function () {
    vi.resetModules()
    fetchToFile = vi.fn()
    RemoteFetchError = class extends Error {
      constructor(key, vars = {}) {
        super(key)
        this.key = key
        this.vars = vars
      }
    }
    vi.doMock(corePath, () => ({
      RemoteFetchError,
      default: {
        fetchToFile,
        isBlockedAddress: () => true,
        tooLarge: () => new RemoteFetchError('too_large', { size: 1 }),
      },
    }))
    ;({ default: RemoteFileFetcher } =
      await import('../../../app/src/RemoteFileFetcher.mjs'))
    ;({ default: OpenInOverleafError } =
      await import('../../../app/src/OpenInOverleafError.mjs'))
  })

  it('turns core fetch failures into import errors', async function () {
    fetchToFile.mockRejectedValue(
      new RemoteFetchError('blocked_url', { url: 'example.com' })
    )
    const err = await RemoteFileFetcher.fetchToFile(
      'https://example.com',
      '/tmp/x',
      { remaining: 1 },
      new AbortController().signal
    ).catch(err => err)
    expect(err).to.be.instanceOf(OpenInOverleafError)
    expect(err.key).to.equal('blocked_url')
    expect(err.vars).to.deep.equal({ url: 'example.com' })
  })

  it('passes other errors through', async function () {
    const abort = new Error('aborted')
    fetchToFile.mockRejectedValue(abort)
    const err = await RemoteFileFetcher.fetchToFile(
      'https://example.com',
      '/tmp/x',
      { remaining: 1 },
      new AbortController().signal
    ).catch(err => err)
    expect(err).to.equal(abort)
  })

  it('returns tooLarge as an import error', function () {
    const err = RemoteFileFetcher.tooLarge()
    expect(err).to.be.instanceOf(OpenInOverleafError)
    expect(err.key).to.equal('too_large')
  })
})
