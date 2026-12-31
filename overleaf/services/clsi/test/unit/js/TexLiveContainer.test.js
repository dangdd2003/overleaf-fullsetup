import { vi, expect, describe, beforeEach, afterEach, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import Path from 'node:path'
import { PassThrough } from 'node:stream'
import { setTimeout as sleep } from 'node:timers/promises'
import { promisify } from 'node:util'
import Metrics from '../../../app/js/Metrics.js'

// Everything of clsi is real here, except for docker: "starting" a container
// starts a small server that speaks the protocol of the supervisor.

const NAME = '1'.repeat(24) + '-' + '2'.repeat(24)
const MB = 1024 * 1024

async function until(check) {
  for (let i = 0; i < 300; i++) {
    if (await check()) return
    await sleep(10)
  }
  throw new Error('condition was not met')
}

async function failure(promise) {
  try {
    await promise
  } catch (err) {
    return err
  }
  throw new Error('should have failed')
}

function setMemory(ctx, megabytes) {
  ctx.Settings.clsi.docker.compileGroupConfig = {
    priority: megabytes ? { 'HostConfig.Memory': megabytes * MB } : {},
  }
}

describe('TexLiveContainer', () => {
  beforeEach(async ctx => {
    ctx.root = await fs.promises.mkdtemp(
      Path.join(os.tmpdir(), 'compiler-init-')
    )
    const dir = name => Path.join(ctx.root, name)
    for (const name of ['compiles', 'output', 'cache']) {
      await fs.promises.mkdir(dir(name))
    }
    ctx.compileDir = Path.join(dir('compiles'), NAME)
    ctx.Settings = {
      enableCurrentPageCompile: true,
      currentPageCompileMemoryLimit: 2048 * MB,
      compileConcurrencyLimit: 64,
      preciousFilePattern: '',
      path: {
        compilesDir: dir('compiles'),
        outputDir: dir('output'),
        clsiCacheDir: dir('cache'),
        synctexBaseDir: () => '/compile',
      },
      apis: { clsiCache: { enabled: false } },
      clsi: {
        dockerRunner: true,
        docker: { image: 'texlive:2024.1', user: 'tex' },
      },
    }
    vi.doMock('@overleaf/settings', () => ({ default: ctx.Settings }))
    ctx.logger = {}
    for (const level of ['debug', 'info', 'warn', 'error', 'err']) {
      ctx.logger[level] = vi.fn()
    }
    vi.doMock('@overleaf/logger', () => ({ default: ctx.logger }))
    ctx.reasons = () =>
      ctx.logger.info.mock.calls
        .filter(call => call[1] === 'no saved pages used')
        .map(call => call[0].reason)

    vi.doMock('../../../app/js/Metrics.js', () => ({ default: Metrics }))
    ctx.policy = null
    vi.doMock('../../../app/js/CompilerPolicy.js', () => ({
      default: { get: async () => ctx.policy },
    }))

    const actual = await vi.importActual('../../../app/js/AutoPullManager.js')
    vi.doMock('../../../app/js/AutoPullManager.js', () => ({
      ...actual,
      pullImage: image => ctx.pullImage(image),
      getImageId: () => ctx.imageId,
    }))

    ctx.containers = []
    ctx.commands = []
    // what the supervisor answers, unless a test says otherwise
    ctx.answers = {
      full: ({ control, reply }) => {
        fs.writeFileSync(
          Path.join(control, 'stdout'),
          "Run number 1 of rule 'pdflatex'\n'/compiler-init/compiler-init engine pdflatex -x': time = 1.00\n"
        )
        fs.writeFileSync(Path.join(control, 'stderr'), '')
        ctx.writeOutput('full')
        reply('exit\t0')
      },
      finish: ({ reply }) => {
        ctx.writeOutput('finish')
        reply('done\t0\t5')
      },
      page: ({ control, reply, args }) => {
        fs.writeFileSync(Path.join(control, 'page.pdf'), `%PDF-page${args[0]}`)
        reply(`page\t${args[0]}\t5`)
      },
      cancel: ({ reply }) => reply('ok'),
      drop: ({ reply }) => reply('ok'),
      free: ({ reply }) => reply('ok'),
      status: ({ reply, server }) =>
        reply(`status\tpdflatex\t0,1\t${server.pss ?? 1000}\tok`),
    }
    ctx.writeOutput = text => {
      const out = name => Path.join(ctx.compileDir, name)
      fs.mkdirSync(ctx.compileDir, { recursive: true })
      fs.writeFileSync(out('output.pdf'), `%PDF-${text} /Linearized 1`)
      fs.writeFileSync(out('output.log'), `log of ${text}`)
    }
    const newContainer = options => {
      const bind = options.HostConfig.Binds.find(b =>
        b.endsWith(':/compiler-control:rw')
      )
      const control = bind.slice(0, -':/compiler-control:rw'.length)
      const server = { options, control, connections: 0, sockets: [] }
      ctx.containers.push(server)
      const listener = net.createServer(socket => {
        server.connections++
        server.sockets.push(socket)
        socket.on('error', () => {})
        const reply = line => socket.write(line + '\n')
        server.reply = reply
        reply(ctx.hello ?? 'compiler-init\t1')
        let rest = ''
        socket.on('data', data => {
          const lines = (rest + data).split('\n')
          rest = lines.pop()
          for (const line of lines) {
            const [verb, ...args] = line.split('\t')
            ctx.commands.push([verb, ...args])
            ctx.answers[verb]({ control, reply, args, server, socket })
          }
        })
      })
      const end = () => {
        server.running = false
        listener.close()
        for (const socket of server.sockets) socket.destroy()
      }
      server.container = {
        start: vi.fn(async () => {
          await ctx.onStart?.(server)
          server.running = true
          if (ctx.plantSocket) ctx.plantSocket(Path.join(control, 'sock'))
          else {
            await new Promise(resolve =>
              listener.listen(Path.join(control, 'sock'), resolve)
            )
          }
        }),
        stop: vi.fn(async () => end()),
        update: vi.fn(async change => ctx.update?.(change)),
        inspect: vi.fn(async () => {
          if (server.removed) throw notFound()
          return {
            State: { Running: server.running, OOMKilled: server.oomKilled },
          }
        }),
        remove: vi.fn(async () => {
          server.removed = true
          end()
        }),
        exec: vi.fn(async ({ Cmd }) => {
          const stream = new PassThrough()
          return {
            start: async () => {
              setImmediate(() => ctx.helper(Cmd, stream))
              return stream
            },
            inspect: async () => ({ ExitCode: ctx.helperExitCode ?? 0 }),
          }
        }),
      }
      return server.container
    }
    const notFound = () => Object.assign(new Error('gone'), { statusCode: 404 })
    ctx.helper = (command, stream) => stream.end('output of ' + command.at(-1))
    ctx.docker = {
      modem: {
        demuxStream: (stream, stdout) =>
          stream.on('data', chunk => stdout.write(chunk)),
      },
      createContainer: vi.fn(async options => newContainer(options)),
      getContainer: name => {
        const server = ctx.containers.findLast(
          c => c.options.name === name && !c.removed
        )
        if (server) return server.container
        const missing = async () => {
          throw notFound()
        }
        return { inspect: missing, remove: missing, stop: missing }
      },
    }
    ctx.verbs = () =>
      ctx.commands.map(c => c[0]).filter(v => v !== 'cancel' && v !== 'status')

    const DockerRunner = (await import('../../../app/js/DockerRunner.js'))
      .default
    DockerRunner._getDocker = () => ctx.docker
    DockerRunner.promises.toHostDirectory = async d => d
    DockerRunner.startContainerMonitor = vi.fn()
    DockerRunner.run = vi.fn()
    ctx.DockerRunner = DockerRunner
    vi.doMock('../../../app/js/CommandRunner.js', () => ({
      default: DockerRunner,
      usesDockerRunner: true,
    }))
    ctx.Manager = (await import('../../../app/js/TexLiveContainer.js')).default
    ctx.CompileManager = (
      await import('../../../app/js/CompileManager.js')
    ).default.promises
    ctx.text = '\\documentclass{article}'
    ctx.request = (extra = {}) => ({
      project_id: NAME.slice(0, 24),
      user_id: NAME.slice(25),
      compiler: 'pdflatex',
      timeout: 5000,
      imageName: 'texlive:2024.1',
      rootResourcePath: 'main.tex',
      flags: [],
      compileGroup: 'priority',
      currentPageCompile: true,
      resources: [{ path: 'main.tex', content: ctx.text }],
      syncState: 'state',
      metricsOpts: { path: 'clsi-perf' },
      ...extra,
    })
    ctx.isGone = (i = 0) => Boolean(ctx.containers[i].removed)
    // for a user without Current page mode
    ctx.plain = extra =>
      ctx.compile({ currentPageCompile: undefined, ...extra })
    ctx.runs = () => ctx.commands.filter(c => c[0] === 'full')
    ctx.compile = extra =>
      ctx.CompileManager.doCompileWithLock(ctx.request(extra), {}, {})
    ctx.pages = (from, to = from, extra) =>
      ctx.compile({ currentPages: { from, to }, ...extra })
    ctx.contentOf = (result, path) =>
      fs.readFileSync(
        Path.join(
          ctx.root,
          'output',
          NAME,
          'generated-files',
          result.buildId,
          path
        ),
        'utf8'
      )
  })

  afterEach(async ctx => {
    vi.useRealTimers()
    await ctx.Manager.promises.destroy(NAME, 'test ended')
    // Only images without compiler-init run TeX in a container of its own
    expect(ctx.DockerRunner.run).not.toHaveBeenCalled()
    for (const { container } of ctx.containers) await container.remove()
    await fs.promises.rm(ctx.root, { recursive: true, force: true })
  })

  describe('whole document', () => {
    it('runs latexmk in a new container, then finishes from saved pages', async ctx => {
      const first = await ctx.compile()
      expect(ctx.contentOf(first, 'output.pdf')).toContain('full')
      expect(ctx.contentOf(first, 'output.stdout')).not.toContain(
        '/compiler-init/'
      )
      const stats = {}
      const second = await ctx.CompileManager.doCompileWithLock(
        ctx.request(),
        stats,
        {}
      )
      expect(ctx.contentOf(second, 'output.pdf')).toContain('finish')
      expect(ctx.containers).toHaveLength(1)
      expect(ctx.verbs()).toEqual(['full', 'finish'])
      expect(stats).toMatchObject({ 'latex-runs': 1, 'latexmk-errors': 0 })
      expect(ctx.reasons()).toEqual([])
    })

    it('adds only the engine to the command, and the environment of the request', async ctx => {
      const options = {
        stopOnFirstError: true,
        flags: ['-file-line-error'],
        check: 'silent',
      }
      await ctx.compile(options)
      await ctx.plain(options)
      const [withPages, plain] = ctx.runs().map(([, ...args]) => args)
      const at = withPages.indexOf('-e')
      expect(withPages[at + 1]).toContain('/compiler-init/compiler-init engine')
      expect(withPages[at + 1]).not.toMatch(/[\t\n]/)
      withPages.splice(at, 2)
      expect(withPages).toEqual(plain)
      expect(plain.slice(0, 4)).toEqual([
        'env',
        `OVERLEAF_PROJECT_ID=${NAME.slice(0, 24)}`,
        'CHKTEX_OPTIONS=-nall -e9 -e10 -w15 -w16',
        'CHKTEX_ULIMIT_OPTIONS=-t 5 -v 64000',
      ])
      expect(plain[4]).toBe('latexmk')
      expect(plain.at(-1)).toBe('/compile/main.tex')
    })

    it('puts the engine launcher only where that is safe', async ctx => {
      await ctx.compile()
      const [, ...args] = ctx.commands.find(c => c[0] === 'full')
      const code = args[args.indexOf('-e') + 1]
      const run = (command, rc) => {
        const cwd = fs.mkdtempSync(Path.join(ctx.root, 'rc-'))
        if (rc) fs.writeFileSync(Path.join(cwd, '.latexmkrc'), rc)
        const perl =
          'our $pdflatex = shift; eval shift; die $@ if $@; print $pdflatex'
        const options = { cwd, encoding: 'utf8' }
        return execFileSync('perl', ['-e', perl, command, code], options)
      }
      expect(run('pdflatex -shell-escape %O %S')).toBe(
        '/compiler-init/compiler-init engine pdflatex -shell-escape %O %S'
      )
      expect(run('pdflatex %O %S', "add_cus_dep('a', 'b', 0, 'c');")).toBe(
        '/compiler-init/compiler-init engine pdflatex %O %S'
      )
      for (const command of [
        'pdflatex %O %S && cp %D x.pdf',
        'internal mylatex %O %S',
        'lualatex %O %S',
      ]) {
        expect(run(command)).toBe(command)
      }
      for (const rc of ["$success_cmd = 'x';", 'END { }', "do './x.pl';"]) {
        expect(run('pdflatex %O %S', rc)).toBe('pdflatex %O %S')
      }
    })

    it('cancels and waits for the answer before files change', async ctx => {
      await ctx.compile()
      ctx.text = 'edited'
      const file = Path.join(ctx.compileDir, 'main.tex')
      let atCancel
      ctx.answers.cancel = ({ reply }) =>
        setTimeout(() => {
          atCancel = fs.readFileSync(file, 'utf8')
          reply('ok')
        }, 50)
      await ctx.compile()
      expect(atCancel).toBe('\\documentclass{article}')
      expect(fs.readFileSync(file, 'utf8')).toBe('edited')
    })

    for (const answer of ['done\t1\t5', 'normal\tchanged: main.tex']) {
      it(`runs latexmk in the container after ${JSON.stringify(answer)}`, async ctx => {
        await ctx.compile()
        ctx.answers.finish = ({ reply }) => reply(answer)
        const result = await ctx.compile()
        expect(ctx.verbs()).toEqual(['full', 'finish', 'full'])
        expect(ctx.contentOf(result, 'output.pdf')).toContain('full')
        expect(ctx.containers).toHaveLength(1)
      })
    }

    it('runs latexmk when the command changes', async ctx => {
      await ctx.compile()
      await ctx.compile({ stopOnFirstError: true })
      expect(ctx.verbs()).toEqual(['full', 'full'])
      expect(ctx.containers).toHaveLength(1)
    })

    it('gives only a container of Typst the socket for packages', async ctx => {
      const hostConfig = () => ctx.containers.at(-1).options.HostConfig
      await ctx.compile()
      expect(hostConfig().Binds.join()).not.toContain('typst-proxy')
      expect(hostConfig().ExtraHosts).toBe(undefined)

      ctx.Settings.clsi.docker.typstImage = 'typst:latest'
      await ctx.compile({ compiler: 'typst', rootResourcePath: 'main.typ' })
      const { Binds, ExtraHosts, NetworkMode } = hostConfig()
      expect(NetworkMode).toBe('none')
      expect(Binds).toContain(
        `${ctx.root}/cache/typst-proxy:/typst-proxy:ro`
      )
      expect(ExtraHosts).toEqual(['packages.typst.org:127.0.0.1'])
      expect(ctx.containers.at(-1).options.name).toMatch(
        new RegExp(`^typst-compiler-${NAME}-[0-9a-f]{32}$`)
      )
    })

    it('gives only a container of Typst the shared packages, read-only', async ctx => {
      const binds = () => ctx.containers.at(-1).options.HostConfig.Binds
      ctx.Settings.clsi.docker.typstImage = 'typst:latest'
      ctx.Settings.clsi.docker.typstPackagesVolume = 'my-volume'
      const { default: TypstVolume } = await import(
        '../../../app/js/TypstVolume.js'
      )
      await TypstVolume.start({
        getVolume: () => ({ inspect: async () => {} }),
      })
      await ctx.compile()
      expect(binds().join()).not.toContain('my-volume')
      await ctx.compile({ compiler: 'typst', rootResourcePath: 'main.typ' })
      expect(binds()).toContain('my-volume:/tmp/.local/share/typst/packages:ro')
    })

    it('keeps the container for other options of a compile, but not for another image', async ctx => {
      await ctx.compile()
      await ctx.compile({ check: 'silent' })
      expect(ctx.verbs()).toEqual(['full', 'full'])
      expect(ctx.containers).toHaveLength(1)
      await ctx.compile({ check: 'silent', imageName: 'texlive:2025.1' })
      expect(ctx.containers.map(c => Boolean(c.removed))).toEqual([true, false])
    })

    it('counts errors from the log', async ctx => {
      await ctx.compile()
      ctx.answers.finish = ({ reply }) => {
        ctx.writeOutput('x\n! Undefined control sequence.\n')
        reply('done\t0\t5')
      }
      const stats = {}
      await ctx.CompileManager.doCompileWithLock(ctx.request(), stats, {})
      expect(stats).toMatchObject({
        'latexmk-errors': 1,
        'latex-runs-with-errors': 1,
      })
    })

    it('removes the syntax check results of an earlier run', async ctx => {
      await ctx.compile({ check: 'silent' })
      fs.writeFileSync(Path.join(ctx.compileDir, 'output.chktex'), 'old')
      const { outputFiles } = await ctx.compile({ check: 'silent' })
      expect(outputFiles.map(f => f.path)).not.toContain('output.chktex')
    })

    const REFUSED = {
      'the latex compiler': [{ compiler: 'latex' }, 'compiler'],
      'TeX Live 2021': [{ imageName: 'texlive:2021.1' }, 'texlive-version'],
      history: [{ isCompileFromHistory: true }],
      validation: [{ check: 'error' }],
      knitr: [{ rootResourcePath: 'main.Rtex' }],
    }
    for (const [name, [extra, code]] of Object.entries(REFUSED)) {
      it(`saves no pages for ${name}`, async ctx => {
        const refusal = ctx.Manager.getRefusal(ctx.request(extra))
        expect(refusal.reason).toBeTruthy()
        expect(refusal.code).toBe(code)
        if (!code) return
        await ctx.compile()
        const result = await ctx.compile(extra)
        expect(result.currentPageCompileReason).toBe(code)
        expect(ctx.verbs()).toEqual(['full', 'full'])
        expect(ctx.runs()[0].join(' ')).toContain('/compiler-init engine')
        expect(ctx.runs()[1].join(' ')).not.toContain('/compiler-init engine')
      })
    }

    for (const extra of [
      { rootResourcePath: 'a\tb.tex' },
      { flags: ['-x\nstop'] },
    ]) {
      it(`refuses ${JSON.stringify(extra)}`, async ctx => {
        const { message } = await failure(ctx.compile(extra))
        expect(message).toBe('characters in the command')
        expect(ctx.verbs()).toEqual([])
        expect(ctx.isGone()).toBe(false)
      })
    }

    it('refuses an image that is not allowed', async ctx => {
      ctx.Settings.clsi.docker.allowedImages = ['texlive:2024.1']
      const error = await failure(ctx.compile({ imageName: 'other:2024.1' }))
      expect(error.message).toBe('image not allowed')
      expect(ctx.containers).toEqual([])
    })

    it('finds an old TeX Live from the log when the image name has no year', async ctx => {
      const extra = { imageName: 'texlive:latest' }
      ctx.writeOutput = () => {
        const out = name => Path.join(ctx.compileDir, name)
        fs.writeFileSync(out('output.pdf'), '%PDF- /Linearized 1')
        fs.writeFileSync(
          out('output.log'),
          'This is pdfTeX, Version 3.14 (TeX Live 2021) (preloaded)'
        )
      }
      const result = await ctx.compile(extra)
      expect(result.currentPageCompileReason).toBe('texlive-version')
      await ctx.compile(extra)
      expect(ctx.verbs()).toEqual(['full', 'full'])
      expect(ctx.runs()[1]).not.toContain('-e')
      expect(ctx.containers).toHaveLength(1)
    })

    it('tries a new container when docker cannot start the old one', async ctx => {
      let failures = 1
      ctx.onStart = () => {
        if (failures-- > 0) {
          throw Object.assign(new Error('no'), { statusCode: 500 })
        }
      }
      await ctx.plain()
      expect(ctx.containers.map(c => Boolean(c.removed))).toEqual([true, false])
      expect(ctx.verbs()).toEqual(['full'])
    })

    describe('with an image that has no compiler-init', () => {
      beforeEach(ctx => {
        ctx.onStart = () => {
          throw Object.assign(
            new Error('exec: "/compiler-init/compiler-init": no such file'),
            {
              statusCode: 400,
            }
          )
        }
        ctx.plainRuns = []
        ctx.DockerRunner.run.mockImplementation((...args) => {
          const [, command, directory, image, , , group] = args
          ctx.plainRuns.push({ command, directory, image, group })
          if (group === 'priority') ctx.writeOutput('plain')
          setImmediate(args[8], null, { stdout: '', stderr: '' })
          return NAME
        })
        ctx.DockerRunner.promises.run = promisify(ctx.DockerRunner.run)
      })

      afterEach(ctx => {
        ctx.DockerRunner.run.mockReset()
      })

      it('compiles in a container of its own', async ctx => {
        const result = await ctx.compile()
        expect(ctx.contentOf(result, 'output.pdf')).toContain('plain')
        expect(ctx.isGone()).toBe(true)
        expect(ctx.plainRuns).toHaveLength(1)
        expect(ctx.plainRuns[0].image).toBe('texlive:2024.1')
        expect(ctx.plainRuns[0].command.join(' ')).not.toContain(
          '/compiler-init/'
        )
        expect(ctx.logger.warn.mock.calls.flat().join()).toContain(
          'without compiler-init'
        )
      })

      it('does not try the image again for a while', async ctx => {
        await ctx.compile()
        const { currentPageCompileReason } = await ctx.compile()
        expect(ctx.containers).toHaveLength(1)
        expect(ctx.plainRuns).toHaveLength(2)
        expect(currentPageCompileReason).toBe('texlive-version')
        expect(await ctx.pages(1)).toMatchObject({ status: 'page-unavailable' })

        ctx.onStart = null
        const now = Date.now()
        vi.spyOn(Date, 'now').mockImplementation(() => now + 11 * 60 * 1000)
        await ctx.compile()
        vi.mocked(Date.now).mockRestore()
        expect(ctx.containers).toHaveLength(2)
        expect(ctx.plainRuns).toHaveLength(2)
      })

      it('jumps from the PDF, with only the build mounted', async ctx => {
        const { buildId } = await ctx.compile()
        const dir = Path.join(
          ctx.root,
          'output',
          NAME,
          'generated-files',
          buildId
        )
        fs.writeFileSync(Path.join(dir, 'output.synctex.gz'), '')
        const jump = () =>
          ctx.CompileManager.syncFromPdf(
            NAME.slice(0, 24),
            NAME.slice(25),
            1,
            2,
            3,
            { imageName: 'texlive:2024.1', buildId }
          )
        await jump()
        expect(ctx.containers).toHaveLength(1)
        // also when the jump is what finds out
        const later = Date.now() + 11 * 60 * 1000
        vi.spyOn(Date, 'now').mockImplementation(() => later)
        await jump()
        vi.mocked(Date.now).mockRestore()
        expect(ctx.containers).toHaveLength(2)
        expect(ctx.isGone(1)).toBe(true)
        for (const run of ctx.plainRuns.slice(1)) {
          expect(run.directory).toBe(dir)
          expect(run.group).toBe('synctex-output')
          expect(run.command.at(-1)).toBe('1:2:3:$COMPILE_DIR/output.pdf')
        }
        expect(ctx.plainRuns).toHaveLength(3)
      })
    })

    describe('out of memory', () => {
      beforeEach(ctx => {
        const { full } = ctx.answers
        ctx.answers.full = args => {
          if (!ctx.failsWhen(args)) return full(args)
          fs.writeFileSync(Path.join(args.control, 'stdout'), '')
          fs.writeFileSync(Path.join(args.control, 'stderr'), '')
          args.server.oomKilled = true
          args.reply('exit\t12')
        }
      })

      it('compiles once more without saved pages', async ctx => {
        ctx.failsWhen = ({ args }) => args.includes('-e')
        const result = await ctx.compile()
        expect(ctx.contentOf(result, 'output.pdf')).toContain('full')
        expect(ctx.containers.map(c => Boolean(c.removed))).toEqual([
          true,
          false,
        ])
        expect(ctx.reasons()).toEqual([
          'container killed: out of memory',
          'failed a short time ago',
        ])
        // and for a while no more tries
        await ctx.compile()
        expect(ctx.verbs()).toEqual(['full', 'full', 'full'])
        expect(ctx.reasons()).toHaveLength(3)
      })

      it('is what the user sees when that does not help', async ctx => {
        ctx.failsWhen = () => true
        expect((await failure(ctx.plain())).oomKilled).toBe(true)
        expect(ctx.verbs()).toEqual(['full'])
        expect((await failure(ctx.compile())).oomKilled).toBe(true)
        expect(ctx.verbs()).toEqual(['full', 'full', 'full'])
        expect(ctx.containers.every(c => c.removed)).toBe(true)
      })
    })

    for (const plan of ['plain', 'compile']) {
      it(`ends only the compile on a timeout (${plan})`, async ctx => {
        const { full } = ctx.answers
        ctx.answers.full = () => {}
        expect(await failure(ctx[plan]({ timeout: 100 }))).toMatchObject({
          timedout: true,
        })
        expect(ctx.commands.at(-1)).toEqual(['free'])
        expect(ctx.isGone()).toBe(false)
        expect(fs.existsSync(ctx.compileDir)).toBe(false)
        // the project gets a new directory, which has to be mounted again
        ctx.answers.full = full
        await ctx[plan]()
        expect(ctx.containers).toHaveLength(1)
        const { stop, start } = ctx.containers[0].container
        expect(stop).toHaveBeenCalledOnce()
        expect(start).toHaveBeenCalledTimes(2)
      })
    }

    it('gives latexmk its full time after a finish that hands over', async ctx => {
      await ctx.compile()
      ctx.answers.finish = ({ reply }) =>
        setTimeout(() => reply('done\t1\t5'), 600)
      const { full } = ctx.answers
      ctx.answers.full = args => setTimeout(() => full(args), 600)
      const extra = { timeout: 1000 }
      expect(ctx.contentOf(await ctx.compile(extra), 'output.pdf')).toContain(
        'full'
      )
      expect(ctx.verbs()).toEqual(['full', 'finish', 'full'])
    })

    it('starts the deadline again after a finish that hands over', async ctx => {
      await ctx.compile()
      const request = ctx.request()
      const started = []
      ctx.answers.finish = ({ reply }) => {
        // doCompileWithLock has set it by now
        const { onLatexStart } = request
        started.push(typeof onLatexStart)
        reply('done\t1\t5')
      }
      const setTimer = vi.spyOn(globalThis, 'setTimeout')
      const armed = () =>
        setTimer.mock.calls.filter(c => c[1] === request.timeout + 60_000)
          .length
      const { full } = ctx.answers
      ctx.answers.full = args => {
        started.push(armed())
        full(args)
      }
      await ctx.CompileManager.doCompileWithLock(request, {}, {})
      expect(started).toEqual(['function', 2])
    })

    it('runs latexmk after a finish that hangs', async ctx => {
      await ctx.compile()
      ctx.answers.finish = () => {}
      const result = await ctx.compile({ timeout: 100 })
      expect(ctx.contentOf(result, 'output.pdf')).toContain('full')
      expect(ctx.containers).toHaveLength(1)
      expect(ctx.isGone()).toBe(false)
      expect(ctx.reasons()).toEqual(['no answer to finish'])
    })

    for (const [name, cancel] of Object.entries({
      stop: ctx => ctx.CompileManager.stopCompile(...NAME.split('-')),
      'a closed connection': ctx => ctx.abort.abort(),
    })) {
      for (const fails of [false, true]) {
        it(`starts nothing after ${name} while the container ${fails ? 'fails to start' : 'starts'}`, async ctx => {
          ctx.abort = new AbortController()
          let stopped
          const { toHostDirectory } = ctx.DockerRunner.promises
          ctx.DockerRunner.promises.toHostDirectory = async dir => {
            stopped ??= cancel(ctx)
            await sleep(20)
            if (fails) throw new Error('no')
            return await toHostDirectory(dir)
          }
          const request = ctx.request({ admissionSignal: ctx.abort.signal })
          const run = ctx.CompileManager.doCompileWithLock(request, {}, {})
          expect((await failure(run)).terminated).toBe(true)
          await stopped
          expect(ctx.verbs()).toEqual([])
        })
      }
    }

    it('does not compile again when nobody waits for the result', async ctx => {
      const abort = new AbortController()
      ctx.answers.full = ({ socket }) => {
        abort.abort()
        socket.destroy()
      }
      const run = ctx.compile({ admissionSignal: abort.signal })
      expect((await failure(run)).terminated).toBe(true)
    })

    it('stops, and keeps the project when only a finish run was killed', async ctx => {
      const [projectId, userId] = NAME.split('-')
      await ctx.compile()
      ctx.answers.finish = () => {}
      const running = failure(ctx.compile())
      await until(() => ctx.verbs().includes('finish'))
      await ctx.CompileManager.stopCompile(projectId, userId)
      expect((await running).terminated).toBe(true)
      expect(fs.existsSync(Path.join(ctx.compileDir, 'main.tex'))).toBe(true)

      ctx.answers.full = () => {}
      const second = failure(ctx.plain())
      await until(() => ctx.runs().length === 2)
      await ctx.CompileManager.stopCompile(projectId, userId)
      expect((await second).terminated).toBe(true)
      expect(fs.existsSync(ctx.compileDir)).toBe(false)
      expect(ctx.containers).toHaveLength(1)
      expect(ctx.isGone()).toBe(false)
    })

    it('answers a stop request without a running compile with success', async ctx => {
      const { default: controller } =
        await import('../../../app/js/CompileController.js')
      const [projectId, userId] = NAME.split('-')
      const stop = () =>
        new Promise((resolve, reject) =>
          controller.stopCompile(
            { params: { project_id: projectId, user_id: userId } },
            { sendStatus: resolve },
            reject
          )
        )
      await ctx.compile()
      expect(await stop()).toBe(204)
      expect(await stop()).toBe(204)
      expect(ctx.isGone()).toBe(false)
    })

    it('removes an idle container on clear and expiry', async ctx => {
      const [projectId, userId] = NAME.split('-')
      await ctx.compile()
      await ctx.CompileManager.clearProject(projectId, userId)
      expect(ctx.containers[0].removed).toBe(true)
      await ctx.compile()
      await fs.promises.utimes(ctx.compileDir, 1, 1)
      const files = Path.join(ctx.root, 'compiles/.compiler-init')
      await fs.promises.utimes(files, 1, 1)
      await ctx.CompileManager.clearExpiredProjects(60_000)
      expect(ctx.containers[1].removed).toBe(true)
      expect(fs.existsSync(ctx.compileDir)).toBe(false)
      // control directories go with their container
      expect(fs.readdirSync(files)).toEqual([])
    })

    it('clears the other expired projects when one cannot be removed', async ctx => {
      const compiles = Path.join(ctx.root, 'compiles')
      const names = ['4', '5', '6'].map(digit => digit.repeat(24))
      for (const name of names) {
        await fs.promises.mkdir(Path.join(compiles, name))
        await fs.promises.utimes(Path.join(compiles, name), 1, 1)
      }
      const rm = fs.promises.rm
      vi.spyOn(fs.promises, 'rm').mockImplementation(async (path, options) => {
        if (path.endsWith(names[0])) {
          throw Object.assign(new Error('EACCES'), { code: 'EACCES' })
        }
        return await rm(path, options)
      })
      await ctx.CompileManager.clearExpiredProjects(60_000)
      vi.mocked(fs.promises.rm).mockRestore()
      expect(
        names.map(name => fs.existsSync(Path.join(compiles, name)))
      ).toEqual([true, false, false])
      expect(ctx.logger.warn).toHaveBeenCalledOnce()
    })

    it('removes the control directory when docker cannot remove the container', async ctx => {
      const [projectId, userId] = NAME.split('-')
      await ctx.compile()
      ctx.containers[0].container.remove.mockRejectedValueOnce(
        new Error('docker is busy')
      )
      await ctx.CompileManager.clearProject(projectId, userId)
      expect(fs.existsSync(ctx.containers[0].control)).toBe(false)
    })
  })

  describe('one container', () => {
    const [projectId, userId] = NAME.split('-')
    const jump = (ctx, buildId) =>
      ctx.CompileManager.syncFromPdf(projectId, userId, 1, 2, 3, { buildId })
    const addSynctex = (ctx, buildId) => {
      const dir = Path.join(
        ctx.root,
        'output',
        NAME,
        'generated-files',
        buildId
      )
      fs.mkdirSync(dir, { recursive: true })
      fs.writeFileSync(Path.join(dir, 'output.synctex.gz'), '')
    }

    it('has all compiles, PDF jumps and word counts of a project', async ctx => {
      const commands = []
      ctx.helper = (command, stream) => {
        commands.push(command)
        const [, , , , name] = command
        stream.end(
          name === 'synctex'
            ? 'Output:x\nInput:/compile/./main.tex\nLine:5\nColumn:-1\n'
            : 'Words in text: 7\n'
        )
      }
      const { buildId } = await ctx.plain()
      await ctx.plain()
      await ctx.compile()
      await ctx.pages(1)
      addSynctex(ctx, buildId)
      expect((await jump(ctx, buildId)).pdfPositions).toEqual([
        { file: 'main.tex', line: 5, column: -1 },
      ])
      const words = await ctx.CompileManager.wordcount(
        projectId,
        userId,
        'main.tex',
        'texlive:2024.1'
      )
      expect(words.textWords).toBe(7)
      expect(commands).toEqual([
        [
          ...['timeout', '-s', 'KILL', '60', 'synctex', 'edit', '-o'],
          `1:2:3:/output/generated-files/${buildId}/output.pdf`,
        ],
        [
          ...['timeout', '-s', 'KILL', '60', 'texcount', '-nocol', '-inc'],
          '/compile/main.tex',
        ],
      ])
      expect(ctx.containers).toHaveLength(1)
      expect(ctx.containers[0].connections).toBe(1)
      expect(ctx.verbs()).toEqual(['full', 'full', 'full', 'page'])
    })

    it('starts for a jump, and does not make the directory of the project', async ctx => {
      ctx.helper = (command, stream) => stream.end()
      addSynctex(ctx, '1a-2b')
      await Promise.all([jump(ctx, '1a-2b'), jump(ctx, '1a-2b')])
      expect(ctx.containers).toHaveLength(1)
      expect(fs.existsSync(ctx.compileDir)).toBe(false)
      // the next compile needs that directory in the container
      await ctx.plain()
      expect(ctx.containers.map(c => Boolean(c.removed))).toEqual([true, false])
    })

    it('fails a jump that takes too long', async ctx => {
      const { buildId } = await ctx.plain()
      addSynctex(ctx, buildId)
      ctx.helperExitCode = 137
      expect((await failure(jump(ctx, buildId))).message).toBe(
        'synctex timed out'
      )
      expect(ctx.isGone()).toBe(false)
    })

    it('keeps the engine of PhiTeX instead of saved pages', async ctx => {
      ctx.answers.keep = ctx.answers.full
      await ctx.plain({ compiler: 'phitex' })
      await ctx.plain({ compiler: 'phitex' })
      expect(ctx.verbs()).toEqual(['keep', 'keep'])
      const run = ctx.commands.find(c => c[0] === 'keep')
      expect(run).toContain('PHITEX_KEEP=/tmp/compiler-init/keep')
      expect(run).not.toContain('-e')
      expect(ctx.containers).toHaveLength(1)
      expect(await ctx.pages(1, 1, { compiler: 'phitex' })).toEqual({
        status: 'page-unavailable',
        currentPageCompileReason: 'compiler',
      })
      // another compiler ends it
      await ctx.plain()
      expect(ctx.verbs().at(-1)).toBe('full')
    })

    it('saves no pages without Current page mode', async ctx => {
      await ctx.plain()
      await ctx.plain()
      expect(ctx.runs()).toHaveLength(2)
      for (const run of ctx.runs()) expect(run).not.toContain('-e')
      expect(ctx.verbs()).toEqual(['full', 'full'])
      expect(await ctx.pages(1)).toEqual({ status: 'page-unavailable' })
    })

    it('takes over the stopped container of an earlier process', async ctx => {
      await ctx.plain()
      const { container } = ctx.containers[0]
      await container.stop()
      await until(() => ctx.isGone())
      ctx.containers[0].removed = false
      await ctx.plain()
      expect(ctx.docker.createContainer).toHaveBeenCalledOnce()
      expect(container.start).toHaveBeenCalledTimes(2)
    })

    it('does not take over one that runs', async ctx => {
      await ctx.plain()
      await ctx.containers[0].container.stop()
      await until(() => ctx.isGone())
      Object.assign(ctx.containers[0], { removed: false, running: true })
      await ctx.plain()
      expect(ctx.containers).toHaveLength(2)
      expect(ctx.isGone()).toBe(true)
    })

    it('gets a new container when the image has a new build', async ctx => {
      ctx.imageId = 'sha256:old'
      await ctx.plain()
      await ctx.plain()
      expect(ctx.containers).toHaveLength(1)
      ctx.imageId = 'sha256:new'
      await ctx.plain()
      expect(ctx.containers).toHaveLength(2)
      expect(ctx.isGone()).toBe(true)
    })

    it('pulls a missing image when that is on, and stops waiting on a stop', async ctx => {
      ctx.docker.createContainer.mockRejectedValue(
        Object.assign(new Error('No such image: x'), { statusCode: 404 })
      )
      expect((await failure(ctx.plain())).message).toContain('No such image')
      ctx.Settings.clsi.docker.autoPullImages = true
      ctx.pullImage = vi.fn(() => new Promise(() => {}))
      const run = failure(ctx.plain())
      await until(() => ctx.pullImage.mock.calls.length)
      await ctx.CompileManager.stopCompile(projectId, userId)
      expect((await run).terminated).toBe(true)
      expect(ctx.pullImage).toHaveBeenCalledWith('texlive:2024.1')
    })
  })

  describe('pages', () => {
    it('needs a full run first', async ctx => {
      expect(await ctx.pages(1)).toEqual({ status: 'page-unavailable' })
      expect(ctx.containers).toEqual([])
      expect(fs.existsSync(ctx.compileDir)).toBe(false)
    })

    it('answers with the pages in the build of the last full run', async ctx => {
      const full = await ctx.compile()
      const result = await ctx.pages(2, 4)
      expect(result).toMatchObject({
        status: 'success',
        currentPages: [2, 3, 4],
        buildId: full.buildId,
      })
      expect(result.outputFiles.map(f => ctx.contentOf(full, f.path))).toEqual([
        '%PDF-page2',
        '%PDF-page3',
        '%PDF-page4',
      ])
      expect(ctx.contentOf(full, 'output.pdf')).toContain('full')
      expect(ctx.verbs()).toEqual(['full', 'page', 'page', 'page'])
    })

    it('returns the pages that exist when the document got shorter', async ctx => {
      await ctx.compile()
      const { page } = ctx.answers
      ctx.answers.page = args =>
        args.args[0] === '2' ? page(args) : args.reply('done\t1\t5')
      expect((await ctx.pages(2, 4)).currentPages).toEqual([2])
      expect(await ctx.pages(3, 4)).toEqual({ status: 'page-unavailable' })
      expect(ctx.containers[0].removed).toBeUndefined()
    })

    it('is unavailable with other options, and gives the reason for the user', async ctx => {
      await ctx.compile()
      expect(await ctx.pages(1, 1, { stopOnFirstError: true })).toEqual({
        status: 'page-unavailable',
      })
      expect(await ctx.pages(1, 1, { compiler: 'latex' })).toEqual({
        status: 'page-unavailable',
        currentPageCompileReason: 'compiler',
      })
    })

    it('keeps the SyncTeX file of the last page for the page files', async ctx => {
      await ctx.compile()
      const { page } = ctx.answers
      ctx.answers.page = args => {
        const file = Path.join(args.control, 'page.synctex.gz')
        fs.writeFileSync(file, `map up to ${args.args[0]}`)
        page(args)
      }
      const { outputFiles, buildId } = await ctx.pages(1, 2)
      const dir = Path.join(
        ctx.root,
        'output',
        NAME,
        'generated-files',
        buildId
      )
      const map = ({ path }) =>
        Path.join(dir, path.replace('.pdf', '.synctex.gz'))
      expect(outputFiles).toHaveLength(2)
      expect(fs.readFileSync(map(outputFiles[1]), 'utf8')).toBe('map up to 2')
      expect(fs.existsSync(map(outputFiles[0]))).toBe(false)
    })

    it('makes pages without a SyncTeX file it cannot trust', async ctx => {
      await ctx.compile()
      const { page } = ctx.answers
      ctx.answers.page = args => {
        fs.symlinkSync(
          '/etc/passwd',
          Path.join(args.control, 'page.synctex.gz')
        )
        page(args)
      }
      const { status, outputFiles, buildId } = await ctx.pages(1)
      expect(status).toBe('success')
      const dir = Path.join(
        ctx.root,
        'output',
        NAME,
        'generated-files',
        buildId
      )
      const names = fs.readdirSync(dir).filter(name => name.startsWith('page-'))
      expect(names).toEqual([outputFiles[0].path])
      expect(ctx.containers[0].removed).toBeFalsy()
    })

    it('is unavailable when the build is gone', async ctx => {
      const { buildId } = await ctx.compile()
      await fs.promises.rm(
        Path.join(ctx.root, 'output', NAME, 'generated-files', buildId),
        { recursive: true }
      )
      expect(await ctx.pages(1)).toEqual({ status: 'page-unavailable' })
    })

    it('leaves files out of sync to the client', async ctx => {
      await ctx.compile()
      expect(
        (
          await failure(
            ctx.pages(1, 1, { syncType: 'incremental', syncState: 'other' })
          )
        ).message
      ).toBe('invalid state for incremental update')
    })

    it('replaces a running page run, also with several waiting', async ctx => {
      await ctx.compile()
      const { page } = ctx.answers
      ctx.answers.page = args => args.args[0] === '9' && page(args)
      const a = ctx.pages(7)
      await until(() => ctx.verbs().includes('page'))
      const b = ctx.pages(8)
      const c = ctx.pages(9)
      expect(await a).toEqual({ status: 'page-superseded' })
      expect(await b).toEqual({ status: 'page-superseded' })
      expect(await c).toMatchObject({ status: 'success', currentPages: [9] })
      expect(ctx.containers).toHaveLength(1)
      expect(ctx.containers[0].connections).toBe(1)
    })

    it('replaces a finish run without clearing the project', async ctx => {
      await ctx.compile()
      ctx.answers.finish = () => {}
      const finish = ctx.compile()
      await until(() => ctx.verbs().includes('finish'))
      expect((await ctx.pages(1)).status).toBe('success')
      expect(await finish).toEqual({ status: 'page-superseded' })
      expect(fs.existsSync(ctx.compileDir)).toBe(true)
    })

    it('keeps the result of a finish run that ends before the cancel', async ctx => {
      const { finish, cancel } = ctx.answers
      await ctx.compile()
      ctx.answers.finish = () => {}
      const run = ctx.compile()
      await until(() => ctx.verbs().includes('finish'))
      ctx.answers.cancel = args => {
        ctx.answers.cancel = cancel
        finish(args)
        cancel(args)
      }
      const page = ctx.pages(1)
      const done = await run
      const { buildId } = await page
      expect(buildId).toBe(done.buildId)
      expect(ctx.contentOf(done, 'output.pdf')).toContain('finish')
    })

    it('does not replace latexmk', async ctx => {
      let end
      const { full } = ctx.answers
      ctx.answers.full = args => {
        end = () => full(args)
      }
      const run = ctx.compile()
      await until(() => end)
      expect(await ctx.pages(1)).toEqual({ status: 'page-unavailable' })
      end()
      expect((await run).outputFiles).not.toEqual([])
    })

    it('gives way to a full run, but a full run does not to another', async ctx => {
      await ctx.compile()
      ctx.answers.page = () => {}
      const page = ctx.pages(1)
      await until(() => ctx.verbs().includes('page'))
      ctx.answers.finish = () => {}
      const run = ctx.compile()
      expect(await page).toEqual({ status: 'page-superseded' })
      await until(() => ctx.verbs().includes('finish'))
      expect((await failure(ctx.compile())).message).toBe('compile in progress')
      ctx.writeOutput('finish')
      ctx.containers[0].reply('done\t0\t5')
      expect((await run).buildId).toBeDefined()
    })

    it('ends as terminated on stop', async ctx => {
      const [projectId, userId] = NAME.split('-')
      await ctx.compile()
      ctx.answers.page = () => {}
      const page = failure(ctx.pages(1))
      await until(() => ctx.verbs().includes('page'))
      await ctx.CompileManager.stopCompile(projectId, userId)
      expect((await page).terminated).toBe(true)
      expect(ctx.isGone()).toBe(false)
    })
  })

  describe('untrusted container', () => {
    const link = (args, name) => {
      const path = Path.join(args.control, name)
      fs.rmSync(path, { force: true })
      fs.symlinkSync('/etc/passwd', path)
    }
    const page = args => Path.join(args.control, 'page.pdf')
    const HOSTILE = {
      'a symlink as page': args => {
        link(args, 'page.pdf')
        args.reply('page\t1\t5')
      },
      'a pipe as page': args => {
        execFileSync('mkfifo', [page(args)])
        args.reply('page\t1\t5')
      },
      'a directory as page': args => {
        fs.mkdirSync(page(args))
        args.reply('page\t1\t5')
      },
      'a huge page': args => {
        fs.writeFileSync(page(args), '%PDF-')
        fs.truncateSync(page(args), 33 * MB)
        args.reply('page\t1\t5')
      },
      'a page that is not a PDF': args => {
        fs.writeFileSync(page(args), '<script>')
        args.reply('page\t1\t5')
      },
      'the wrong page': args => args.reply('page\t2\t5'),
      'an answer to another command': args => args.reply('exit\t0'),
      'an unknown answer': args => args.reply('constructor\t1'),
      'a malformed answer': args => args.reply('page\t1; rm\t5'),
      'an endless line': args => args.socket.write('x'.repeat(100_000)),
      'a closed connection': args => args.socket.destroy(),
    }
    for (const [name, hostile] of Object.entries(HOSTILE)) {
      it(`removes the container after ${name}`, async ctx => {
        await ctx.compile()
        ctx.answers.page = hostile
        expect(await ctx.pages(1)).toEqual({ status: 'page-unavailable' })
        expect(ctx.containers[0].removed).toBe(true)
        // the next compile gets a new one, not a new connection to the old one
        await ctx.compile()
        expect(ctx.containers).toHaveLength(2)
        expect(ctx.containers[0].connections).toBe(1)
      })
    }

    it('removes the container after answers that nobody asked for', async ctx => {
      await ctx.compile()
      ctx.containers[0].reply('ok\nok\nok')
      await until(() => ctx.containers[0].removed)
    })

    it('cleans reasons before they are logged', async ctx => {
      await ctx.compile()
      ctx.answers.finish = ({ reply }) =>
        reply('normal\tbad\x1b[31m' + 'y'.repeat(2000))
      await ctx.compile()
      expect(ctx.reasons()).toEqual([
        expect.stringMatching(/^bad\?\[31my{292}$/),
      ])
    })

    it('does not follow a symlink for the output of latexmk', async ctx => {
      ctx.answers.full = args => {
        link(args, 'stdout')
        fs.writeFileSync(Path.join(args.control, 'stderr'), '')
        args.reply('exit\t0')
      }
      const { message, outputFiles } = await failure(ctx.compile())
      expect(message).toContain('ELOOP')
      expect(outputFiles.map(f => f.path)).not.toContain('output.stdout')
    })

    it('shortens a huge output of latexmk', async ctx => {
      const { full } = ctx.answers
      ctx.answers.full = args => {
        full({ ...args, reply() {} })
        fs.writeFileSync(
          Path.join(args.control, 'stdout'),
          'x'.repeat(17 * MB) + '\nLatexmk: Errors\n'
        )
        args.reply('exit\t12')
      }
      const stats = {}
      const result = await ctx.CompileManager.doCompileWithLock(
        ctx.request(),
        stats,
        {}
      )
      expect(stats['latexmk-errors']).toBe(1)
      const { length } = ctx.contentOf(result, 'output.stdout')
      expect(length).toBeLessThan(16 * MB + 100)
    })

    it('does not connect to something that is not a socket', async ctx => {
      let connections = 0
      const path = Path.join(ctx.root, 'docker.sock')
      const other = net.createServer(() => connections++).listen(path)
      ctx.plantSocket = sock => fs.symlinkSync(path, sock)
      const { message } = await failure(ctx.compile())
      other.close()
      expect(message).toBe('the socket is not a socket')
      expect(connections).toBe(0)
      expect(ctx.containers.every(c => c.removed)).toBe(true)
    })

    it('needs the right greeting', async ctx => {
      ctx.hello = 'HTTP/1.1 400 Bad Request'
      expect((await failure(ctx.compile())).message).toBe('unexpected answer')
    })
  })

  describe('container options', () => {
    it('are those of the sandbox, with its own limits', async ctx => {
      ctx.Settings.clsi.docker.compileGroupConfig = {
        priority: {
          'HostConfig.Memory': 1024 * MB,
          'HostConfig.PidsLimit': 384,
          'HostConfig.NanoCpus': 1e9,
        },
      }
      ctx.Settings.clsi.docker.seccomp_profile = '{}'
      ctx.Settings.clsi.docker.apparmor_profile = 'profile'
      ctx.Settings.clsi.docker.runtime = 'runsc'
      await ctx.compile()
      const { options, control } = ctx.containers[0]
      const normal = ctx.DockerRunner._getContainerOptions(
        [
          '/compiler-init/compiler-init',
          'serve',
          '/compiler-control',
          '/compile',
        ],
        'texlive:2024.1',
        { [ctx.compileDir]: '/compile' },
        5000,
        {},
        'priority'
      )
      expect(options.name).toMatch(
        new RegExp(`^latex-compiler-${NAME}-[0-9a-f]{32}$`)
      )
      expect(options).toEqual({
        ...normal,
        name: options.name,
        HostConfig: {
          ...normal.HostConfig,
          Binds: [
            `${ctx.compileDir}:/compile:rw`,
            `${Path.join(ctx.root, 'output', NAME)}:/output:ro`,
            `${control}:/compiler-control:rw`,
          ],
          Ulimits: [{ Name: 'cpu', Soft: 7200, Hard: 7205 }],
        },
      })
      expect(options.HostConfig).toMatchObject({
        NetworkMode: 'none',
        CapDrop: ['ALL'],
        SecurityOpt: ['no-new-privileges', 'seccomp={}', 'apparmor=profile'],
        Runtime: 'runsc',
        PidsLimit: 384,
      })
    })

    const MEMORY = {
      'a compile group': [ctx => setMemory(ctx, 768), {}, 768 * MB],
      'no limit': [ctx => setMemory(ctx, undefined), {}, undefined],
    }
    for (const [name, [set, extra, bytes]] of Object.entries(MEMORY)) {
      it(`have the memory of ${name}`, async ctx => {
        set(ctx)
        await ctx.compile(extra)
        const { Memory, MemorySwap } = ctx.containers[0].options.HostConfig
        expect([Memory, MemorySwap]).toEqual([bytes, bytes])
      })
    }

    it('follow a changed memory limit at the next compile', async ctx => {
      setMemory(ctx, 768)
      await ctx.compile()
      setMemory(ctx, 1024)
      await ctx.compile()
      expect(ctx.containers).toHaveLength(2)
      expect(ctx.containers[0].removed).toBe(true)
      expect(ctx.containers[1].options.HostConfig.Memory).toBe(1024 * MB)
    })
  })

  it('has its settings, off by default', () => {
    const load = env => {
      const script = `const s = require('./config/settings.defaults.cjs')
        console.log(JSON.stringify([s.enableCurrentPageCompile, s.currentPageCompileMemoryLimit]))`
      const options = {
        cwd: Path.join(import.meta.dirname, '../../..'),
        env: { ...process.env, CURRENT_PAGE_COMPILE_ENABLED: '', ...env },
      }
      return JSON.parse(execFileSync(process.execPath, ['-e', script], options))
    }
    expect(load({})).toEqual([false, 2048 * MB])
    expect(load({ CURRENT_PAGE_COMPILE_ENABLED: 'true' })).toEqual([
      true,
      2048 * MB,
    ])
  })

  describe('limits', () => {
    beforeEach(ctx => {
      vi.useFakeTimers({
        toFake: ['setTimeout', 'clearTimeout', 'Date'],
        now: Date.now(),
      })
      ctx.after = async (ms, check) => {
        // in steps, as the sockets need real time to answer
        for (; ms > 0; ms -= 10_000) {
          await vi.advanceTimersByTimeAsync(Math.min(ms, 10_000))
          await sleep(5)
        }
        await sleep(30)
        return check?.()
      }
      ctx.swaps = 'Filename Type Size Used Priority\n'
      const readFile = fs.promises.readFile
      vi.spyOn(fs.promises, 'readFile').mockImplementation((path, ...args) =>
        path === '/proc/swaps'
          ? ctx.swaps
          : path === '/proc/sys/vm/swappiness'
            ? ctx.swappiness
            : readFile(path, ...args)
      )
      ctx.swappiness = '60\n'
      const last = (verb, count) =>
        ctx.commands.filter(c => c[0] === verb).length === count
      ctx.isReleased = (count = 1) => last('free', count)
      ctx.isRunning = (i = 0) => ctx.containers[i].running
      ctx.other = { project_id: '3'.repeat(24), user_id: undefined }
    })

    for (const [compileGroup, minutes] of [
      ['priority', 10],
      ['standard', 10],
      [undefined, 10],
    ]) {
      it(`keeps the saved pages of ${compileGroup} for ${minutes} minutes after each compile`, async ctx => {
        const almost = minutes * 60_000 - 1000
        const released = () => ctx.isReleased()
        await ctx.compile({ compileGroup })
        expect(await ctx.after(almost, released)).toBe(false)
        await ctx.compile({ compileGroup })
        expect(await ctx.after(almost, released)).toBe(false)
        await ctx.pages(1, 1, { compileGroup })
        expect(await ctx.after(almost, released)).toBe(false)
        expect(await ctx.after(1000, released)).toBe(true)
        expect(await ctx.pages(1, 1, { compileGroup })).toEqual({
          status: 'page-unavailable',
        })
        // the container is still there
        await ctx.compile({ compileGroup })
        expect(ctx.containers).toHaveLength(1)
        expect(ctx.containers[0].connections).toBe(1)
      })
    }

    it('stops the container after 30 minutes and removes it after an hour', async ctx => {
      const almost = 30 * 60_000 - 1000
      await ctx.plain()
      expect(await ctx.after(almost, ctx.isRunning)).toBe(true)
      await ctx.plain()
      expect(await ctx.after(almost, ctx.isRunning)).toBe(true)
      expect(await ctx.after(1000, ctx.isRunning)).toBe(false)
      expect(ctx.isGone()).toBe(false)
      await ctx.plain()
      expect(ctx.containers).toHaveLength(1)
      expect(ctx.isRunning()).toBe(true)
      expect(await ctx.after(2 * almost, () => ctx.isGone())).toBe(false)
      expect(await ctx.after(2000, () => ctx.isGone())).toBe(true)
      await ctx.plain()
      expect(ctx.containers).toHaveLength(2)
    })

    it('does not stop during a long compile', async ctx => {
      let end
      const { full } = ctx.answers
      ctx.answers.full = args => (end = () => full(args))
      const run = ctx.plain({ timeout: -1 })
      await until(() => end)
      expect(await ctx.after(50 * 60_000, ctx.isRunning)).toBe(true)
      end()
      await run
    })

    it('keeps all saved pages in memory until the end without swap', async ctx => {
      await ctx.compile()
      await ctx.after(599_000)
      expect(ctx.verbs()).toEqual(['full'])
      expect(ctx.isGone()).toBe(false)
      expect(ctx.containers[0].container.update).not.toHaveBeenCalled()
      await ctx.pages(1)
      expect(ctx.verbs()).toEqual(['full', 'page'])
    })

    describe('with swap', () => {
      const limits = ctx =>
        ctx.containers[0].container.update.mock.calls.map(c => c[0].Memory / MB)

      beforeEach(ctx => {
        ctx.swaps += '/dev/sda2 partition 8000000 0 -2\n'
        setMemory(ctx, 1024)
        ctx.pss = 128 * 1024
        ctx.answers.status = ({ reply }) =>
          reply(`status\tpdflatex\t0,1\t${ctx.pss}\tok`)
      })

      it('moves the pages out right after each compile', async ctx => {
        const moved = [132, 68, 1024]
        await ctx.compile()
        await ctx.after(10)
        expect(limits(ctx)).toEqual(moved)
        for (const [{ MemorySwap }] of ctx.containers[0].container.update.mock
          .calls) {
          expect(MemorySwap).toBe(1024 * MB)
        }
        await ctx.pages(1)
        await ctx.after(10)
        expect(limits(ctx)).toEqual([...moved, ...moved])
        await ctx.compile()
        await ctx.after(10)
        expect(limits(ctx)).toEqual([...moved, ...moved, ...moved])
        expect(ctx.verbs()).toEqual(['full', 'page', 'finish'])
      })

      it('counts only what is still in RAM', async ctx => {
        ctx.Settings.currentPageCompileMemoryLimit = 100 * MB
        ctx.update = () => (ctx.pss = 1000)
        await ctx.compile()
        await ctx.after(10)
        expect(ctx.verbs()).toEqual(['full'])
      })

      it('stops moving for a new request', async ctx => {
        ctx.pss = 640 * 1024
        let finishStep
        ctx.update = () => new Promise(resolve => (finishStep = resolve))
        await ctx.compile()
        await until(() => finishStep)
        const page = ctx.pages(1)
        await sleep(50)
        ctx.update = undefined
        expect(ctx.verbs()).toEqual(['full'])
        finishStep()
        expect(await page).toMatchObject({ status: 'success' })
        // one step instead of ten, then all memory for the new request
        expect(limits(ctx).slice(0, 2)).toEqual([660, 1024])
        expect(ctx.verbs()).toEqual(['full', 'page'])
      })

      it('keeps the pages in RAM when docker refuses', async ctx => {
        ctx.update = ({ Memory }) => {
          if (Memory < 1024 * MB) throw new Error('no swap limit support')
        }
        await ctx.compile()
        await ctx.after(10)
        expect(limits(ctx)).toEqual([132, 1024])
        await ctx.pages(1)
        expect(ctx.verbs()).toEqual(['full', 'page'])
        expect(ctx.isGone()).toBe(false)
      })

      it('removes the container when the limit cannot be raised again', async ctx => {
        ctx.update = () => {
          throw new Error('no')
        }
        await ctx.compile()
        await until(() => ctx.isGone())
        const result = await ctx.compile()
        expect(ctx.contentOf(result, 'output.pdf')).toContain('full')
      })

      for (const [name, change] of Object.entries({
        'with too little free swap': ctx =>
          (ctx.swaps = 'x\n/s file 900000 700000 -2\n'),
        'when the host does not swap': ctx => (ctx.swappiness = '0\n'),
        'without a memory limit': ctx => setMemory(ctx, undefined),
        'when the admin has ruled it out': ctx =>
          (ctx.Settings.clsi.docker.compileGroupConfig = {
            priority: {
              'HostConfig.Memory': 1024 * MB,
              'HostConfig.MemorySwappiness': 0,
            },
          }),
      })) {
        it(`does not move ${name}`, async ctx => {
          change(ctx)
          await ctx.compile()
          await ctx.after(10)
          expect(limits(ctx)).toEqual([])
          expect(ctx.verbs()).toEqual(['full'])
        })
      }
    })

    for (const source of ['settings', 'admin page']) {
      it(`drops the pages of the project that is idle for longest over the limit of the ${source}`, async ctx => {
        if (source === 'settings') {
          ctx.Settings.currentPageCompileMemoryLimit = 100 * MB
        } else {
          ctx.policy = { pageCompile: { memoryMiB: 100 } }
        }
        const sizes = [80, 60]
        ctx.answers.status = ({ reply, server }) => {
          const size = server.dropped ? 10 : sizes[ctx.containers.indexOf(server)]
          reply(`status\tpdflatex\t0,1\t${size * 1024}\tok`)
        }
        ctx.answers.drop = ({ reply, server }) => {
          server.dropped = true
          reply('ok')
        }
        await ctx.compile()
        await ctx.after(1000)
        await ctx.compile(ctx.other)
        await ctx.after(1000)
        expect(ctx.containers.map(c => c.dropped)).toEqual([true, undefined])
      })
    }

    it('removes a project that still needs much after the drop', async ctx => {
      ctx.Settings.currentPageCompileMemoryLimit = 1000 * MB
      ctx.answers.status = ({ reply, server }) => {
        const size = server === ctx.containers[0] ? 900_000 : 200
        reply(`status\tpdflatex\t0,1\t${size * 1024}\tok`)
      }
      await ctx.compile()
      await ctx.after(1000)
      expect(ctx.isGone(0)).toBe(true)
      await ctx.compile(ctx.other)
      await ctx.after(1000)
      expect(ctx.isGone(1)).toBe(false)
    })

    it('believes no more than the memory of the container', async ctx => {
      setMemory(ctx, 512)
      ctx.answers.status = ({ reply }) =>
        reply('status\tpdflatex\t0,1\t999999999\tok')
      await ctx.compile()
      await ctx.after(1000)
      expect(ctx.verbs()).toEqual(['full'])
      expect(ctx.isGone()).toBe(false)
    })

    it('makes room by stopping the container that is idle for longest', async ctx => {
      ctx.Settings.currentPageCompileMemoryLimit = 32 * MB // two containers
      for (const n of [3, 4, 5]) {
        await ctx.plain({ project_id: `${n}`.repeat(24) })
        await ctx.after(1000)
      }
      expect(ctx.containers.map(c => c.running)).toEqual([false, true, true])
      expect(ctx.containers.some(c => c.removed)).toBe(false)
    })

    it('ends a move to swap before it drops pages', async ctx => {
      ctx.swaps += '/dev/sda2 partition 8000000 0 -2\n'
      ctx.Settings.currentPageCompileMemoryLimit = 700 * MB
      setMemory(ctx, 1024)
      ctx.answers.status = ({ reply, server }) =>
        reply(`status\tpdflatex\t0,1\t${(server.dropped ? 1 : 640) * 1024}\tok`)
      ctx.answers.drop = ({ reply, server }) => {
        server.dropped = true
        reply('ok')
      }
      let finishStep
      ctx.update = () => new Promise(resolve => (finishStep = resolve))
      await ctx.compile()
      await until(() => finishStep)
      ctx.update = undefined
      ctx.swaps = ''
      await ctx.compile(ctx.other)
      await sleep(50)
      finishStep()
      await until(() => ctx.containers[0].dropped)
      const { calls } = ctx.containers[0].container.update.mock
      expect(calls.map(c => c[0].Memory / MB)).toEqual([660, 1024])
    })

    it('saves no pages over the limit while all others are busy', async ctx => {
      ctx.Settings.currentPageCompileMemoryLimit = 100 * MB
      ctx.answers.status = ({ reply }) =>
        reply(`status\tpdflatex\t0\t${200 * 1024}\tok`)
      await ctx.compile()
      await ctx.after(10)
      ctx.answers.page = () => {}
      const page = ctx.pages(1)
      await until(() => ctx.verbs().includes('page'))
      await ctx.compile(ctx.other)
      await ctx.after(25_000)
      await page
      expect(ctx.runs()[1]).not.toContain('-e')
      expect(ctx.reasons()[0]).toBe('memory limit for all projects')
    })

    it('ends with a timeout when latexmk would not have its full time', async ctx => {
      await ctx.compile()
      ctx.answers.finish = () => {}
      const run = failure(ctx.compile({ timeout: 400_000 }))
      await until(() => ctx.verbs().includes('finish'))
      await ctx.after(400_000)
      expect((await run).timedout).toBe(true)
      expect(ctx.isGone()).toBe(false)
      expect(fs.existsSync(Path.join(ctx.compileDir, 'main.tex'))).toBe(true)
    })

    it('gives up on a page and on a silent supervisor', async ctx => {
      await ctx.compile()
      ctx.answers.page = () => {}
      const page = ctx.pages(1)
      await until(() => ctx.verbs().includes('page'))
      await ctx.after(25_000)
      expect(await page).toEqual({ status: 'page-unavailable' })
      expect(ctx.isGone()).toBe(true)
      await ctx.compile()
      await ctx.after(10)
      const { cancel } = ctx.answers
      let asked = false
      ctx.answers.cancel = () => (asked = true)
      const run = ctx.compile()
      await until(() => asked)
      ctx.answers.cancel = cancel
      await ctx.after(15_000)
      await run
      expect(ctx.isGone(1)).toBe(true)
      expect(ctx.containers).toHaveLength(3)
    })
  })
})
