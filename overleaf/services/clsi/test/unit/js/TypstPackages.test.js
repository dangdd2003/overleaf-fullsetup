import { vi, expect, describe, beforeEach, afterEach, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import Path from 'node:path'

const MB = 1024 * 1024
const HOUR = 60 * 60 * 1000

/** Lets everything run that does not wait for a timer. */
async function until(check) {
  for (let i = 0; i < 2000; i++) {
    if (check()) return
    await new Promise(resolve => setImmediate(resolve))
  }
  throw new Error('condition was not met')
}
const settle = async () => {
  for (let i = 0; i < 50; i++) {
    await new Promise(resolve => setImmediate(resolve))
  }
}

const notFound = () => Object.assign(new Error('gone'), { statusCode: 404 })

describe('TypstPackages', () => {
  beforeEach(async ctx => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    ctx.root = fs.mkdtempSync(Path.join(os.tmpdir(), 'typst-packages-'))
    ctx.write = (name, text) => {
      const path = Path.join(ctx.root, name)
      fs.mkdirSync(Path.dirname(path), { recursive: true })
      fs.writeFileSync(path, text)
    }
    ctx.logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn() }
    ctx.policy = null

    // docker: one volume and one container
    ctx.volumes = new Set()
    ctx.container = null
    ctx.created = []
    ctx.docker = {
      getVolume: name => ({
        inspect: async () => {
          if (!ctx.volumes.has(name)) throw notFound()
        },
      }),
      createVolume: vi.fn(async ({ Name }) => ctx.volumes.add(Name)),
      createContainer: vi.fn(async options => {
        ctx.container = options.name
        ctx.created.push(options)
      }),
      getContainer: name => ({ name, start: async () => {} }),
    }
    ctx.removeContainer = vi.fn(async () => {
      ctx.container = null
    })

    // what is in the volume: package -> { bytes, used, needs }
    ctx.stored = new Map()
    ctx.store = (spec, props) =>
      ctx.stored.set(spec, { bytes: MB, used: 0, needs: [], ...props })
    ctx.downloads = [] // { spec, finish }, in order
    ctx.holds = false // downloads until the test finishes them
    ctx.missing = new Set() // on the server
    ctx.commands = []
    ctx.runInContainer = async (container, [sh, flag, script, ...args]) => {
      ctx.commands.push([sh, flag, script, ...args])
      if (script.includes('typst compile')) {
        const spec = args.join(':')
        if (ctx.holds) {
          await new Promise(resolve =>
            ctx.downloads.push({ spec, finish: resolve })
          )
        } else ctx.downloads.push({ spec })
        if (ctx.missing.has(spec)) {
          return { exitCode: 1, stdout: '', stderr: 'package not found' }
        }
        ctx.store(spec, { used: Date.now() })
      } else if (script.includes('du -sk')) {
        const lines = []
        for (let i = 1; i < args.length; i += 2) {
          const entry = ctx.stored.get(args[i].replace('/', ':'))
          if (entry) entry.used = args[i + 1] * 1000
        }
        for (const [spec, { bytes, used, needs }] of ctx.stored) {
          const folder = spec.replace(':', '/')
          lines.push(`${folder} used ${used / 1000}`)
          lines.push(`${folder} size ${bytes / 1024}`)
          for (const needed of needs) lines.push(`${folder} needs ${needed}`)
        }
        return { exitCode: 0, stdout: lines.join('\n') + '\n', stderr: '' }
      } else {
        for (const folder of args.slice(1)) {
          ctx.stored.delete(folder.replace('/', ':'))
        }
      }
      return { exitCode: 0, stdout: '', stderr: '' }
    }

    vi.doMock('@overleaf/logger', () => ({ default: ctx.logger }))
    vi.doMock('@overleaf/settings', () => ({
      default: {
        path: { clsiCacheDir: '/cache' },
        clsi: {
          docker: {
            user: 'www-data',
            typstImage: 'typst:latest',
            typstPackagesVolume: 'my-volume',
          },
        },
      },
    }))
    vi.doMock('../../../app/js/CompilerPolicy.js', () => ({
      default: { get: async () => ctx.policy },
    }))
    vi.doMock('../../../app/js/LatexRunner.js', () => ({
      default: { TYPST_SETUP: 'start-proxy; ' },
    }))
    ctx.hostDir = '/host/one'
    vi.doMock('../../../app/js/CommandRunner.js', () => ({
      default: {
        _getDocker: () => ctx.docker,
        selectImage: image => image,
        _getContainerOptions: (Cmd, Image, volumes) => ({
          Cmd,
          Image,
          User: 'www-data',
          HostConfig: {
            NetworkMode: 'none',
            Binds: Object.entries(volumes).map(volume => volume.join(':')),
          },
        }),
        promises: { toHostDirectory: async dir => ctx.hostDir + dir },
      },
    }))
    vi.doMock('../../../app/js/TexLiveContainer.js', () => ({
      removeContainer: ctx.removeContainer,
      runInContainer: (...args) => ctx.runInContainer(...args),
      withDeadline: (ms, message, promise) => promise,
    }))
    ctx.load = async () => {
      vi.resetModules()
      ctx.Volume = (await import('../../../app/js/TypstVolume.js')).default
      ctx.Packages = (await import('../../../app/js/TypstPackages.js')).default
      await ctx.Packages.start()
    }
    await ctx.load()

    /** A compile of a document that imports these. */
    ctx.compile = async (...specs) => {
      ctx.write(
        'main.typ',
        specs.map(spec => `#import "@preview/${spec}": *\n`).join('')
      )
      await ctx.Packages.add(ctx.Packages.findImports(ctx.root))
    }
    ctx.downloaded = () => ctx.downloads.map(({ spec }) => spec)
    ctx.names = (count, prefix = 'package') =>
      Array.from({ length: count }, (_, i) => `${prefix}-${i}:1.0.0`)
  })

  afterEach(async ctx => {
    for (const { finish } of ctx.downloads) finish?.()
    ctx.holds = false
    vi.useRealTimers()
    fs.rmSync(ctx.root, { recursive: true, force: true })
    for (const name of [
      'CompilerPolicy',
      'LatexRunner',
      'CommandRunner',
      'TexLiveContainer',
    ]) {
      vi.doUnmock(`../../../app/js/${name}.js`)
    }
  })

  describe('at the start of clsi', () => {
    const MOUNT = '/tmp/.local/share/typst/packages'

    it('makes the volume, and users can only read it', async ctx => {
      expect(ctx.docker.createVolume.mock.calls).toEqual([
        [{ Name: 'my-volume' }],
      ])
      expect(ctx.Volume.getVolumes()).toEqual({ 'my-volume': `${MOUNT}:ro` })
    })

    it('takes a volume that is there', async ctx => {
      ctx.docker.createVolume.mockClear()
      await ctx.load()
      expect(ctx.docker.createVolume).not.toHaveBeenCalled()
      expect(ctx.Volume.getVolumes()).toEqual({ 'my-volume': `${MOUNT}:ro` })
    })

    it('removes the container of an earlier clsi', async ctx => {
      const [[container]] = ctx.removeContainer.mock.calls
      expect(container.name).toMatch(/^typst-downloader-[0-9a-f]{32}$/)
    })

    it('does without a volume when docker refuses', async ctx => {
      ctx.volumes.clear()
      ctx.docker.createVolume.mockRejectedValue(new Error('refused'))
      await ctx.load()
      expect(ctx.logger.warn).toHaveBeenCalledOnce()
      expect(ctx.Volume.getVolumes()).toEqual({})
      await ctx.compile('cetz:0.3.4')
      await settle()
      expect(ctx.docker.createContainer).not.toHaveBeenCalled()
      expect(await ctx.Packages.getUsage()).toBe(null)
      expect(await ctx.Packages.clear()).toBe(null)
    })
  })

  describe('the downloader', () => {
    it('has the volume and the proxy, but nothing else', async ctx => {
      await ctx.compile('cetz:0.3.4')
      await until(() => ctx.downloads.length === 1)
      expect(ctx.created).toHaveLength(1)
      const [options] = ctx.created
      expect(options).toMatchObject({
        Image: 'typst:latest',
        User: 'tex', // the owner of the volume, whatever TEXLIVE_IMAGE_USER is
        HostConfig: {
          NetworkMode: 'none',
          NanoCpus: 1e9,
          Memory: 512 * MB,
          MemorySwap: 512 * MB,
        },
      })
      expect(options.HostConfig.Binds).toEqual([
        '/host/one/cache/typst-proxy:/typst-proxy:ro',
        'my-volume:/tmp/.local/share/typst/packages:rw',
      ])
    })

    it('has another name for another installation', async ctx => {
      const name = () => ctx.removeContainer.mock.lastCall[0].name
      const first = name()
      await ctx.load()
      expect(name()).toBe(first)
      ctx.hostDir = '/host/two'
      await ctx.load()
      expect(name()).not.toBe(first)
    })

    it('goes after a minute without work', async ctx => {
      await ctx.compile('cetz:0.3.4')
      await settle()
      await vi.advanceTimersByTimeAsync(50_000)
      await ctx.compile('cetz:0.3.4', 'touying:0.6.1')
      await settle()
      await vi.advanceTimersByTimeAsync(50_000)
      await settle()
      expect(ctx.container).not.toBe(null)
      expect(ctx.created).toHaveLength(1)
      await vi.advanceTimersByTimeAsync(11_000)
      await until(() => !ctx.container)
      await ctx.compile('fletcher:0.5.7')
      await until(() => ctx.downloads.length === 3)
      expect(ctx.created).toHaveLength(2)
    })

    it('does not make a compile fail when docker refuses it', async ctx => {
      ctx.docker.createContainer.mockRejectedValueOnce(new Error('refused'))
      await ctx.compile('cetz:0.3.4')
      await until(() => ctx.logger.warn.mock.calls.length === 1)
      await settle()
      // the next compile tries again
      await ctx.compile('cetz:0.3.4')
      await until(() => ctx.downloads.length === 1)
    })
  })

  describe('imports', () => {
    it('come from all .typ files, with valid names and versions only', async ctx => {
      ctx.write('a/b/chapter.TYP', '#import "@preview/tablex:0.0.8": tablex')
      ctx.write('notes.txt', '#import "@preview/in-text:1.0.0"')
      ctx.write(
        'main.typ',
        [
          '#import "@preview/cetz:0.3.4": canvas',
          '#import "@preview/cetz:0.3.4"',
          '#import "@local/mine:1.0.0"',
          ...[
            '../etc:1.0.0',
            '-rf:1.0.0',
            'a$(id):1.0.0',
            'a;id:1.0.0',
            'Upper:1.0.0',
            'cetz:1.0',
            'cetz:1.0.0.0',
            'cetz:01.0.0',
            'cetz:..',
            `${'a'.repeat(65)}:1.0.0`,
            'cetz:12345678901.0.0',
          ].map(spec => `#import "@preview/${spec}"`),
        ].join('\n')
      )
      const imports = await ctx.Packages.findImports(ctx.root)
      expect(imports.sort()).toEqual(['cetz:0.3.4', 'tablex:0.0.8'])
    })

    it('are arguments of the script, and not part of it', async ctx => {
      await ctx.compile('cetz:0.3.4')
      await until(() => ctx.downloads.length === 1)
      const command = ctx.commands.find(c => c[2].includes('typst compile'))
      expect(command.slice(3)).toEqual(['cetz', '0.3.4'])
      expect(command[2]).not.toContain('cetz')
    })

    it('of a project that has very many do not stop the others', async ctx => {
      // what a command line can have
      const { runInContainer } = ctx
      ctx.runInContainer = async (container, command) => {
        if (command.join().length > MB) throw new Error('argument list too long')
        return await runInContainer(container, command)
      }
      for (let i = 0; i < 20; i++) {
        const names = ctx.names(3000, `none-${i}-${'x'.repeat(50)}`)
        for (const name of names) ctx.missing.add(name)
        await ctx.compile(...names)
      }
      await settle()
      await ctx.compile('cetz:0.3.4')
      await until(() => ctx.stored.has('cetz:0.3.4'))
      expect(await ctx.Packages.clear()).toMatchObject({ packages: 1 })
      expect(ctx.logger.warn).not.toHaveBeenCalled()
      // the names that do not exist are not worth a place there
      const { length } = ctx.commands.findLast(c => c[2].includes('du -sk'))
      expect(length).toBeLessThan(10)
    })

    it('are empty when the project is gone', async ctx => {
      const missing = Path.join(ctx.root, 'gone')
      expect(await ctx.Packages.findImports(missing)).toEqual([])
    })
  })

  describe('the queue', () => {
    it('has 4 downloads at the same time, and takes more meanwhile', async ctx => {
      ctx.holds = true
      await ctx.compile(...ctx.names(5))
      await until(() => ctx.downloads.length === 4)
      ctx.downloads[0].finish()
      await until(() => ctx.downloads.length === 5)
      ctx.downloads[1].finish()
      await settle()
      expect(ctx.downloads).toHaveLength(5)
      await ctx.compile('late:1.0.0')
      await until(() => ctx.downloads.length === 6)
      expect(ctx.downloaded()).toEqual([...ctx.names(5), 'late:1.0.0'])
    })

    it('has each package once', async ctx => {
      ctx.holds = true
      const names = ctx.names(6)
      await ctx.compile(...names)
      await until(() => ctx.downloads.length === 4)
      await ctx.compile(...names)
      ctx.holds = false
      for (const { finish } of ctx.downloads) finish()
      await until(() => ctx.downloads.length === 6)
      await ctx.compile(...names)
      await settle()
      expect(ctx.downloaded()).toEqual(names)
    })

    it('takes 20 new packages of a compile', async ctx => {
      await ctx.compile(...ctx.names(25))
      await until(() => ctx.downloads.length === 20)
      await settle()
      expect(ctx.downloads).toHaveLength(20)
      // the others with the next compile
      await ctx.compile(...ctx.names(25))
      await until(() => ctx.downloads.length === 25)
    })

    it('has at most 100 waiting', async ctx => {
      ctx.holds = true
      await ctx.compile('first:1.0.0')
      await until(() => ctx.downloads.length === 1)
      for (let i = 0; i < 7; i++) {
        await ctx.compile(...ctx.names(20, `compile-${i}`))
      }
      ctx.holds = false
      for (const { finish } of ctx.downloads) finish?.()
      await settle()
      await until(() => ctx.stored.size >= 100)
      await settle()
      // 3 more started before the queue was full
      expect(ctx.stored.size).toBeGreaterThanOrEqual(101)
      expect(ctx.stored.size).toBeLessThanOrEqual(104)
    })

    it('does not try a failed package again for an hour', async ctx => {
      ctx.missing.add('nothing:1.0.0')
      await ctx.compile('nothing:1.0.0', 'cetz:0.3.4')
      await until(() => ctx.downloads.length === 2)
      await settle()
      await vi.advanceTimersByTimeAsync(HOUR - 1000)
      await ctx.compile('nothing:1.0.0')
      await settle()
      expect(ctx.downloads).toHaveLength(2)
      await vi.advanceTimersByTimeAsync(2000)
      await ctx.compile('nothing:1.0.0')
      await until(() => ctx.downloads.length === 3)
    })

    it('asks what is in the volume after a restart', async ctx => {
      ctx.store('cetz:0.3.4')
      await ctx.compile('cetz:0.3.4', 'touying:0.6.1')
      await until(() => ctx.downloads.length === 1)
      await settle()
      expect(ctx.downloaded()).toEqual(['touying:0.6.1'])
      // and knows it from then on
      const commands = ctx.commands.length
      await ctx.compile('cetz:0.3.4', 'touying:0.6.1')
      await settle()
      expect(ctx.commands).toHaveLength(commands)
    })
  })

  describe('removing packages', () => {
    beforeEach(ctx => {
      ctx.old = (spec, hours, props) =>
        ctx.store(spec, { used: Date.now() - hours * HOUR, ...props })
      // this clsi has run for long enough to know what is in use
      ctx.hours = async count => {
        await vi.advanceTimersByTimeAsync(count * HOUR)
      }
    })

    it('starts with the one that is unused for longest', async ctx => {
      await ctx.hours(3)
      ctx.old('older:1.0.0', 30, { bytes: 900 * MB })
      ctx.old('oldest:1.0.0', 40, { bytes: 900 * MB })
      ctx.old('newer:1.0.0', 20, { bytes: 900 * MB })
      await ctx.compile('cetz:0.3.4')
      await until(() => ctx.stored.has('cetz:0.3.4'))
      await settle()
      expect([...ctx.stored.keys()]).toEqual([
        'older:1.0.0',
        'newer:1.0.0',
        'cetz:0.3.4',
      ])
    })

    it('keeps what a compile that started now uses, with what that imports', async ctx => {
      await ctx.hours(3)
      ctx.old('used:1.0.0', 40, { bytes: 900 * MB, needs: ['deep:1.0.0'] })
      ctx.old('deep:1.0.0', 50, { bytes: 900 * MB, needs: ['deeper:1.0.0'] })
      ctx.old('deeper:1.0.0', 60, { bytes: 900 * MB, needs: ['used:1.0.0'] })
      ctx.old('unused:1.0.0', 10, { bytes: 900 * MB })
      ctx.write('main.typ', '#import "@preview/used:1.0.0"')
      // not over yet, and nobody has waited for it
      ctx.Packages.findImports(ctx.root)
      const { packages } = await ctx.Packages.clear()
      expect(packages).toBe(3)
      expect(ctx.stored.has('unused:1.0.0')).toBe(false)
    })

    it('keeps everything for 2 hours after a use, and after a restart', async ctx => {
      ctx.old('cetz:0.3.4', 40)
      ctx.old('other:1.0.0', 40)
      await ctx.hours(1)
      expect(await ctx.Packages.clear()).toEqual({ bytes: 2 * MB, packages: 2 })
      await ctx.compile('cetz:0.3.4')
      await ctx.hours(1.1)
      expect(await ctx.Packages.clear()).toEqual({ bytes: MB, packages: 1 })
      await ctx.hours(1)
      expect(await ctx.Packages.clear()).toEqual({ bytes: 0, packages: 0 })
    })

    it('downloads nothing while packages in use fill the cache', async ctx => {
      ctx.store('huge:1.0.0', { used: Date.now(), bytes: 3000 * MB })
      await ctx.compile('cetz:0.3.4')
      await settle()
      expect(ctx.downloads).toEqual([])
      expect(ctx.stored.size).toBe(1)
    })

    it('tells the size, from memory when it is known', async ctx => {
      ctx.old('cetz:0.3.4', 1)
      ctx.old('other:1.0.0', 1)
      const usage = { bytes: 2 * MB, packages: 2 }
      expect(await ctx.Packages.getUsage()).toEqual(usage)
      const commands = ctx.commands.length
      expect(await ctx.Packages.getUsage()).toEqual(usage)
      expect(ctx.commands).toHaveLength(commands)
    })

    it('tells the admin when docker refuses', async ctx => {
      ctx.docker.createContainer.mockRejectedValueOnce(new Error('refused'))
      await expect(ctx.Packages.clear()).to.be.rejectedWith('refused')
    })
  })

  describe('the settings of the admin', () => {
    it('limit the downloads', async ctx => {
      ctx.policy = { typstPackages: { downloads: 2, cacheGB: 2 } }
      ctx.holds = true
      await ctx.compile(...ctx.names(5))
      await until(() => ctx.downloads.length === 2)
      await settle()
      expect(ctx.downloads).toHaveLength(2)
    })

    it('limit the size', async ctx => {
      ctx.policy = { typstPackages: { downloads: 4, cacheGB: 1 } }
      await vi.advanceTimersByTimeAsync(3 * HOUR)
      ctx.store('old:1.0.0', { bytes: 1500 * MB })
      await ctx.compile('cetz:0.3.4')
      await until(() => ctx.stored.has('cetz:0.3.4'))
      expect(ctx.stored.has('old:1.0.0')).toBe(false)
    })
  })
})
