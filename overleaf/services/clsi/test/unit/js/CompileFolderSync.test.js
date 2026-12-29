import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import Path from 'node:path'
import { promisify } from 'node:util'
import { vi, describe, beforeEach, afterEach, it, expect } from 'vitest'

// Both ways to write a project to its compile folder, with real files: the code
// of the last compile can have left anything in there.

const HASH = '0123456789012345678901234567890123456789'

describe('sync of a compile folder', () => {
  beforeEach(async ctx => {
    ctx.root = fs.mkdtempSync(Path.join(os.tmpdir(), 'clsi-sync-'))
    ctx.compileDir = Path.join(ctx.root, 'compiles/project-user')
    ctx.victimDir = Path.join(ctx.root, 'compiles/victim-user')
    ctx.cacheDir = Path.join(ctx.root, 'cache')
    for (const dir of [ctx.compileDir, ctx.victimDir, ctx.cacheDir]) {
      fs.mkdirSync(dir, { recursive: true })
    }
    fs.writeFileSync(Path.join(ctx.victimDir, 'main.tex'), 'of the victim')
    fs.writeFileSync(Path.join(ctx.victimDir, 'image.png'), 'of the victim')

    vi.doMock('@overleaf/metrics', () => ({
      prom: { Gauge: vi.fn(), Histogram: vi.fn(), Counter: vi.fn() },
      default: {
        inc() {},
        Timer: class {
          done() {}
        },
      },
    }))
    vi.doMock('../../../app/js/Metrics', () => ({
      default: { shouldSkipMetrics: () => true },
    }))
    vi.doMock('../../../app/js/CLSICacheHandler', () => ({ default: {} }))
    vi.doMock('../../../app/js/Png2Pdf', () => ({
      default: { isEnabled: () => false },
    }))
    vi.doMock('../../../app/js/UrlFetcher', () => ({
      default: {
        promises: {
          pipeUrlToFileWithRetry: (url, fallbackURL, path) =>
            fs.promises.writeFile(path, 'image'),
        },
      },
    }))
    vi.doMock('@overleaf/settings', () => ({
      default: {
        path: { clsiCacheDir: ctx.cacheDir },
        parallelFileDownloads: 4,
        preciousFilePattern: '',
        apis: {
          filestore: { url: 'http://filestore.test' },
          clsiPerf: { host: 'perf.test' },
        },
      },
    }))
    const { default: ResourceWriter } = await import(
      '../../../app/js/ResourceWriter.js'
    )
    const HistoryResourceWriter = await import(
      '../../../app/js/HistoryResourceWriter.js'
    )
    const files = {
      'main.tex': 'main',
      'sections/a/intro.tex': 'intro',
    }
    ctx.sync = {
      ResourceWriter: async () => {
        const sync = promisify(ResourceWriter.syncResourcesToDisk)
        await sync(
          {
            project_id: 'project',
            syncState: 'state',
            resources: [
              ...Object.entries(files).map(([path, content]) => ({
                path,
                content,
              })),
              {
                path: 'images/image.png',
                url: `http://filestore.test/${HASH}`,
                modified: new Date(0),
              },
            ],
          },
          ctx.compileDir
        )
      },
      HistoryResourceWriter: async () => {
        await HistoryResourceWriter.syncResourcesToDisk(
          'project',
          'user',
          {
            baseHistoryVersion: 0,
            rawSnapshot: {
              files: {
                ...Object.fromEntries(
                  Object.entries(files).map(([path, content]) => [
                    path,
                    { content },
                  ])
                ),
                'images/image.png': { hash: HASH, byteLength: 5 },
              },
            },
            globalBlobs: [],
            rawChangeOperations: [],
            historyId: 'history',
            rootResourcePath: 'main.tex',
          },
          ctx.compileDir,
          {},
          {}
        )
      },
    }
    ctx.path = path => Path.join(ctx.compileDir, path)
    ctx.put = (path, content) => {
      fs.mkdirSync(Path.dirname(ctx.path(path)), { recursive: true })
      fs.writeFileSync(ctx.path(path), content)
    }
    ctx.expectSynced = () => {
      for (const [path, content] of Object.entries({
        ...files,
        'images/image.png': 'image',
      })) {
        const { dir, base } = Path.parse(ctx.path(path))
        expect(fs.realpathSync(ctx.path(path))).to.equal(
          Path.join(fs.realpathSync(ctx.root), 'compiles/project-user', path)
        )
        expect(fs.readFileSync(Path.join(dir, base), 'utf8')).to.equal(content)
      }
      const listed = fs.readdirSync(ctx.victimDir, { recursive: true }).sort()
      expect(listed).to.deep.equal(['image.png', 'main.tex'])
      for (const file of listed) {
        expect(
          fs.readFileSync(Path.join(ctx.victimDir, file), 'utf8')
        ).to.equal('of the victim')
      }
    }
  })

  afterEach(ctx => {
    // a thread that still waits for a FIFO would keep the process alive
    for (const path of ctx.fifos ?? []) {
      try {
        fs.closeSync(
          fs.openSync(path, fs.constants.O_RDWR | fs.constants.O_NONBLOCK)
        )
      } catch {}
    }
    fs.rmSync(ctx.root, { recursive: true, force: true })
  })

  describe.for(['ResourceWriter', 'HistoryResourceWriter'])(
    'by %s',
    writer => {
      it('writes a new project, and again', async ctx => {
        await ctx.sync[writer]()
        ctx.expectSynced()
        await ctx.sync[writer]()
        ctx.expectSynced()
      })

      it('leaves the caches of earlier compiles', async ctx => {
        const kept = {
          'cache/chunk1.rdb': 'knitr',
          'figure/plot-1.png': 'plot',
          '_minted-main/default.pygstyle': 'minted',
          'sections/a/intro.aux': 'aux',
          'output.aux': 'aux',
        }
        for (const [path, content] of Object.entries(kept)) {
          ctx.put(path, content)
        }
        ctx.put('left.over', 'x')
        await ctx.sync[writer]()
        ctx.expectSynced()
        for (const [path, content] of Object.entries(kept)) {
          expect(fs.readFileSync(ctx.path(path), 'utf8')).to.equal(content)
        }
        expect(fs.existsSync(ctx.path('left.over'))).to.equal(false)
      })

      it('replaces a symlink to a file', async ctx => {
        fs.symlinkSync('../victim-user/main.tex', ctx.path('main.tex'))
        fs.mkdirSync(ctx.path('images'))
        fs.symlinkSync(
          '../../victim-user/image.png',
          ctx.path('images/image.png')
        )
        await ctx.sync[writer]()
        ctx.expectSynced()
      })

      it('replaces a symlink to a file that is not there', async ctx => {
        fs.symlinkSync('../victim-user/new', ctx.path('main.tex'))
        await ctx.sync[writer]()
        ctx.expectSynced()
      })

      it('replaces a symlink to a folder where a file belongs', async ctx => {
        fs.symlinkSync('../victim-user', ctx.path('main.tex'))
        await ctx.sync[writer]()
        ctx.expectSynced()
      })

      it('replaces symlinks where folders belong', async ctx => {
        fs.symlinkSync('../victim-user', ctx.path('images'))
        fs.symlinkSync('../victim-user', ctx.path('sections'))
        await ctx.sync[writer]()
        ctx.expectSynced()
      })

      it('replaces a deeper symlink where a folder belongs', async ctx => {
        fs.mkdirSync(ctx.path('sections'))
        fs.symlinkSync('../../victim-user', ctx.path('sections/a'))
        await ctx.sync[writer]()
        ctx.expectSynced()
      })

      it('does not wait for a FIFO', { timeout: 3000 }, async ctx => {
        fs.mkdirSync(ctx.path('images'))
        ctx.fifos = ['main.tex', 'images/image.png'].map(ctx.path)
        execFileSync('mkfifo', ctx.fifos)
        await ctx.sync[writer]()
        ctx.expectSynced()
      })

      it('refuses a compile folder that is a symlink', async ctx => {
        fs.rmdirSync(ctx.compileDir)
        fs.symlinkSync('victim-user', ctx.compileDir)
        await expect(ctx.sync[writer]()).to.be.rejected
        expect(
          fs.readFileSync(Path.join(ctx.victimDir, 'main.tex'), 'utf8')
        ).to.equal('of the victim')
      })

      // in place of a container that goes on after the compile
      it('writes nothing elsewhere while folders change', async ctx => {
        let ended = false
        const attack = (async () => {
          while (!ended) {
            for (const [name, target] of [
              ['main.tex', '../victim-user/main.tex'],
              ['images', '../victim-user'],
              ['sections', '../victim-user'],
            ]) {
              const link = ctx.path(`${name}.link`)
              try {
                fs.symlinkSync(target, link)
                fs.rmSync(ctx.path(name), { recursive: true, force: true })
                fs.renameSync(link, ctx.path(name))
              } catch {
                fs.rmSync(link, { force: true })
              }
              await new Promise(resolve => setImmediate(resolve))
            }
          }
        })()
        for (let i = 0; i < 100; i++) await ctx.sync[writer]().catch(() => {})
        ended = true
        await attack
        fs.rmSync(ctx.compileDir, { recursive: true })
        fs.mkdirSync(ctx.compileDir)
        fs.rmSync(ctx.cacheDir, { recursive: true })
        await ctx.sync[writer]()
        ctx.expectSynced()
      })
    }
  )

  it('changes only what an incremental compile sends', async ctx => {
    await ctx.sync.ResourceWriter()
    ctx.put('output.aux', 'aux')
    const { default: ResourceWriter } = await import(
      '../../../app/js/ResourceWriter.js'
    )
    const sync = (syncState, resources) =>
      ResourceWriter.promises.syncResourcesToDisk(
        { project_id: 'project', syncType: 'incremental', syncState, resources },
        ctx.compileDir
      )
    const paths = (await sync('state', [])).map(({ path }) => path)
    expect(paths).to.deep.equal([
      'main.tex',
      'sections/a/intro.tex',
      'images/image.png',
    ])
    ctx.expectSynced()
    await sync('state', [{ path: 'sections/a/intro.tex', content: 'new' }])
    expect(fs.readFileSync(ctx.path('sections/a/intro.tex'), 'utf8')).to.equal(
      'new'
    )
    expect(fs.readFileSync(ctx.path('main.tex'), 'utf8')).to.equal('main')
    expect(fs.readFileSync(ctx.path('output.aux'), 'utf8')).to.equal('aux')
    await expect(sync('other', [])).to.be.rejectedWith('invalid state')
    fs.rmSync(ctx.path('main.tex'))
    await expect(sync('state', [])).to.be.rejectedWith('resource files missing')
  })

  it('does not take the sync state from elsewhere', async ctx => {
    const { default: ResourceStateManager } = await import(
      '../../../app/js/ResourceStateManager.js'
    )
    const check = promisify(
      ResourceStateManager.checkProjectStateMatches.bind(ResourceStateManager)
    )
    const file = ctx.path('.project-sync-state')
    fs.writeFileSync(Path.join(ctx.victimDir, 'state'), 'main.tex\nstateHash:1')
    fs.symlinkSync('../victim-user/state', file)
    await expect(check('1', ctx.compileDir)).to.be.rejectedWith('invalid state')
    fs.rmSync(file)
    ctx.fifos = [file]
    execFileSync('mkfifo', ctx.fifos)
    await expect(check('1', ctx.compileDir)).to.be.rejectedWith('invalid state')
  })
})
