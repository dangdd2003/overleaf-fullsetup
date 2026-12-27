import fs from 'node:fs'
import net from 'node:net'
import Path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { promisify } from 'node:util'
import Settings from '@overleaf/settings'
import logger from '@overleaf/logger'
import CommandRunner from './CommandRunner.js'
import Errors from './Errors.js'
import * as AutoPullManager from './AutoPullManager.js'

// Each project of a user has one TeX Live container, and all of TeX runs in it:
// compiles, the pages of Current page mode, jumps in the PDF and word counts.
// Its main process is the supervisor of server-ce/texlive/compiler-init, which is
// part of the TeX Live images. It ends what a compile leaves behind, and holds
// the saved pages of the last run. The container stays between compiles, stops
// when idle and goes when idle for longer.
//
// Everything that comes out of the container is untrusted: its user can write
// the control directory.

const MB = 1024 * 1024
const ENGINES = ['pdflatex', 'xelatex', 'lualatex']
const FIRST_TEX_LIVE = 2022
// Inside compilesDir, which maps to a host path whenever compiles work
const FILES_DIR = '.compiler-init'
const ENGINE_LAUNCHER = '/compiler-init/compiler-init engine '
// For the engine of PhiTeX, which stays between compiles
const PHITEX_KEEP = '/tmp/compiler-init/keep'
// The output directory of the project in the container, with all its builds
const OUTPUT_DIR = '/output'

const DOCKER_TIMEOUT_MS = 60 * 1000
const UPDATE_TIMEOUT_MS = 10 * 1000 // a new request may wait for it
const START_TIMEOUT_MS = 10 * 1000
const ANSWER_TIMEOUT_MS = 15 * 1000
const PAGE_TIMEOUT_MS = 25 * 1000 // the supervisor gives up after 20 s
const UNLIMITED_TIMEOUT_MS = 60 * 60 * 1000 // as in DockerRunner
const MAX_REQUEST_MS = 10 * 60 * 1000 // app.js ends requests after 10.5 min
// Without a compile, PDF jump or word count
const IDLE_STOP_MS = 30 * 60 * 1000
const IDLE_REMOVE_MS = 60 * 60 * 1000
const LIFETIME_MS = 10 * 60 * 1000 // of saved pages
// After a failure save no pages for a while, or each compile would run twice
const RETRY_AFTER_MS = 10 * 60 * 1000

// The kernel kills processes when it cannot get below the limit. Page tables
// and kernel stacks cannot be swapped: of up to 7 processes with all pages
// mapped they are 7/512 of the saved pages. So 1/32 of these, plus this much
// for the supervisor and what the kernel keeps for a container.
const SWAP_LIMIT = 64 * MB
const SWAP_STEP = 64 * MB
// After `drop`. All saved pages of a long document need about that much, so more
// is not from us.
const MAX_DROPPED_MEMORY = 256 * MB
const CONTAINER_MEMORY = 16 * MB // without pages, to limit those that run idle
const CPU_SECONDS = 2 * 60 * 60 // the supervisor adds up over its life

const MAX_LINE = 4096
const MAX_PAGE_BYTES = 32 * MB
const MAX_OUTPUT_BYTES = 16 * MB
const MAX_HELPER_OUTPUT_BYTES = 2 * MB
const MAX_COMMAND_BYTES = 32 * 1024

const ANSWERS = {
  'compiler-init': /^compiler-init\t(1)$/,
  exit: /^exit\t(\d{1,3})$/,
  page: /^page\t(\d{1,6})\t\d{1,9}$/,
  done: /^done\t([01])\t\d{1,9}$/,
  normal: /^normal\t(.*)$/,
  ok: /^ok$/,
  status: /^status\t[a-z-]{1,16}\t[\d,-]+\t(\d{1,9})\t(.*)$/,
}

const containers = new Map() // compile name -> TexLiveContainer
const failed = new Map() // compile name -> time from which to try again
const oldImages = new Set() // no year in the name, and the log shows an old one
// image without compiler-init -> time from which to look again
const plainImages = new Map()
let filesDir // promise: the directory for control directories is there

function log(compileName, reason) {
  logger.info({ compileName, reason }, 'no saved pages used')
}

function newError(message, props) {
  return Object.assign(new Error(message), props)
}

async function withDeadline(ms, message, promise, props) {
  let timer
  const deadline = new Promise((resolve, reject) => {
    timer = setTimeout(() => reject(newError(message, props)), ms)
  })
  try {
    return await Promise.race([promise, deadline])
  } finally {
    clearTimeout(timer)
  }
}

/** Reads a plain file, never through a symlink. Larger files lose the middle. */
async function readUntrusted(path, maxBytes, cut = false) {
  const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = fs.constants
  const handle = await fs.promises.open(
    path,
    O_RDONLY | O_NOFOLLOW | O_NONBLOCK
  )
  try {
    const stat = await handle.stat()
    if (!stat.isFile()) throw new Error('not a plain file')
    if (stat.size > maxBytes && !cut) throw new Error('file is too large')
    const read = async (length, position) => {
      const { buffer, bytesRead } = await handle.read(
        Buffer.alloc(length),
        0,
        length,
        position
      )
      return buffer.subarray(0, bytesRead)
    }
    if (stat.size <= maxBytes) return await read(stat.size, 0)
    return Buffer.concat([
      await read(maxBytes / 2, 0),
      Buffer.from('\n[... output omitted ...]\n'),
      await read(maxBytes / 2, stat.size - maxBytes / 2),
    ])
  } finally {
    await handle.close()
  }
}

