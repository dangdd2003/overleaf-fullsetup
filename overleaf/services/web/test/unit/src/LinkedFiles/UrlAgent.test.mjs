import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import LinkedFilesErrors from '../../../../app/src/Features/LinkedFiles/LinkedFilesErrors.mjs'
import { FileTooLargeError } from '../../../../app/src/Features/Errors/Errors.js'

const modulePath = '../../../../app/src/Features/LinkedFiles/UrlAgent.mjs'

describe('UrlAgent without a linkedUrlProxy', function () {
  beforeEach(async function (ctx) {
    ctx.dumpFolder = fs.mkdtempSync(path.join(os.tmpdir(), 'url-agent-'))
    ctx.fetchToFile = vi.fn(async (url, fsPath) =>
      fs.writeFileSync(fsPath, 'content')
    )
    ctx.importFromStream = vi.fn(async (projectId, stream) => {
      ctx.imported = Buffer.concat(await stream.toArray()).toString()
      return { _id: 'file-id' }
    })

    vi.doMock('@overleaf/settings', () => ({
      default: {
        siteUrl: 'http://localhost',
        apis: {},
        maxUploadSize: 1000,
        path: { dumpFolder: ctx.dumpFolder },
      },
    }))
    vi.doMock(
      '../../../../app/src/Features/LinkedFiles/LinkedFilesHandler',
      () => ({
        default: { promises: { importFromStream: ctx.importFromStream } },
      })
    )
    vi.doMock(
      '../../../../app/src/infrastructure/RemoteFileFetcher.mjs',
      () => ({ default: { fetchToFile: ctx.fetchToFile } })
    )

    const UrlAgent = (await import(modulePath)).default
    ctx.create = url =>
      UrlAgent.promises.createLinkedFile(
        'project-id',
        { provider: 'url', url, importedAt: 'now' },
        'a.png',
        'folder-id',
        'user-id'
      )
  })

  afterEach(function (ctx) {
    expect(fs.readdirSync(ctx.dumpFolder)).to.deep.equal([])
    fs.rmSync(ctx.dumpFolder, { recursive: true })
  })

  it('imports the downloaded file', async function (ctx) {
    expect(await ctx.create('example.com/a.png')).to.equal('file-id')
    expect(ctx.fetchToFile.mock.calls[0][0]).to.equal(
      'http://example.com/a.png'
    )
    expect(ctx.fetchToFile.mock.calls[0][2]).to.deep.equal({ remaining: 1000 })
    expect(ctx.imported).to.equal('content')
  })

  it('rejects anything but http(s) without fetching', async function (ctx) {
    const error = await ctx.create('file:///etc/passwd').catch(e => e)
    expect(error.name).to.equal('InvalidUrlError')
    expect(ctx.fetchToFile).not.toHaveBeenCalled()
  })

  for (const [key, ErrorClass] of [
    ['blocked_url', LinkedFilesErrors.UrlFetchFailedError],
    ['invalid_url', LinkedFilesErrors.InvalidUrlError],
    ['too_large', FileTooLargeError],
  ]) {
    it(`maps ${key} to a linked file error`, async function (ctx) {
      ctx.fetchToFile.mockRejectedValue(Object.assign(new Error(key), { key }))
      const error = await ctx.create('http://example.com/a.png').catch(e => e)
      expect(error.name).to.equal(ErrorClass.name)
      expect(ctx.importFromStream).not.toHaveBeenCalled()
    })
  }
})
