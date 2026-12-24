import { vi, expect, describe, beforeEach, afterEach, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import Path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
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

describe('FastCompileManager', () => {
  beforeEach(async ctx => {
    ctx.root = await fs.promises.mkdtemp(Path.join(os.tmpdir(), 'fcp-'))
    const dir = name => Path.join(ctx.root, name)
    for (const name of ['compiles', 'output', 'cache']) {
      await fs.promises.mkdir(dir(name))
    }
    ctx.compileDir = Path.join(dir('compiles'), NAME)
    ctx.Settings = {
      enableFastCompile: true,
      fastCompileMemoryLimit: 2048 * MB,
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
        .filter(call => call[1] === 'fast compile not used')
        .map(call => call[0].reason)

    vi.doMock('../../../app/js/Metrics.js', () => ({ default: Metrics }))

    ctx.containers = []
    ctx.commands = []
    // what the supervisor answers, unless a test says otherwise
    ctx.answers = {
      full: ({ control, reply }) => {
        fs.writeFileSync(
          Path.join(control, 'stdout'),
          "Run number 1 of rule 'pdflatex'\n'/fcp/fcp engine pdflatex -x': time = 1.00\n"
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
      status: ({ reply, server }) =>
        reply(`status\tpdflatex\t0,1\t${server.pss ?? 1000}\tok`),
    }
    ctx.writeOutput = text => {
      const out = name => Path.join(ctx.compileDir, name)
      fs.mkdirSync(ctx.compileDir, { recursive: true })
      fs.writeFileSync(out('output.pdf'), `%PDF-${text} /Linearized 1`)
      fs.writeFileSync(out('output.log'), `log of ${text}`)
    }
    ctx.docker = {
      createContainer: vi.fn(async options => {
        const bind = options.HostConfig.Binds.find(b =>
          b.endsWith(':/fcp-control:rw')
        )
        const control = bind.slice(0, -':/fcp-control:rw'.length)
        const server = { options, control, connections: 0, sockets: [] }
        ctx.containers.push(server)
        const listener = net.createServer(socket => {
          server.connections++
          server.sockets.push(socket)
          socket.on('error', () => {})
          const reply = line => socket.write(line + '\n')
          server.reply = reply
          reply(ctx.hello ?? 'fcp\t1')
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
        const container = {
          start: vi.fn(async () => {
            if (ctx.plantSocket) ctx.plantSocket(Path.join(control, 'sock'))
            else listener.listen(Path.join(control, 'sock'))
          }),
          update: vi.fn(async change => ctx.update?.(change)),
          inspect: vi.fn(async () => {
            if (server.removed) {
              throw Object.assign(new Error('gone'), { statusCode: 404 })
            }
            return { State: { OOMKilled: server.oomKilled } }
          }),
          remove: vi.fn(async () => {
            server.removed = true
            listener.close()
            for (const socket of server.sockets) socket.destroy()
          }),
        }
        server.container = container
        return container
      }),
    }
    ctx.verbs = () =>
      ctx.commands.map(c => c[0]).filter(v => v !== 'cancel' && v !== 'status')

    const DockerRunner = (await import('../../../app/js/DockerRunner.js'))
      .default
    DockerRunner._getDocker = () => ctx.docker
    DockerRunner.promises.toHostDirectory = async d => d
    ctx.normalRun = vi.fn()
    DockerRunner.run = (...args) => {
      ctx.normalRun(...args)
      ctx.writeOutput('normal')
      setImmediate(args[8], null, { stdout: 'Run number 1 of pdflatex' })
      return 'id'
    }
    ctx.DockerRunner = DockerRunner
    vi.doMock('../../../app/js/CommandRunner.js', () => ({
      default: DockerRunner,
      usesDockerRunner: true,
    }))
    const { copyFile } = fs.promises
    vi.spyOn(fs.promises, 'copyFile').mockImplementation(
      async (from, to, ...rest) => {
        if (from.includes('/fast-compile/bin/')) fs.writeFileSync(to, 'binary')
        else await copyFile(from, to, ...rest)
      }
    )

    ctx.Manager = (
      await import('../../../app/js/FastCompileManager.js')
    ).default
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
      fastCompile: true,
      resources: [{ path: 'main.tex', content: ctx.text }],
      syncState: 'state',
      metricsOpts: { path: 'clsi-perf' },
      ...extra,
    })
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
    for (const { container } of ctx.containers) await container.remove()
    await fs.promises.rm(ctx.root, { recursive: true, force: true })
  })

  describe('whole document', () => {
    it('runs latexmk in a new container, then finishes from saved pages', async ctx => {
      const first = await ctx.compile()
      expect(ctx.contentOf(first, 'output.pdf')).toContain('full')
      expect(ctx.contentOf(first, 'output.stdout')).not.toContain('/fcp/')
      const stats = {}
      const second = await ctx.CompileManager.doCompileWithLock(
        ctx.request(),
        stats,
        {}
      )
      expect(ctx.contentOf(second, 'output.pdf')).toContain('finish')
      expect(ctx.containers).toHaveLength(1)
      expect(ctx.verbs()).toEqual(['full', 'finish'])
      expect(ctx.normalRun).not.toHaveBeenCalled()
      expect(stats).toMatchObject({ 'latex-runs': 1, 'latexmk-errors': 0 })
      expect(ctx.reasons()).toEqual([])
    })

    it('passes the command of a normal compile plus the engine', async ctx => {
      const options = { stopOnFirstError: true, flags: ['-file-line-error'] }
      await ctx.compile(options)
      const [, ...args] = ctx.commands.find(c => c[0] === 'full')
      const at = args.indexOf('-e')
      expect(args[at + 1]).toContain('/fcp/fcp engine')
      expect(args[at + 1]).not.toMatch(/[\t\n]/)
      args.splice(at, 2)
      await ctx.compile({ ...options, fastCompile: undefined })
      expect(args).toEqual(
        ctx.normalRun.mock.calls[0][1].map(arg =>
          arg.replace('$COMPILE_DIR', '/compile')
        )
      )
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
        '/fcp/fcp engine pdflatex -shell-escape %O %S'
      )
      expect(run('pdflatex %O %S', "add_cus_dep('a', 'b', 0, 'c');")).toBe(
        '/fcp/fcp engine pdflatex %O %S'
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

    it('starts a new container when the container options change', async ctx => {
      await ctx.compile()
      await ctx.compile({ check: 'silent' })
      await ctx.compile({ check: 'silent', imageName: 'texlive:2025.1' })
      expect(ctx.containers.map(c => Boolean(c.removed))).toEqual([
        true,
        true,
        false,
      ])
      expect(ctx.containers[1].options.Env).toContain(
        'CHKTEX_OPTIONS=-nall -e9 -e10 -w15 -w16'
      )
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
      'a tab in the name': [{ rootResourcePath: 'a\tb.tex' }],
      'a line break in a flag': [{ flags: ['-x\nstop'] }],
    }
    for (const [name, [extra, code]] of Object.entries(REFUSED)) {
      it(`refuses ${name}`, async ctx => {
        const refusal = ctx.Manager.getRefusal(ctx.request(extra))
        expect(refusal.reason).toBeTruthy()
        expect(refusal.code).toBe(code)
        if (!code) return
        await ctx.compile()
        ctx.normalRun.mockClear()
        const result = await ctx.compile(extra)
        expect(result.fastCompileReason).toBe(code)
        expect(ctx.normalRun).toHaveBeenCalledOnce()
        expect(ctx.containers[0].removed).toBe(true)
        expect(ctx.reasons()).toHaveLength(1)
      })
    }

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
      expect(result.fastCompileReason).toBe('texlive-version')
      await until(() => ctx.containers[0].removed)
      await ctx.compile(extra)
      expect(ctx.normalRun).toHaveBeenCalledOnce()
    })

    it('compiles normally when the container cannot start, and not again at once', async ctx => {
      ctx.docker.createContainer.mockRejectedValue(new Error('no image'))
      const result = await ctx.compile()
      expect(ctx.contentOf(result, 'output.pdf')).toContain('normal')
      await ctx.compile()
      expect(ctx.docker.createContainer).toHaveBeenCalledOnce()
      expect(ctx.normalRun).toHaveBeenCalledTimes(2)
      expect(ctx.reasons()).toEqual(['no image', 'failed a short time ago'])
    })

    it('compiles normally after an out of memory kill', async ctx => {
      ctx.answers.full = ({ control, reply, server }) => {
        fs.writeFileSync(Path.join(control, 'stdout'), '')
        fs.writeFileSync(Path.join(control, 'stderr'), '')
        server.oomKilled = true
        reply('exit\t12')
      }
      const result = await ctx.compile()
      expect(ctx.contentOf(result, 'output.pdf')).toContain('normal')
      expect(ctx.containers[0].removed).toBe(true)
    })

    it('times out like a normal compile', async ctx => {
      ctx.answers.full = () => {}
      expect(await failure(ctx.compile({ timeout: 100 }))).toMatchObject({
        timedout: true,
      })
      expect(ctx.containers[0].removed).toBe(true)
      expect(fs.existsSync(ctx.compileDir)).toBe(false)
      expect(ctx.normalRun).not.toHaveBeenCalled()
    })

    it('compiles normally on a CPU without binaries', async ctx => {
      fs.promises.copyFile.mockImplementation(async from => {
        throw Object.assign(new Error(`ENOENT: ${from}`), { code: 'ENOENT' })
      })
      const result = await ctx.compile()
      expect(ctx.contentOf(result, 'output.pdf')).toContain('normal')
      expect(ctx.containers).toEqual([])
      expect(await ctx.pages(1)).toEqual({ status: 'page-unavailable' })
    })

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

    it('compiles normally after a finish that hangs', async ctx => {
      await ctx.compile()
      ctx.answers.finish = () => {}
      const result = await ctx.compile({ timeout: 100 })
      expect(ctx.contentOf(result, 'output.pdf')).toContain('normal')
      expect(ctx.containers[0].removed).toBe(true)
      expect(ctx.reasons()).toEqual(['no answer to finish'])
    })

    for (const fails of [false, true]) {
      it(`starts nothing after a stop while the container ${fails ? 'fails to start' : 'starts'}`, async ctx => {
        let stopped
        const { toHostDirectory } = ctx.DockerRunner.promises
        ctx.DockerRunner.promises.toHostDirectory = async dir => {
          stopped ??= ctx.CompileManager.stopCompile(...NAME.split('-'))
          await sleep(20)
          if (fails) throw new Error('no')
          return await toHostDirectory(dir)
        }
        expect((await failure(ctx.compile())).terminated).toBe(true)
        await stopped
        expect(ctx.verbs()).toEqual([])
        expect(ctx.normalRun).not.toHaveBeenCalled()
        expect(ctx.containers.filter(c => !c.removed)).toEqual([])
      })
    }

    it('stops, and keeps the project when only a finish run was killed', async ctx => {
      const [projectId, userId] = NAME.split('-')
      await ctx.compile()
      ctx.answers.finish = () => {}
      const running = failure(ctx.compile())
      await until(() => ctx.verbs().includes('finish'))
      await ctx.CompileManager.stopCompile(projectId, userId)
      expect((await running).terminated).toBe(true)
      expect(ctx.containers[0].removed).toBe(true)
      expect(fs.existsSync(Path.join(ctx.compileDir, 'main.tex'))).toBe(true)

      ctx.answers.full = () => {}
      const second = failure(ctx.compile())
      await until(() => ctx.verbs().length === 3)
      await ctx.CompileManager.stopCompile(projectId, userId)
      expect((await second).terminated).toBe(true)
      expect(ctx.containers[1].removed).toBe(true)
      expect(fs.existsSync(ctx.compileDir)).toBe(false)
      expect(ctx.normalRun).not.toHaveBeenCalled()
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
      expect(ctx.containers[0].removed).toBe(true)
      expect(await stop()).toBe(204)
    })

    it('removes an idle container on stop, clear and expiry', async ctx => {
      const [projectId, userId] = NAME.split('-')
      await ctx.compile()
      await ctx.CompileManager.stopCompile(projectId, userId)
      expect(ctx.containers[0].removed).toBe(true)
      await ctx.compile()
      await ctx.CompileManager.clearProject(projectId, userId)
      expect(ctx.containers[1].removed).toBe(true)
      await ctx.compile()
      await fs.promises.utimes(ctx.compileDir, 1, 1)
      const files = Path.join(ctx.root, 'compiles/.fcp')
      await fs.promises.utimes(files, 1, 1)
      await ctx.CompileManager.clearExpiredProjects(60_000)
      expect(ctx.containers[2].removed).toBe(true)
      expect(fs.existsSync(ctx.compileDir)).toBe(false)
      // the binaries stay, control directories go with their container
      expect(fs.readdirSync(files)).toEqual([
        expect.stringMatching(/^bin-[0-9a-f]+$/),
      ])
    })

    it('removes the control directory when docker cannot remove the container', async ctx => {
      const [projectId, userId] = NAME.split('-')
      await ctx.compile()
      ctx.containers[0].container.remove.mockRejectedValueOnce(
        new Error('docker is busy')
      )
      await ctx.CompileManager.stopCompile(projectId, userId)
      expect(fs.existsSync(ctx.containers[0].control)).toBe(false)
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
        fastCompileReason: 'compiler',
      })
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
      expect(ctx.containers[0].removed).toBe(true)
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
      const result = await ctx.compile()
      expect(ctx.contentOf(result, 'output.pdf')).toContain('normal')
      expect(ctx.contentOf(result, 'output.stdout')).not.toContain('root:')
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
      const result = await ctx.compile()
      other.close()
      expect(ctx.contentOf(result, 'output.pdf')).toContain('normal')
      expect(connections).toBe(0)
      expect(ctx.containers[0].removed).toBe(true)
    })

    it('needs the right greeting', async ctx => {
      ctx.hello = 'HTTP/1.1 400 Bad Request'
      const result = await ctx.compile()
      expect(ctx.contentOf(result, 'output.pdf')).toContain('normal')
    })
  })

  describe('container options', () => {
    it('are those of a normal compile, except for its own limits', async ctx => {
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
        ['/fcp/fcp', 'serve', '/fcp-control', '/compile'],
        'texlive:2024.1',
        { [ctx.compileDir]: '/compile' },
        5000,
        { OVERLEAF_PROJECT_ID: NAME.slice(0, 24) },
        'priority'
      )
      expect(options.name).toMatch(/^fast-compile-/)
      expect(options).toEqual({
        ...normal,
        name: options.name,
        HostConfig: {
          ...normal.HostConfig,
          AutoRemove: true,
          Binds: [
            `${ctx.compileDir}:/compile:rw`,
            expect.stringMatching(/\/\.fcp\/bin-[0-9a-f]+:\/fcp:ro$/),
            `${control}:/fcp-control:rw`,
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
      'a compile group': [768, 768 * MB],
      'no limit': [undefined, undefined],
    }
    for (const [name, [megabytes, bytes]] of Object.entries(MEMORY)) {
      it(`have the memory of a normal compile with ${name}`, async ctx => {
        setMemory(ctx, megabytes)
        await ctx.compile()
        await ctx.compile({ fastCompile: undefined })
        const [, command, dir, image, timeout, env, group, cwd] =
          ctx.normalRun.mock.calls[0]
        const normal = ctx.DockerRunner._getContainerOptions(
          command,
          image,
          { [dir]: '/compile' },
          timeout,
          env,
          group,
          cwd
        ).HostConfig
        const { Memory, MemorySwap } = ctx.containers[0].options.HostConfig
        expect(Memory).toBe(bytes)
        expect(MemorySwap).toBe(bytes)
        expect([normal.Memory, normal.MemorySwap]).toEqual([bytes, bytes])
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

    for (const [name, extra] of Object.entries({
      'a whole document': { fastCompile: undefined },
      'a version from history': {
        fastCompile: undefined,
        isCompileFromHistory: true,
      },
    })) {
      it(`${name} removes the container before files change`, async ctx => {
        await ctx.compile()
        const file = Path.join(ctx.compileDir, 'main.tex')
        const { container } = ctx.containers[0]
        const { remove } = container
        let atRemove
        container.remove = vi.fn(async () => {
          atRemove ??= fs.readFileSync(file, 'utf8')
          await remove()
        })
        ctx.text = 'edited'
        // the history service is not there: only the order counts
        await ctx.compile(extra).catch(() => {})
        expect(atRemove).toBe('\\documentclass{article}')
        expect(ctx.containers).toHaveLength(1)
        expect(ctx.containers[0].removed).toBe(true)
        if (!extra.isCompileFromHistory) {
          expect(ctx.normalRun).toHaveBeenCalledOnce()
          expect(ctx.reasons()).toEqual([])
        }
      })
    }

    it('does nothing without fastCompile', async ctx => {
      const run = async enabled => {
        ctx.Settings.enableFastCompile = enabled
        ctx.normalRun.mockClear()
        await ctx.compile({ fastCompile: undefined })
        return ctx.normalRun.mock.calls[0].filter(a => typeof a !== 'function')
      }
      expect(await run(true)).toEqual(await run(undefined))
      expect(ctx.normalRun.mock.calls[0][1]).not.toContain('-e')
      expect(ctx.containers).toEqual([])
      expect(fs.existsSync(Path.join(ctx.root, 'compiles/.fcp'))).toBe(false)
    })
  })

  it('is off by default', () => {
    const load = env => {
      const script = `const s = require('./config/settings.defaults.cjs')
        console.log(JSON.stringify([s.enableFastCompile, s.fastCompileMemoryLimit]))`
      const options = {
        cwd: Path.join(import.meta.dirname, '../../..'),
        env: { ...process.env, FAST_COMPILE_ENABLED: '', ...env },
      }
      return JSON.parse(execFileSync(process.execPath, ['-e', script], options))
    }
    expect(load({})).toEqual([false, 2048 * MB])
    expect(load({ FAST_COMPILE_ENABLED: 'true' })).toEqual([true, 2048 * MB])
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
      ctx.removed = (i = 0) => Boolean(ctx.containers[i].removed)
      ctx.other = { project_id: '3'.repeat(24), user_id: undefined }
    })

    it('keeps the container for 5 minutes after each compile', async ctx => {
      const almost = 299_000
      await ctx.compile()
      expect(await ctx.after(almost, ctx.removed)).toBe(false)
      await ctx.compile()
      expect(await ctx.after(almost, ctx.removed)).toBe(false)
      await ctx.pages(1)
      expect(await ctx.after(almost, ctx.removed)).toBe(false)
      expect(await ctx.after(1000, ctx.removed)).toBe(true)
      expect(ctx.containers).toHaveLength(1)
    })

    it('keeps all saved pages in memory until the end without swap', async ctx => {
      await ctx.compile()
      await ctx.after(299_000)
      expect(ctx.verbs()).toEqual(['full'])
      expect(ctx.removed()).toBe(false)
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
        ctx.Settings.fastCompileMemoryLimit = 100 * MB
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
        expect(ctx.removed()).toBe(false)
      })

      it('removes the container when the limit cannot be raised again', async ctx => {
        ctx.update = () => {
          throw new Error('no')
        }
        await ctx.compile()
        await until(() => ctx.removed())
        const result = await ctx.compile()
        expect(ctx.contentOf(result, 'output.pdf')).toContain('full')
      })

      for (const [name, change] of Object.entries({
        'with too little free swap': ctx =>
          (ctx.swaps = 'x\n/s file 900000 700000 -2\n'),
        'when the host does not swap': ctx => (ctx.swappiness = '0\n'),
        'without a memory limit': ctx => setMemory(ctx, undefined),
        'when the admin has ruled it out': ctx =>
          (ctx.Settings.clsi.docker.compileGroupConfig.priority[
            'HostConfig.MemorySwappiness'
          ] = 0),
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

    it('drops the pages of the project that is idle for longest over the limit', async ctx => {
      ctx.Settings.fastCompileMemoryLimit = 100 * MB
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

    it('removes a project that still needs much after the drop', async ctx => {
      ctx.Settings.fastCompileMemoryLimit = 1000 * MB
      ctx.answers.status = ({ reply, server }) => {
        const size = server === ctx.containers[0] ? 900_000 : 200
        reply(`status\tpdflatex\t0,1\t${size * 1024}\tok`)
      }
      await ctx.compile()
      await ctx.after(1000)
      expect(ctx.removed(0)).toBe(true)
      await ctx.compile(ctx.other)
      await ctx.after(1000)
      expect(ctx.removed(1)).toBe(false)
      expect(ctx.normalRun).not.toHaveBeenCalled()
    })

    it('believes no more than the memory of the container', async ctx => {
      setMemory(ctx, 512)
      ctx.answers.status = ({ reply }) =>
        reply('status\tpdflatex\t0,1\t999999999\tok')
      await ctx.compile()
      await ctx.after(1000)
      expect(ctx.verbs()).toEqual(['full'])
      expect(ctx.removed()).toBe(false)
    })

    it('makes room by removing the container that is idle for longest', async ctx => {
      ctx.Settings.fastCompileMemoryLimit = 128 * MB // two containers
      for (const n of [3, 4, 5]) {
        await ctx.compile({ project_id: `${n}`.repeat(24) })
        await ctx.after(1000)
      }
      expect(ctx.containers.map(c => Boolean(c.removed))).toEqual([
        true,
        false,
        false,
      ])
      expect(ctx.normalRun).not.toHaveBeenCalled()
    })

    it('ends a move to swap before it drops pages', async ctx => {
      ctx.swaps += '/dev/sda2 partition 8000000 0 -2\n'
      ctx.Settings.fastCompileMemoryLimit = 700 * MB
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

    it('starts no container over the limit while all others are busy', async ctx => {
      ctx.Settings.fastCompileMemoryLimit = 100 * MB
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
      expect(ctx.containers).toHaveLength(1)
      expect(ctx.normalRun).toHaveBeenCalledOnce()
      expect(ctx.reasons()[0]).toBe('memory limit for all projects')
    })

    it('ends with a timeout when a normal compile would not have its full time', async ctx => {
      await ctx.compile()
      ctx.answers.finish = () => {}
      const run = failure(ctx.compile({ timeout: 400_000 }))
      await until(() => ctx.verbs().includes('finish'))
      await ctx.after(400_000)
      expect((await run).timedout).toBe(true)
      expect(fs.existsSync(Path.join(ctx.compileDir, 'main.tex'))).toBe(true)
      expect(ctx.normalRun).not.toHaveBeenCalled()
    })

    it('gives up on a page and on a silent supervisor', async ctx => {
      await ctx.compile()
      ctx.answers.page = () => {}
      const page = ctx.pages(1)
      await until(() => ctx.verbs().includes('page'))
      await ctx.after(25_000)
      expect(await page).toEqual({ status: 'page-unavailable' })
      expect(ctx.removed()).toBe(true)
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
      expect(ctx.removed(1)).toBe(true)
      expect(ctx.containers).toHaveLength(3)
    })
  })
})