/** The one connection to the supervisor. */
class Supervisor {
  constructor(socket, onClose) {
    this.socket = socket
    this.onClose = onClose
    this.buffer = ''
    this.job = null // command that does work
    this.queue = [] // commands that are answered at once, in order
    socket.setEncoding('latin1')
    socket.on('data', data => this._read(data))
    socket.on('error', () => this.close('connection failed'))
    socket.on('close', () => this.close('the supervisor is gone'))
  }

  /** `full`, `page` or `finish` */
  work(command, answers, timeoutMs) {
    return withDeadline(
      timeoutMs,
      `no answer to ${command[0]}`,
      new Promise((resolve, reject) => {
        this.job = { answers, resolve, reject }
        this._send(command)
      }),
      { timedout: true }
    )
  }

  ask(command, answer) {
    return withDeadline(
      ANSWER_TIMEOUT_MS,
      `no answer to ${command}`,
      new Promise((resolve, reject) => {
        this.queue.push({ answers: [answer], resolve, reject })
        if (command !== 'connect') this._send([command])
        else if (this.closed) this.close()
      })
    )
  }

  /** Stops the work in progress. It fails when it had not just finished. */
  async cancel(error = newError('superseded', { superseded: true })) {
    await this.ask('cancel', 'ok')
    this.job?.reject(error)
    this.job = null
  }

  close(reason, props) {
    this.closed ??= newError(reason, props)
    this.socket.destroy()
    for (const waiting of [this.job, ...this.queue]) {
      waiting?.reject(this.closed)
    }
    this.job = null
    this.queue = []
    this.onClose()
  }

  _send(command) {
    if (this.closed) return this.close()
    this.socket.write(command.join('\t') + '\n')
  }

  _read(data) {
    if (this.closed) return
    this.buffer += data
    const lines = this.buffer.split('\n')
    this.buffer = lines.pop()
    for (const line of [...lines, this.buffer]) {
      if (line.length > MAX_LINE) return this.close('answer is too long')
    }
    for (const line of lines) {
      const verb = line.split('\t', 1)[0]
      const match = Object.hasOwn(ANSWERS, verb) && line.match(ANSWERS[verb])
      const waiting =
        match && [this.job, this.queue[0]].find(w => w?.answers.includes(verb))
      if (!waiting) return this.close('unexpected answer')
      if (waiting === this.job) this.job = null
      else this.queue.shift()
      waiting.resolve({ verb, fields: match.slice(1) })
    }
  }
}

/** Has the methods of a CommandRunner that LatexRunner uses. */
class TexLiveContainer {
  constructor(compileName, { name, controlDir, canSwap, options, dirs }) {
    this.compileName = compileName
    this.name = name // has the options in it
    this.controlDir = controlDir
    this.canSwap = canSwap
    this.options = options
    this.dirs = dirs // that are mounted
    this.memory = options.HostConfig.Memory
    this.lastUsed = Date.now()
    this.supervisor = null // while the container runs
    this.busy = false
    this.helpers = 0 // running PDF jumps and word counts
    this.savePages = false
    this.keepsEngine = false // of PhiTeX, in place of saved pages
    this.usage = 0 // bytes of the saved pages in RAM
    this.moveOut = false // to swap, until the next request
    this.transition = Promise.resolve() // last change made while idle
  }

  get docker() {
    return CommandRunner._getDocker().getContainer(this.name)
  }

  /** Starts the container, unless it runs. */
  async _ready() {
    this.readying ??= this._makeReady().finally(() => {
      this.readying = null
    })
    await this.readying
    if (this.dead) throw this.dead
  }

  async _makeReady() {
    await this.halting
    if (this.dead) throw this.dead
    // A directory that was removed and made again is not the mounted one
    const identity = await identify(this.dirs)
    if (this.supervisor) {
      if (identity === this.identity && !this.restart) return
      await this._halt('the project has new directories')
    }
    this.restart = false
    this.identity = identity
    try {
      await this._start()
    } catch (err) {
      // e.g. an old container of this name that docker cannot start any more
      if (!err.statusCode || this.dead || err.noCompiler) throw err
      logger.warn(
        { err, compileName: this.compileName },
        'could not start TeX Live container, trying a new one'
      )
      await removeContainer(this.docker)
      await this._start()
    }
  }

