import fs from 'node:fs/promises'
import http from 'node:http'
import { once } from 'node:events'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { setTimeout as delay } from 'node:timers/promises'
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import Settings from '@overleaf/settings'
import { parseParams } from '../../../app/src/ImportParams.mjs'
import Manager from '../../../app/src/OpenInOverleafManager.mjs'
import ProjectGetter from '../../../../../app/src/Features/Project/ProjectGetter.mjs'
import ProjectOptionsHandler from '../../../../../app/src/Features/Project/ProjectOptionsHandler.mjs'

const { fetch, lookup, snippet, archive } = vi.hoisted(() => ({
  fetch: vi.fn(),
  lookup: vi.fn(),
  snippet: vi.fn(),
  archive: vi.fn(),
}))
vi.mock('node-fetch', async original => ({
  ...(await original()),
  default: fetch,
}))
vi.mock('node:dns/promises', () => ({ default: { lookup } }))
vi.mock(
  '../../../../../app/src/Features/Project/ProjectCreationHandler.mjs',
  () => ({ default: { promises: { createProjectFromSnippet: snippet } } })
)
vi.mock(
  '../../../../../app/src/Features/Uploads/ProjectUploadManager.mjs',
  () => ({ default: { promises: { createProjectFromZipArchive: archive } } })
)
vi.mock('../../../../../app/src/infrastructure/RedisWrapper.mjs', () => ({
  default: {
    client: () => ({ on() {}, once() {}, defineCommand() {} }),
    cleanupTestRedis: async () => {},
  },
}))
function response(content, status = 200, headers = {}) {
  return {
    status,
    ok: status === 200,
    headers: new Headers(headers),
    body: Readable.from([Buffer.from(content)]),
  }
}
function submit(urls, signal) {
  const params = parseParams({ query: { snip_uri: urls } })
  return Manager.createProject(params, 'owner', 'Test', signal)
}
async function failure(task) {
  return task.then(
    () => {
      throw new Error('expected a rejection')
    },
    err => err
  )
}

