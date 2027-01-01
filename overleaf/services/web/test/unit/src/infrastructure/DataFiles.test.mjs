import { Readable } from 'node:stream'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const MODULE_PATH = '../../../../app/src/infrastructure/DataFiles.mjs'

class NotFoundError extends Error {}

describe('DataFiles', function () {
  const store = { bucket: 'data', s3: { key: 'k' } }
  let persistor, openDataFiles, files

  beforeEach(async function () {
    vi.resetModules()
    persistor = {
      getObjectStream: vi.fn(),
      getObjectSize: vi.fn(),
      sendStream: vi.fn(),
      listDirectoryStats: vi.fn(),
      deleteDirectory: vi.fn(),
    }
    const ObjectPersistor = vi.fn(() => persistor)
    ObjectPersistor.Errors = { NotFoundError }
    vi.doMock('@overleaf/object-persistor', () => ({
      default: ObjectPersistor,
    }))
    openDataFiles = (await import(MODULE_PATH)).openDataFiles
    files = openDataFiles(store)
  })

  it('is off without a bucket', function () {
    expect(openDataFiles(undefined)).to.equal(null)
  })

  it('uses one client for a bucket', function () {
    expect(openDataFiles(store)).to.equal(files)
  })

  it('reads a file', async function () {
    persistor.getObjectStream.mockResolvedValue(
      Readable.from([Buffer.from('x')])
    )
    expect((await files.read('a/b.json')).toString()).to.equal('x')
    expect(persistor.getObjectStream.mock.calls[0].slice(0, 2)).to.deep.equal([
      'data',
      'a/b.json',
    ])
  })

  it('returns null for a missing file', async function () {
    persistor.getObjectStream.mockRejectedValue(new NotFoundError())
    persistor.getObjectSize.mockRejectedValue(new NotFoundError())
    expect(await files.read('a')).to.equal(null)
    expect(await files.size('a')).to.equal(null)
  })

  it('does not hide other errors as a missing file', async function () {
    persistor.getObjectStream.mockRejectedValue(new Error('s3 is down'))
    await expect(files.read('a')).to.be.rejectedWith('s3 is down')
  })

  it('writes the length in bytes', async function () {
    await files.write('a', 'é')
    expect(persistor.sendStream.mock.calls[0][3]).to.deep.equal({
      contentLength: 2,
    })
  })

  it('lists names, sizes and ages', async function () {
    persistor.listDirectoryStats.mockResolvedValue([
      { key: 'p/1.json', size: 3, lastModified: new Date(5) },
    ])
    expect(await files.list('p/')).to.deep.equal([
      { name: 'p/1.json', size: 3, mtimeMs: 5 },
    ])
  })

  it('does not remove a whole bucket', async function () {
    await expect(files.removeAll('')).to.be.rejectedWith('refusing')
    expect(persistor.deleteDirectory).not.toHaveBeenCalled()
  })
})