  async _start() {
    let info = await this._inspect()
    if (info?.State?.Running) {
      // Not ours: started by an earlier clsi, which has the only connection
      await removeContainer(this.docker)
      info = null
    }
    // Nothing runs that could put something in the way here
    await fs.promises.rm(this.controlDir, { recursive: true, force: true })
    await fs.promises.mkdir(this.controlDir)
    // the user of the container is not the user of clsi
    await fs.promises.chmod(this.controlDir, 0o777)
    if (!info) await this._create()
    if (this.dead) throw this.dead
    try {
      await withDeadline(
        DOCKER_TIMEOUT_MS,
        'docker start timed out',
        this.docker.start()
      )
    } catch (err) {
      if (/\/compiler-init\/compiler-init/.test(err.message)) {
        err.noCompiler = true
        const { Image: image } = this.options
        plainImages.set(image, Date.now() + RETRY_AFTER_MS)
        logger.warn(
          { err, image },
          'TeX Live image without compiler-init: each run gets a container of its own, and Current page mode is off. Pull a newer image'
        )
      }
      throw err
    }
    // The path of a socket has at most 107 bytes, so take a short one to it
    const { O_RDONLY, O_DIRECTORY } = fs.constants
    const dir = await fs.promises.open(this.controlDir, O_RDONLY | O_DIRECTORY)
    try {
      await this._connect(`/proc/self/fd/${dir.fd}/sock`)
    } finally {
      await dir.close()
    }
    if (this.dead) throw this.dead
  }

  async _inspect() {
    try {
      return await withDeadline(
        DOCKER_TIMEOUT_MS,
        'docker inspect timed out',
        this.docker.inspect()
      )
    } catch (err) {
      if (err.statusCode === 404) return null
      throw err
    }
  }

  async _create() {
    const create = () =>
      withDeadline(
        DOCKER_TIMEOUT_MS,
        'docker create timed out',
        CommandRunner._getDocker().createContainer(this.options)
      )
    try {
      await create()
    } catch (err) {
      if (
        err.statusCode !== 404 ||
        !err.message?.includes('No such image') ||
        !Settings.clsi.docker.autoPullImages
      ) {
        throw err
      }
      const { Image: image } = this.options
      logger.info({ image }, '[AutoPull] Image not found locally. Pulling...')
      // Takes minutes, so a stop request does not wait for it
      const stopped = new Promise((resolve, reject) => {
        this.onKill = reject
      })
      try {
        await Promise.race([AutoPullManager.pullImage(image), stopped])
      } finally {
        this.onKill = null
      }
      await create()
    }
  }

  // Only the supervisor has run in the container so far. After the first `full`
  // the socket could be a symlink to another one, so there is no reconnect.
  async _connect(socketPath) {
    const giveUpAt = Date.now() + START_TIMEOUT_MS
    for (;;) {
      try {
        if (this.dead) throw this.dead
        const stat = await fs.promises.lstat(socketPath)
        if (!stat.isSocket()) throw new Error('the socket is not a socket')
        const socket = net.connect(socketPath)
        await new Promise((resolve, reject) => {
          socket.once('connect', resolve)
          socket.once('error', reject)
        })
        const supervisor = new Supervisor(socket, () => {
          if (this.supervisor === supervisor && !this.dead) {
            destroy(this.compileName, 'the supervisor is gone')
          }
        })
        this.supervisor = supervisor
        break
      } catch (err) {
        const notReady = err.code === 'ENOENT' || err.code === 'ECONNREFUSED'
        if (!notReady || Date.now() > giveUpAt) throw err
        await sleep(20)
      }
    }
    await this.supervisor.ask('connect', 'compiler-init')
  }

  /** Stops the container. It can start again, without the saved pages. */
  _halt(reason) {
    const { supervisor } = this
    this.supervisor = null
    this._forgetPages()
    logger.debug(
      { compileName: this.compileName, reason },
      'stopping container'
    )
    // the supervisor ends with its connection, and the container with it
    supervisor?.close(reason)
    this.halting = withDeadline(
      DOCKER_TIMEOUT_MS,
      'docker stop timed out',
      this.docker.stop({ t: 1 })
    )
      .catch(async err => {
        if (err.statusCode === 304 || err.statusCode === 404) return
        logger.warn({ err, compileName: this.compileName }, 'could not stop')
        await removeContainer(this.docker)
      })
      .catch(err => destroy(this.compileName, err.message))
      .finally(() => {
        this.halting = null
      })
    return this.halting
  }

  _forgetPages() {
    this.finishKey = null
    this.buildId = null
    this.usage = 0
    this.dropped = false
  }

  latexmkOptions(compiler) {
    return this.savePages && !this.keepsEngine
      ? ['-e', engineCode(compiler)]
      : []
  }

  run(
    compileName,
    command,
    directory,
    image,
    timeout,
    env,
    compileGroup,
    cwd,
    callback
  ) {
    this.killed = null
    this._run(command, directory, timeout, env).then(
      output => setImmediate(callback, null, output),
      err => setImmediate(callback, err)
    )
    return this
  }

  /** Ends the compile or page run. The container stays. */
  kill(id, callback) {
    this.killed = newError('terminated', { terminated: true })
    this.onKill?.(this.killed)
    const cancelled = this.supervisor
      ? this.supervisor.cancel(this.killed)
      : Promise.resolve()
    cancelled
      .catch(err =>
        destroy(this.compileName, err.message, { terminated: true })
      )
      .then(() => callback())
  }

