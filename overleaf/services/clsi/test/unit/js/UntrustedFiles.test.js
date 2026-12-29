import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import Path from 'node:path'
import { promisify } from 'node:util'
import { vi, describe, beforeEach, afterEach, it, expect } from 'vitest'
import OutputFileFinder from '../../../app/js/OutputFileFinder.js'
import SafeReader from '../../../app/js/SafeReader.js'
import { makeWritable, readUntrusted } from '../../../app/js/UntrustedFiles.js'

const modeOf = path => fs.statSync(path).mode & 0o777

// see CompileFolderSync.test.js for what is written to a compile folder
describe('what a compile left in its folder', () => {
  beforeEach(ctx => {
    ctx.root = fs.mkdtempSync(Path.join(os.tmpdir(), 'clsi-files-'))
    ctx.compileDir = Path.join(ctx.root, 'project')
    ctx.victimDir = Path.join(ctx.root, 'victim')
    ctx.path = name => Path.join(ctx.compileDir, name)
    fs.mkdirSync(ctx.path('sub'), { recursive: true })
    fs.mkdirSync(ctx.victimDir)
    ctx.victimFile = Path.join(ctx.victimDir, 'output.txt')
    fs.writeFileSync(ctx.victimFile, 'of the victim')
    fs.chmodSync(ctx.victimFile, 0o600)
    fs.chmodSync(ctx.victimDir, 0o700)

    fs.writeFileSync(ctx.path('output.txt'), 'mine')
    fs.writeFileSync(ctx.path('sub/output.txt'), 'mine')
    fs.symlinkSync(ctx.victimFile, ctx.path('link.txt'))
    fs.symlinkSync(ctx.victimDir, ctx.path('link'))
    ctx.fifo = ctx.path('fifo')
    execFileSync('mkfifo', [ctx.fifo])
  })

  afterEach(ctx => {
    // so that an open that waits for ever ends
    fs.closeSync(fs.openSync(ctx.fifo, fs.constants.O_RDWR))
    fs.rmSync(ctx.root, { recursive: true })
  })

  it('is read only from plain files', { timeout: 3000 }, async ctx => {
    const read = name => SafeReader.promises.readFile(ctx.path(name), 9, 'utf8')
    expect((await read('output.txt')).result).to.equal('mine')
    for (const name of ['link.txt', 'link', 'sub', 'fifo', 'missing']) {
      expect(await read(name)).to.deep.equal({ result: '', bytesRead: 0 })
      await expect(readUntrusted(ctx.path(name), 9)).to.be.rejected
    }
    await expect(readUntrusted(ctx.path('output.txt'), 3)).to.be.rejectedWith(
      'file is too large'
    )
  })

  it('is listed without following symlinks', async ctx => {
    const { outputFiles, allEntries } =
      await OutputFileFinder.promises.findOutputFiles([], ctx.compileDir)
    expect(outputFiles.map(file => file.path).sort()).to.deep.equal([
      'output.txt',
      'sub/output.txt',
    ])
    expect(allEntries.sort()).to.deep.equal([
      'fifo',
      'link',
      'link.txt',
      'output.txt',
      'sub/',
      'sub/output.txt',
    ])
  })

  it(
    'is made writable without following symlinks',
    { timeout: 3000 },
    async ctx => {
      fs.chmodSync(ctx.path('sub'), 0o755)
      fs.chmodSync(ctx.path('sub/output.txt'), 0o644)
      await makeWritable(ctx.compileDir)
      expect(modeOf(ctx.compileDir)).to.equal(0o777)
      expect(modeOf(ctx.path('sub'))).to.equal(0o777)
      expect(modeOf(ctx.path('sub/output.txt'))).to.equal(0o666)
      expect(modeOf(ctx.victimFile)).to.equal(0o600)
      expect(modeOf(ctx.victimDir)).to.equal(0o700)
    }
  )

  it('is made writable without opening all files at once', async ctx => {
    for (let i = 0; i < 300; i++) fs.writeFileSync(ctx.path(`${i}.tex`), '')
    const { open } = fs.promises
    let count = 0
    let most = 0
    vi.spyOn(fs.promises, 'open').mockImplementation(async (...args) => {
      const handle = await open(...args)
      most = Math.max(most, ++count)
      const close = handle.close.bind(handle)
      handle.close = async () => {
        count--
        await close()
      }
      return handle
    })
    try {
      await makeWritable(ctx.compileDir)
    } finally {
      vi.restoreAllMocks()
    }
    expect(modeOf(ctx.path('299.tex'))).to.equal(0o666)
    expect(count).to.equal(0)
    expect(most).to.be.below(100)
  })

  it(
    'is copied to the output folder only from plain files',
    { timeout: 3000 },
    async ctx => {
      vi.doMock('@overleaf/settings', () => ({
        default: { path: { outputDir: ctx.root } },
      }))
      const { default: OutputCacheManager } = await import(
        '../../../app/js/OutputCacheManager.js'
      )
      const copyFile = promisify(OutputCacheManager._copyFile)
      const outputDir = Path.join(ctx.root, 'output')
      const copy = path =>
        copyFile(ctx.compileDir, path, Path.join(outputDir, path), new Set())
      await copy('sub/output.txt')
      expect(
        fs.readFileSync(Path.join(outputDir, 'sub/output.txt'), 'utf8')
      ).to.equal('mine')
      for (const path of ['link.txt', 'link/output.txt', 'fifo']) {
        await copy(path).catch(() => {})
        expect(fs.existsSync(Path.join(outputDir, path))).to.equal(false)
      }
    }
  )
})