describe('Bounded project import staging', () => {
  let dir, savedPath, savedSize
  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'import-test-'))
    savedPath = Settings.path.dumpFolder
    savedSize = Settings.maxUploadSize
    Settings.path.dumpFolder = dir
    lookup.mockResolvedValue([{ address: '93.184.216.34', family: 4 }])
    fetch.mockResolvedValue(response('test'))
    snippet.mockResolvedValue({ _id: 'project' })
    archive.mockResolvedValue({ _id: 'archive' })
  })
  afterEach(async () => {
    Settings.path.dumpFolder = savedPath
    Settings.maxUploadSize = savedSize
    vi.restoreAllMocks()
    const leftover = await fs.readdir(dir)
    await fs.rm(dir, { recursive: true, force: true })
    expect(leftover).toEqual([])
  })

  it('preserves the inferred name and uses the native document path for a single TeX file', async () => {
    const result = await submit('https://example.com/paper.tex?key=ignored')
    expect(result.bytes).toBe(4)
    expect(snippet.mock.calls[0][3]).toBe('paper.tex')
    expect(snippet.mock.calls[0][2]).toContain('test')
    expect(archive).not.toHaveBeenCalled()
  })

  it('leaves Typst on for a .typ main document, whatever engine is asked for', async () => {
    const getProject = vi.spyOn(ProjectGetter.promises, 'getProject')
    const setCompiler = vi
      .spyOn(ProjectOptionsHandler.promises, 'setCompiler')
      .mockResolvedValue()
    const open = async compiler => {
      getProject.mockResolvedValue({ compiler })
      const params = parseParams({ query: { snip: 'x', engine: 'xelatex' } })
      return (await Manager.createProject(params, 'owner', 'Test')).project
    }
    expect((await open('typst')).compiler).toBe('typst')
    expect(setCompiler).not.toHaveBeenCalled()
    expect((await open('pdflatex')).compiler).toBe('xelatex')
    expect(setCompiler).toHaveBeenCalledWith('project', 'xelatex')
  })

  it('streams a bounded batch through a local HTTP fixture with the actual fetch client', async () => {
    const { default: realFetch } = await vi.importActual('node-fetch')
    const chunk = Buffer.alloc(16 * 1024, 'a')
    let active = 0,
      peak = 0,
      served = 0
    const server = http.createServer(async (req, res) => {
      active++
      peak = Math.max(peak, active)
      served++
      res.on('close', () => active--)
      for (let i = 0; i < 8; i++) {
        res.write(chunk)
        await delay(2)
      }
      res.end()
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    // The transport substitute runs only in this test. No public network or
    // changes to the application address policy are required.
    fetch.mockImplementation((url, options) =>
      realFetch(
        `http://127.0.0.1:${server.address().port}${url.pathname}`,
        options
      )
    )
    try {
      const urls = Array.from(
        { length: 6 },
        (_, i) => `http://files.example/${i}.tex`
      )
      const result = await submit(urls)
      expect(result.bytes).toBe(6 * 8 * chunk.length)
      expect(peak).toBe(2)
      expect(served).toBe(6)
    } finally {
      server.closeAllConnections()
      server.close()
    }
  })

  it('streams an existing ZIP without re-packing it', async () => {
    const zip = Buffer.from('PK\x03\x04bytes')
    archive.mockImplementationOnce(async (_, name, target) => {
      expect(await fs.readFile(target)).toEqual(zip)
      return { _id: 'project' }
    })
    await submit(`data:application/zip;base64,${zip.toString('base64')}`)
    expect(archive).toHaveBeenCalledTimes(1)
    expect(lookup).not.toHaveBeenCalled()
  })

  it('bounds in-flight downloads at three per import and two per hostname', async () => {
    const active = new Map()
    let peak = 0,
      perHost = 0
    fetch.mockImplementation(async url => {
      const h = url.hostname
      active.set(h, (active.get(h) || 0) + 1)
      perHost = Math.max(perHost, active.get(h))
      peak = Math.max(
        peak,
        [...active.values()].reduce((a, b) => a + b)
      )
      await delay(12)
      active.set(h, active.get(h) - 1)
      return response('abc')
    })
    const files = ['a', 'a', 'b', 'a', 'c', 'c', 'c'].map(
      (h, i) => `https://${h}.example/${i}.tex`
    )
    expect((await submit(files)).bytes).toBe(21)
    expect(peak).toBe(3)
    expect(perHost).toBe(2)
  })

  it('applies a single byte budget to concurrent chunked downloads', async () => {
    Settings.maxUploadSize = 5
    fetch.mockImplementation(async () => response('abc'))
    expect(
      await failure(
        submit(['https://example.com/a.tex', 'https://example.com/b.tex'])
      )
    ).toMatchObject({ key: 'too_large' })
    expect(archive).not.toHaveBeenCalled()
  })

  it('discards redirect and error bodies without reading them or exposing query strings', async () => {
    const first = response('ignore', 302, { location: '/two.tex?private=yes' })
    const last = response('ignore', 404)
    fetch.mockResolvedValueOnce(first).mockResolvedValueOnce(last)
    const error = await failure(
      submit('https://example.com/one.tex?private=yes')
    )
    expect(error).toMatchObject({
      key: 'download_failed',
      vars: { url: 'example.com' },
    })
    expect(lookup).toHaveBeenCalledTimes(2)
    for (const res of [first, last]) {
      expect(res.body.destroyed).toBe(true)
      expect(res.body.readableDidRead).toBe(false)
    }
  })

  it('checks each destination again and enforces the five-redirect cap', async () => {
    fetch.mockImplementation(async () =>
      response('ignore', 302, { location: '/another.tex' })
    )
    expect(
      await failure(submit('https://example.com/input.tex'))
    ).toMatchObject({ key: 'download_failed' })
    expect(fetch).toHaveBeenCalledTimes(6)
    expect(lookup).toHaveBeenCalledTimes(6)
  })

  it('cancels a running sibling when another file fails and drains both writers', async () => {
    let aborted = false
    fetch.mockImplementation(async (url, { signal }) => {
      if (url.pathname === '/first.tex') {
        await delay(20)
        return response('error', 404)
      }
      return new Promise((resolve, reject) => {
        signal.addEventListener(
          'abort',
          () => {
            aborted = true
            reject(signal.reason)
          },
          { once: true }
        )
      })
    })
    const error = await failure(
      submit(['https://example.com/first.tex', 'https://example.com/next.tex'])
    )
    expect(error.key).toBe('download_failed')
    expect(aborted).toBe(true)
    expect(archive).not.toHaveBeenCalled()
  })

  it('times out while waiting for DNS without starting a request', async () => {
    const timeout = AbortSignal.timeout.bind(AbortSignal)
    vi.spyOn(AbortSignal, 'timeout').mockImplementation(ms =>
      timeout(ms === 30000 ? 20 : ms)
    )
    lookup.mockImplementationOnce(() => new Promise(() => {}))
    expect(await failure(submit('https://example.com/x.tex'))).toMatchObject({
      key: 'timeout',
    })
    expect(fetch).not.toHaveBeenCalled()
  })

  it('enforces the whole staging deadline and cleans up cancelled downloads', async () => {
    const timeout = AbortSignal.timeout.bind(AbortSignal)
    vi.spyOn(AbortSignal, 'timeout').mockImplementation(ms =>
      timeout(ms === 120000 ? 25 : ms)
    )
    lookup.mockImplementation(() => new Promise(() => {}))
    expect(await failure(submit('https://example.com/a.tex'))).toMatchObject({
      key: 'deadline',
    })
    const client = new AbortController()
    const pending = failure(submit('https://example.com/b.tex', client.signal))
    client.abort()
    expect((await pending).name).toBe('AbortError')
    expect(fetch).not.toHaveBeenCalled()
  })

  it('refuses an extra active import and releases capacity after cancellation', async () => {
    const controller = new AbortController()
    const tasks = Array.from({ length: 4 }, (_, i) =>
      failure(submit(`data:,${i}`, controller.signal))
    )
    const extra = await failure(submit('data:,overflow'))
    controller.abort()
    await Promise.all(tasks)
    expect(extra).toMatchObject({ key: 'busy' })
    expect((await submit('data:,next')).bytes).toBe(4)
  })
})