  async _run(command, directory, timeout, env) {
    const timeoutMs = timeout === -1 ? UNLIMITED_TIMEOUT_MS : timeout
    const { savePages } = this
    try {
      await this._begin(directory)
      if (savePages && this.finishKey && this.finishKey === this.requestKey) {
        const output = await this._tryFinish(directory, timeout, timeoutMs)
        if (output) return output
        if (this.superseded) {
          throw newError('superseded', { superseded: true })
        }
        if (this.killed) throw this.killed
        // latexmk gets all of its time, whatever came before
        this.onLatexStart?.()
      }
      return await this._full(command, directory, timeoutMs, env)
    } catch (err) {
      const isRequest = err instanceof Errors.InvalidParameter
      if (err.superseded || err.terminated || isRequest) throw err
      if (err.timedout && this.supervisor && !this.supervisor.closed) {
        await this._cancel()
        throw err
      }
      await destroy(this.compileName, err.message)
      if (savePages && !err.noCompiler) {
        failed.set(this.compileName, Date.now() + RETRY_AFTER_MS)
        err.retryWithoutPages = true
      }
      throw err
    } finally {
      this._end()
    }
  }

  async _cancel() {
    try {
      await this.supervisor.cancel()
    } catch (err) {
      await destroy(this.compileName, err.message)
    }
  }

  /** Completes the document from a saved page. Null: latexmk has to run. */
  async _tryFinish(directory, timeout, timeoutMs) {
    this.finishing = true
    try {
      return await this._finish(directory, timeoutMs)
    } catch (err) {
      // the files in the project are complete, unlike after a killed latexmk
      err.keepProject = true
      if (!err.timedout) throw err
      // is there time for latexmk?
      if (timeout !== -1 && 2 * timeout > MAX_REQUEST_MS) throw err
      this._logNormal(err.message)
      await this._cancel()
      if (this.dead) throw this.dead
      return null
    } finally {
      this.finishing = false
    }
  }

  async _finish(directory, timeoutMs) {
    const { verb, fields } = await this.supervisor.work(
      ['finish'],
      ['done', 'normal'],
      timeoutMs
    )
    if (verb === 'normal') {
      await this._checkMemory()
      this._logNormal(fields[0])
      return null
    }
    if (fields[0] === '1') return null // latexmk has to run
    // of the last latexmk run
    await fs.promises.rm(Path.join(directory, 'output.chktex'), {
      force: true,
    })
    const texLog = await readUntrusted(
      Path.join(directory, 'output.log'),
      MAX_OUTPUT_BYTES,
      true
    )
    const errors = /^(! |[^\s:]+:\d+: )/m.test(texLog.toString('latin1'))
    // in the words of latexmk, from which LatexRunner takes its counters
    return {
      stdout:
        `Run number 1 of rule '${this.compiler}' (from a saved page)\n` +
        (errors ? 'Latexmk: Errors in the log file\n' : ''),
      stderr: '',
      exitCode: 0,
    }
  }

  async _full(command, directory, timeoutMs, env) {
    this.finishKey = null
    const keep = this.savePages && this.keepsEngine
    if (keep) env = { ...env, PHITEX_KEEP }
    // The options of a compile differ, but the container is the same
    const args = [
      'env',
      ...Object.entries(env || {}).map(([key, value]) => `${key}=${value}`),
      ...command.map(arg => arg.replace(/\$COMPILE_DIR/g, '/compile')),
    ]
    const line = args.join('')
    // eslint-disable-next-line no-control-regex
    if (line.length > MAX_COMMAND_BYTES || /[\x00-\x1f]/.test(line)) {
      throw new Errors.InvalidParameter('characters in the command')
    }
    const { fields } = await this.supervisor.work(
      [keep ? 'keep' : 'full', ...args],
      ['exit'],
      timeoutMs
    )
    const [stdout, stderr] = await Promise.all(
      ['stdout', 'stderr'].map(async name => {
        const path = Path.join(this.controlDir, name)
        const content = await readUntrusted(path, MAX_OUTPUT_BYTES, true)
        return content.toString('utf8')
      })
    )
    const exitCode = parseInt(fields[0], 10)
    const output = {
      // LatexMetrics expects the name of the engine first
      stdout: stdout.replaceAll(ENGINE_LAUNCHER, ''),
      stderr,
      exitCode,
    }
    if (exitCode !== 0) {
      await this._checkMemory()
      if (this.savePages && (exitCode === 137 || /\bKilled\b/.test(stderr))) {
        throw new Error('a program was killed')
      }
    }
    if (!this.savePages || keep) return output
    if (await this._isOldImage(directory)) oldImages.add(this.options.Image)
    else this.finishKey = this.requestKey
    return output
  }

  // Docker does not say when it was, so the container goes after this. Saved
  // pages count towards the limit: a compile without them may still fit.
  async _checkMemory() {
    const info = await this._inspect()
    if (info?.State?.OOMKilled) {
      throw newError('container killed: out of memory', { oomKilled: true })
    }
  }

  async _isOldImage(directory) {
    if (yearOf(this.options.Image)) return false
    try {
      const path = Path.join(directory, 'output.log')
      const start = await readUntrusted(path, MAX_OUTPUT_BYTES, true)
      const year = start
        .subarray(0, 1024)
        .toString('latin1')
        .match(/\(TeX Live (\d{4})/)?.[1]
      return year != null && year < FIRST_TEX_LIVE
    } catch (err) {
      return false
    }
  }

  async makePages(directory, { from, to }, isSuperseded) {
    const pages = []
    this.killed = null
    try {
      await this._begin(directory)
      for (let n = from; n <= to; n++) {
        if (isSuperseded()) {
          throw newError('superseded', { superseded: true })
        }
        const { verb, fields } = await this.supervisor.work(
          ['page', n],
          ['page', 'done', 'normal'],
          PAGE_TIMEOUT_MS
        )
        if (verb === 'normal') {
          await this._checkMemory()
          throw newError(fields[0], { normal: true })
        }
        if (verb === 'done') break
        if (fields[0] !== String(n)) throw new Error('unexpected page')
        const pdf = await readUntrusted(
          Path.join(this.controlDir, 'page.pdf'),
          MAX_PAGE_BYTES
        )
        if (pdf.subarray(0, 5).toString('latin1') !== '%PDF-') {
          throw new Error('the page is not a PDF')
        }
        pages.push(pdf)
      }
      // of the last page, with all pages before it. The pages do without it.
      const synctex = await readUntrusted(
        Path.join(this.controlDir, 'page.synctex.gz'),
        MAX_PAGE_BYTES
      ).catch(() => null)
      return { pages, synctex }
    } catch (err) {
      if (!err.superseded && !err.normal && !err.terminated) {
        await destroy(this.compileName, err.message)
      }
      throw err
    } finally {
      this._end()
    }
  }

  /** Runs a short command next to a compile, e.g. synctex. */
  async exec(command, timeoutMs) {
    this.helpers++
    try {
      // a compile in progress has the right directories
      if (!this.busy || !this.supervisor) await this._ready()
      const seconds = Math.ceil(timeoutMs / 1000)
      const exec = await withDeadline(
        DOCKER_TIMEOUT_MS,
        'docker exec timed out',
        this.docker.exec({
          Cmd: ['timeout', '-s', 'KILL', String(seconds), ...command],
          AttachStdout: true,
          AttachStderr: true,
        })
      )
      const stream = await withDeadline(
        DOCKER_TIMEOUT_MS,
        'docker exec timed out',
        exec.start({})
      )
      const output = await withDeadline(
        timeoutMs + DOCKER_TIMEOUT_MS,
        `${command[0]} timed out`,
        collect(stream),
        { timedout: true }
      ).finally(() => stream.destroy())
      const { ExitCode: exitCode } = await exec.inspect()
      if (exitCode === 137) {
        throw newError(`${command[0]} timed out`, { timedout: true })
      }
      return { ...output, exitCode }
    } finally {
      this.helpers--
      if (!this.busy) this.touch()
    }
  }

  async _begin(directory) {
    this.busy = true
    this.moveOut = false
    this._clearTimers()
    await this.transition
    if (this.dead) throw this.dead
    this.dropped = false
    await CommandRunner.promises.makeWritable(directory)
    await this._ready()
    if (this.killed) throw this.killed
  }

  _end() {
    this.busy = false
    this.touch()
    if (this.dead || !this.supervisor || !this.savePages) return
    clearTimeout(this.pagesTimer)
    this.pagesTimer = setTimeout(() => this.release(), LIFETIME_MS)
    this.pagesTimer.unref()
    this.moveOut = true
    this._change(async () => {
      const reason = await this._measure()
      if (reason !== 'ok') this._logNormal(reason)
      await this._swapOut()
    }).then(enforceLimit)
  }

  _clearTimers() {
    clearTimeout(this.pagesTimer)
    clearTimeout(this.stopTimer)
    clearTimeout(this.removeTimer)
  }

  /** Restarts the time after which an idle container stops and goes. */
  touch() {
    clearTimeout(this.stopTimer)
    clearTimeout(this.removeTimer)
    this.lastUsed = Date.now()
    if (this.dead) return
    // A compile or helper that is running calls this again when it ends
    this.stopTimer = setTimeout(() => {
      if (this.isIdle() && this.supervisor) this._halt('idle')
    }, IDLE_STOP_MS)
    this.removeTimer = setTimeout(() => {
      if (this.isIdle()) destroy(this.compileName, 'idle')
    }, IDLE_REMOVE_MS)
    this.stopTimer.unref()
    this.removeTimer.unref()
  }

  isIdle() {
    return !this.busy && this.helpers === 0 && !this.readying
  }

  /** Ends the processes that hold saved pages, to free their memory. */
  release() {
    this.moveOut = false
    return this._change(async () => {
      if (this.busy || this.dead || !this.supervisor) return
      await this.supervisor.ask('free', 'ok')
      this._forgetPages()
    })
  }

  async _measure() {
    const { fields } = await this.supervisor.ask('status', 'status')
    this.usage = Math.min(
      parseInt(fields[0], 10) * 1024,
      this.memory || Infinity
    )
    return fields[1]
  }

  _logNormal(reason) {
    // eslint-disable-next-line no-control-regex
    log(this.compileName, reason.replace(/[^\x20-\x7e]/g, '?').slice(0, 300))
  }

  _change(change) {
    const { supervisor } = this
    this.transition = this.transition.then(change).catch(async err => {
      // it may have stopped in the meantime
      if (this.supervisor === supervisor) {
        await destroy(this.compileName, err.message)
      }
    })
    return this.transition
  }

  // Lowering the limit makes the kernel write the saved pages to swap, where
  // they stay when it is raised again. The steps let a new request in early.
  async _swapOut() {
    if (!this.canSwap || (await freeSwap()) < 2 * this.usage) return
    const lowest = SWAP_LIMIT + Math.ceil(this.usage / 32)
    let limit = Math.min(this.memory, this.usage + lowest)
    if (limit <= lowest) return
    try {
      while (this.moveOut && !this.dead && limit > lowest) {
        limit = Math.max(limit - SWAP_STEP, lowest)
        await this._setMemory(limit)
      }
    } catch (err) {
      logger.warn({ err, compileName: this.compileName }, 'could not swap')
    }
    if (this.dead) return
    await this._setMemory(this.memory)
    if (this.moveOut) await this._measure()
  }

  drop() {
    this.moveOut = false
    return this._change(async () => {
      if (!this.busy && !this.dead && this.supervisor) await this._drop()
    })
  }

  async _drop() {
    await this.supervisor.ask('drop', 'ok')
    this.dropped = true
    await this._measure()
    if (this.usage > MAX_DROPPED_MEMORY) {
      throw new Error('uses memory after its saved pages are gone')
    }
  }

  async _setMemory(bytes) {
    await withDeadline(
      UPDATE_TIMEOUT_MS,
      'docker update timed out',
      // MemorySwap includes Memory: at the full limit there is no swap
      this.docker.update({ Memory: bytes, MemorySwap: this.memory })
    )
  }

  /** Removes the container. */
  async stop(reason, props) {
    this.dead = newError(reason, props)
    this._clearTimers()
    this.onKill?.(this.dead)
    this.supervisor?.close(reason, props)
    this.supervisor = null
    this._forgetPages()
    try {
      await withDeadline(
        DOCKER_TIMEOUT_MS,
        'docker remove timed out',
        removeContainer(this.docker)
      )
    } catch (err) {
      logger.warn(
        { err, compileName: this.compileName },
        'could not remove TeX Live container'
      )
    }
    await fs.promises
      .rm(this.controlDir, { recursive: true, force: true })
      .catch(err =>
        logger.warn(
          { err, compileName: this.compileName },
          'could not remove files of TeX Live container'
        )
      )
  }
}

/** Resolves when the container is gone. */
async function removeContainer(container) {
  try {
    await container.remove({ force: true, v: true })
  } catch (err) {
    // 409: docker is removing it already
    if (err.statusCode !== 404 && err.statusCode !== 409) throw err
  }
  for (let i = 0; i < 100; i++) {
    try {
      await container.inspect()
    } catch (err) {
      if (err.statusCode === 404) return
      throw err
    }
    await sleep(100)
  }
  throw new Error('container is still there')
}

/** Changes when a directory was removed, even if there is a new one. */
async function identify(dirs) {
  const ids = await Promise.all(
    dirs.map(async dir => {
      const stat = await fs.promises.stat(dir, { bigint: true })
      return `${stat.dev}:${stat.ino}:${stat.birthtimeNs}`
    })
  )
  return ids.join()
}

/** Output of `docker exec`. Drops what is too much. */
function collect(stream) {
  const chunks = { stdout: [], stderr: [] }
  let size = 0
  const keep = name => ({
    write(chunk) {
      size += chunk.length
      if (size <= MAX_HELPER_OUTPUT_BYTES) chunks[name].push(chunk)
    },
  })
  const { modem } = CommandRunner._getDocker()
  modem.demuxStream(stream, keep('stdout'), keep('stderr'))
  return new Promise((resolve, reject) => {
    stream.on('error', reject)
    stream.on('close', () => reject(new Error('docker exec was cut off')))
    stream.on('end', () =>
      resolve({
        stdout: Buffer.concat(chunks.stdout).toString('utf8'),
        stderr: Buffer.concat(chunks.stderr).toString('utf8'),
      })
    )
  })
}

// Puts our engine launcher in front of the engine that the image or the project
// has set. A project with commands of its own around the engine keeps the
// stock engine, which then leaves no saved pages.
function engineCode(compiler) {
  return (
    "my $rc = ''; " +
    'for my $f (grep { -f $_ } qw(latexmkrc .latexmkrc)) ' +
    '{ local $/; if (open(my $h, q{<}, $f)) { $rc .= <$h> // q{}; close($h) } } ' +
    `$${compiler} =~ s{^\\s*(?=${compiler}\\s[^;&|<>\`\\n\\$]*$)}{${ENGINE_LAUNCHER}} ` +
    'unless $rc =~ /\\b(?:END|do|require|exec|fork)\\b|hook|(?:success|warning|failure|compiling)_cmd|(?:dvi|postscript)_mode/;'
  )
}

function yearOf(image) {
  const year = image?.match(/:[^/]*?\b(20\d\d)\b[^/]*$/)?.[1]
  return year && parseInt(year, 10)
}

async function freeSwap() {
  try {
    const swappiness = await fs.promises.readFile(
      '/proc/sys/vm/swappiness',
      'utf8'
    )
    if (swappiness.trim() === '0') return 0
    const lines = (await fs.promises.readFile('/proc/swaps', 'utf8'))
      .trim()
      .split('\n')
      .slice(1)
    return lines.reduce((sum, line) => {
      const [size, used] = line.trim().split(/\s+/).slice(2)
      return sum + (size - used) * 1024
    }, 0)
  } catch (err) {
    return 0
  }
}

function usedMemory() {
  let sum = 0
  for (const container of containers.values()) sum += container.usage
  return sum
}

/** The one that is idle for longest comes first. */
function idleContainers() {
  return [...containers.values()]
    .filter(c => c.supervisor && c.isIdle())
    .sort((a, b) => a.lastUsed - b.lastUsed)
}

async function enforceLimit() {
  for (const container of idleContainers().filter(c => c.usage && !c.dropped)) {
    if (usedMemory() <= Settings.currentPageCompileMemoryLimit) return
    await container.drop()
  }
}

/** Makes room for one more container, or for more saved pages. */
async function makeRoom(container) {
  const limit = Settings.currentPageCompileMemoryLimit
  const running = [...containers.values()].filter(
    c => c !== container && c.supervisor
  ).length
  const tooMany = running + 1 - Math.floor(limit / CONTAINER_MEMORY)
  if (!container.supervisor && tooMany > 0) {
    const idle = idleContainers().slice(0, tooMany)
    await Promise.all(idle.map(c => c._halt('too many containers')))
  }
  if (!container.savePages) return
  await enforceLimit()
  for (const other of idleContainers()) {
    if (usedMemory() < limit) return
    if (other !== container && other.usage) await other.release()
  }
  if (usedMemory() >= limit) {
    log(container.compileName, 'memory limit for all projects')
    container.savePages = false
  }
}

/** The directory in which each container has a control directory. */
async function createFilesDir() {
  const dir = Path.join(Settings.path.compilesDir, FILES_DIR)
  // left by an earlier process, whose containers ended with it
  await fs.promises
    .rm(dir, { recursive: true, force: true })
    .catch(err => logger.warn({ err, dir }, 'could not remove old files'))
  await fs.promises.mkdir(dir, { recursive: true })
  // finds those containers
  CommandRunner.startContainerMonitor()
  return dir
}

/** What the container looks like. */
async function describe(compileName, request) {
  filesDir ??= createFilesDir().catch(err => {
    filesDir = null
    throw err
  })
  const image = CommandRunner.selectImage(request.imageName)
  if (!image) throw new Errors.InvalidParameter('image not allowed')
  const { toHostDirectory } = CommandRunner.promises
  const compileDir = Path.join(Settings.path.compilesDir, compileName)
  const outputDir = Path.join(Settings.path.outputDir, compileName)
  const volumes = {}
  const dirs = []
  // Not made here: a compile has to see that it is new. A jump in a PDF from
  // the cache does without it.
  if (await exists(compileDir)) {
    volumes[await toHostDirectory(compileDir)] = '/compile'
    dirs.push(compileDir)
  }
  await fs.promises.mkdir(outputDir, { recursive: true })
  volumes[await toHostDirectory(outputDir, 'synctex-output')] =
    `${OUTPUT_DIR}:ro`
  dirs.push(outputDir)
  const options = CommandRunner._getContainerOptions(
    ['/compiler-init/compiler-init', 'serve', '/compiler-control', '/compile'],
    image,
    volumes,
    null, // its CPU limit is for one run
    {}, // each run brings its own
    request.compileGroup
  )
  const { Memory, MemorySwappiness, Ulimits, Binds } = options.HostConfig
  options.HostConfig = {
    ...options.HostConfig,
    // only _swapOut uses swap
    ...(Memory && { MemorySwap: Memory }),
    Ulimits: [
      ...(Ulimits || []).filter(limit => limit.Name !== 'cpu'),
      { Name: 'cpu', Soft: CPU_SECONDS, Hard: CPU_SECONDS + 5 },
    ],
  }
  const fingerprint = CommandRunner._fingerprintContainer(options)
  const controlDir = Path.join(await filesDir, fingerprint.slice(0, 16))
  const hostControlDir = await toHostDirectory(controlDir)
  options.HostConfig.Binds = [
    ...Binds,
    `${hostControlDir}:/compiler-control:rw`,
  ]
  options.name = `sandbox-compiler-${compileName}-${fingerprint}`
  return {
    name: options.name,
    controlDir,
    dirs,
    options,
    // docker cannot take a limit away again
    canSwap: Memory > 0 && MemorySwappiness !== 0,
  }
}

async function exists(path) {
  try {
    await fs.promises.stat(path)
    return true
  } catch (err) {
    if (err.code === 'ENOENT') return false
    throw err
  }
}

/** Saved pages belong to one command. */
function keyOf(request, env) {
  const { rootResourcePath, compiler, flags, stopOnFirstError } = request
  return JSON.stringify([
    rootResourcePath,
    compiler,
    flags,
    Boolean(stopOnFirstError),
    env,
  ])
}

/**
 * Whether the image was found to have no supervisor, such as an older one or
 * one from elsewhere. DockerRunner runs its programs then.
 */
function isPlainImage(imageName) {
  return Date.now() < plainImages.get(CommandRunner.selectImage(imageName))
}

/**
 * Why this request cannot use saved pages, if so. `code` is for the user.
 *
 * @return {{ reason: string, code?: string } | null}
 */
function getRefusal(request) {
  if (!ENGINES.includes(request.compiler)) {
    return { reason: 'compiler', code: 'compiler' }
  }
  const image = request.imageName || Settings.clsi.docker.image
  if (
    yearOf(image) < FIRST_TEX_LIVE ||
    oldImages.has(CommandRunner.selectImage(image)) ||
    isPlainImage(image)
  ) {
    return { reason: 'TeX Live version', code: 'texlive-version' }
  }
  if (request.isCompileFromHistory) return { reason: 'compile from history' }
  if (request.enableCheckpoint) return { reason: 'checkpointing image' }
  if (['error', 'validate'].includes(request.check)) {
    return { reason: 'syntax check first' }
  }
  if (Settings.clsi.strace) return { reason: 'strace' }
  // knitr patches the SyncTeX file after each run
  if (/\.(Rtex|md|Rmd|Rnw)$/.test(request.rootResourcePath)) {
    return { reason: 'main file is not LaTeX' }
  }
  return null
}

/**
 * Stops work in progress before files in the project change.
 *
 * @return {Promise<boolean>} whether there are saved pages
 */
async function prepareSync(compileName, request) {
  const container = containers.get(compileName)
  if (!container) return false
  // the directory of the project is new
  if (request.isInitialCompile) container.restart = true
  container.moveOut = false
  container.touch()
  if (!container.supervisor) return false
  await container._cancel()
  return !container.dead && Boolean(container.finishKey)
}

/** The container with these options. There is no other one for the project. */
async function find(compileName, wanted) {
  for (;;) {
    const container = containers.get(compileName)
    if (!container) break
    if (!container.dead && container.name === wanted.name) return container
    await destroy(compileName, 'other container options')
  }
  const container = new TexLiveContainer(compileName, wanted)
  containers.set(compileName, container)
  return container
}

/** The container for a compile of the whole document. */
async function getContainer(compileName, request, env) {
  const wanted = await describe(compileName, request)
  const container = await find(compileName, wanted)
  container.savePages = false
  container.keepsEngine = request.compiler === 'phitex'
  if (
    container.keepsEngine ||
    (request.currentPageCompile && !getRefusal(request))
  ) {
    if (Date.now() < failed.get(compileName)) {
      log(compileName, 'failed a short time ago')
    } else {
      failed.delete(compileName)
      container.savePages = true
    }
  }
  await makeRoom(container)
  container.compiler = request.compiler
  container.requestKey = keyOf(request, env)
  container.superseded = false
  container.onLatexStart = request.onLatexStart
  return container
}

/** Runs synctex or texcount in the container of the project. */
async function run(compileName, command, imageName, timeoutMs) {
  let container = containers.get(compileName)
  const compileDir = Path.join(Settings.path.compilesDir, compileName)
  const isUsable =
    container &&
    !container.dead &&
    (container.dirs.includes(compileDir) || !(await exists(compileDir)))
  if (!isUsable) {
    container = await find(
      compileName,
      await describe(compileName, { imageName, compileGroup: 'standard' })
    )
    container.savePages = false
    await makeRoom(container)
  }
  return await container.exec(
    command.map(arg => arg.replace(/\$COMPILE_DIR/g, '/compile')),
    timeoutMs
  )
}

/**
 * The PDFs of the pages that exist, the SyncTeX file up to the last of them, if
 * any, and the build of the last full run.
 */
async function makePages(compileName, request, env, compileDir, isSuperseded) {
  const container = containers.get(compileName)
  if (!container?.buildId) throw new Error('no saved pages')
  const wanted = await describe(compileName, request)
  if (
    container.name !== wanted.name ||
    container.finishKey !== keyOf(request, env)
  ) {
    throw new Error('other compile options')
  }
  const { pages, synctex } = await container.makePages(
    compileDir,
    request.currentPages,
    isSuperseded
  )
  if (pages.length === 0) throw new Error('the document ends before the page')
  return { pages, synctex, buildId: container.buildId }
}

/** The build that new pages belong to. */
function setBuild(compileName, buildId) {
  const container = containers.get(compileName)
  if (container) container.buildId = buildId
}

function isFinishing(compileName) {
  return containers.get(compileName)?.finishing === true
}

/** Makes a page or finish run end as superseded. */
function supersede(compileName) {
  const container = containers.get(compileName)
  if (!container) return
  container.superseded = true
  container.supervisor?.cancel().catch(err => {
    destroy(compileName, err.message)
  })
}

/** Ends a compile or page run on request. The container stays. */
async function stop(compileName) {
  const container = containers.get(compileName)
  if (container) await promisify(container.kill.bind(container))(null)
}

/** Resolves when nothing in the container can touch the project any more. */
async function release(compileName) {
  const container = containers.get(compileName)
  if (!container?.supervisor) return
  await container._cancel()
  await container.release()
}

/** Resolves when the container is gone. */
async function destroy(compileName, reason, props) {
  const container = containers.get(compileName)
  if (!container) return
  if (!container.stopped) {
    logger.debug({ compileName, reason }, 'removing TeX Live container')
    container.stopped = container.stop(reason, props).then(() => {
      if (containers.get(compileName) === container) {
        containers.delete(compileName)
      }
    })
  }
  await container.stopped
}

export default {
  FILES_DIR,
  OUTPUT_DIR,
  getRefusal,
  isPlainImage,
  log,
  isFinishing,
  supersede,
  setBuild,
  promises: {
    prepareSync,
    getContainer,
    makePages,
    run,
    stop,
    release,
    destroy,
  },
}
