import crypto from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import Path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import Settings from '@overleaf/settings'
import logger from '@overleaf/logger'
import CommandRunner from './CommandRunner.js'

// Keeps one container per project and user running between compiles. The
// supervisor in it holds saved pages of the last run, see
// fast-compile/README.md. Everything that comes out of the container is
// untrusted: its user can write the control directory and may own the
// supervisor.

const MB = 1024 * 1024
const ENGINES = ['pdflatex', 'xelatex', 'lualatex']
const FIRST_TEX_LIVE = 2022
// Inside compilesDir, which maps to a host path whenever compiles work
const FILES_DIR = '.fcp'
const BIN_SOURCE = Path.join(
  import.meta.dirname,
  '../../fast-compile/bin',
  process.arch === 'x64' ? 'amd64' : process.arch
)
const ENGINE_LAUNCHER = '/fcp/fcp engine '
const MAX_SOCKET_PATH = 107

const DOCKER_TIMEOUT_MS = 60 * 1000
const UPDATE_TIMEOUT_MS = 10 * 1000 // a new request may wait for it
const START_TIMEOUT_MS = 10 * 1000
const ANSWER_TIMEOUT_MS = 15 * 1000
const PAGE_TIMEOUT_MS = 25 * 1000 // the supervisor gives up after 20 s
const MAX_REQUEST_MS = 10 * 60 * 1000 // app.js ends requests after 10.5 min
// How long a container stays after the last compile
const LIFETIME_MS = 5 * 60 * 1000
// After a failure use normal compiles for a while, not both on each compile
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
const MIN_CONTAINER_MEMORY = 64 * MB // to derive the number of containers
const CPU_SECONDS = 2 * 60 * 60 // the supervisor adds up over its life

const MAX_LINE = 4096
const MAX_PAGE_BYTES = 32 * MB
const MAX_OUTPUT_BYTES = 16 * MB

const ANSWERS = {
  fcp: /^fcp\t(1)$/,
  exit: /^exit\t(\d{1,3})$/,
  page: /^page\t(\d{1,6})\t\d{1,9}$/,
  done: /^done\t([01])\t\d{1,9}$/,
  normal: /^normal\t(.*)$/,
  ok: /^ok$/,
  status: /^status\t[a-z-]{1,16}\t[\d,-]+\t(\d{1,9})\t(.*)$/,
}

const containers = new Map() // compile name -> WarmContainer
const failed = new Map() // compile name -> time from which to try again
const oldImages = new Set() // no year in the name, and the log shows an old one
let files // promise of the directory with the binaries

function log(compileName, reason) {
  logger.info({ compileName, reason }, 'fast compile not used')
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
  async cancel() {
    await this.ask('cancel', 'ok')
    this.job?.reject(newError('superseded', { superseded: true }))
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
class WarmContainer {
  constructor(compileName, { fingerprint, canSwap, options }) {
    this.compileName = compileName
    this.fingerprint = fingerprint
    this.canSwap = canSwap
    this.options = options
    this.memory = options.HostConfig.Memory
    this.lastUsed = Date.now()
    this.busy = true
    this.usage = 0 // bytes of the saved pages in RAM
    this.moveOut = false // to swap, until the next request
    this.transition = Promise.resolve() // last change made while idle
  }

  async start() {
    const id = crypto.randomBytes(8).toString('hex')
    this.controlDir = Path.join(Settings.path.compilesDir, FILES_DIR, id)
    const socketPath = Path.join(this.controlDir, 'sock')
    if (Buffer.byteLength(socketPath) > MAX_SOCKET_PATH) {
      throw new Error('the path of the socket is too long')
    }
    await fs.promises.mkdir(this.controlDir)
    // the user of the container is not the user of clsi
    await fs.promises.chmod(this.controlDir, 0o777)
    const hostDir = await CommandRunner.promises.toHostDirectory(
      this.controlDir
    )
    const { HostConfig } = this.options
    if (this.dead) throw this.dead
    this.created = CommandRunner._getDocker().createContainer({
      ...this.options,
      name: `fast-compile-${this.compileName}-${id}`,
      HostConfig: {
        ...HostConfig,
        Binds: [...HostConfig.Binds, `${hostDir}:/fcp-control:rw`],
      },
    })
    const container = await withDeadline(
      DOCKER_TIMEOUT_MS,
      'docker create timed out',
      this.created
    )
    if (this.dead) throw this.dead
    await withDeadline(
      DOCKER_TIMEOUT_MS,
      'docker start timed out',
      container.start()
    )
    await this._connect(socketPath)
    if (this.dead) throw this.dead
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
        this.supervisor = new Supervisor(socket, () => {
          if (!this.dead) destroy(this.compileName, 'the supervisor is gone')
        })
        break
      } catch (err) {
        const notReady = err.code === 'ENOENT' || err.code === 'ECONNREFUSED'
        if (!notReady || Date.now() > giveUpAt) throw err
        await sleep(20)
      }
    }
    await this.supervisor.ask('connect', 'fcp')
  }

  latexmkOptions(compiler) {
    return ['-e', engineCode(compiler)]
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
    this._run(command, directory, timeout).then(
      output => setImmediate(callback, null, output),
      err => setImmediate(callback, err)
    )
    return this
  }

  kill(id, callback) {
    destroy(this.compileName, 'stopped', { terminated: true }).then(() =>
      callback()
    )
  }

  async _run(command, directory, timeout) {
    try {
      await this._begin(directory)
      if (this.finishKey === this.requestKey) {
        this.finishing = true
        const output = await this._finish(directory, timeout)
        this.finishing = false
        if (output) return output
        if (this.superseded) {
          throw newError('superseded', { superseded: true })
        }
      }
      if (this.dead) throw this.dead
      // latexmk gets all of its time, whatever came before
      this.onLatexStart?.()
      return await this._full(command, directory, timeout)
    } catch (err) {
      // the files in the project are complete, unlike after a killed latexmk
      if (this.finishing) {
        err.keepProject = true
        // then there is time for a normal compile
        if (2 * timeout <= MAX_REQUEST_MS) err.timedout = false
      }
      if (err.superseded) throw err
      if (!err.timedout && !err.terminated) {
        failed.set(this.compileName, Date.now() + RETRY_AFTER_MS)
      }
      await destroy(this.compileName, err.message)
      throw err
    } finally {
      this.finishing = false
      this._end()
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
    await fs.promises.rm(Path.join(directory, 'output.chktex'), { force: true })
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

  async _full(command, directory, timeoutMs) {
    this.finishKey = null
    const args = command.map(arg => arg.replace(/\$COMPILE_DIR/g, '/compile'))
    const { fields } = await this.supervisor.work(
      ['full', ...args],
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
      if (exitCode === 137 || /\bKilled\b/.test(stderr)) {
        throw new Error('a program was killed')
      }
    }
    if (await this._isOldImage(directory)) {
      oldImages.add(this.options.Image)
      setImmediate(() => destroy(this.compileName, 'TeX Live is too old'))
    } else {
      this.finishKey = this.requestKey
    }
    return output
  }

  // Saved pages count towards the limit: a normal compile may still fit
  async _checkMemory() {
    const container = await this.created
    const info = await withDeadline(
      DOCKER_TIMEOUT_MS,
      'docker inspect timed out',
      container.inspect()
    )
    if (info?.State?.OOMKilled) throw new Error('out of memory')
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
      return pages
    } catch (err) {
      if (!err.superseded && !err.normal) {
        await destroy(this.compileName, err.message)
      }
      throw err
    } finally {
      this._end()
    }
  }

  async _begin(directory) {
    this.busy = true
    this.moveOut = false
    clearTimeout(this.lifeTimer)
    await this.transition
    if (this.dead) throw this.dead
    this.dropped = false
    await CommandRunner.promises.makeWritable(directory)
    if (this.dead) throw this.dead
  }

  _end() {
    this.touch()
    if (this.dead) return
    this.moveOut = true
    this._change(async () => {
      const reason = await this._measure()
      if (reason !== 'ok') this._logNormal(reason)
      await this._swapOut()
    }).then(enforceLimit)
  }

  /** Restarts the time after which an idle container goes. */
  touch() {
    clearTimeout(this.lifeTimer)
    this.busy = false
    this.lastUsed = Date.now()
    if (this.dead) return
    this.lifeTimer = setTimeout(
      () => destroy(this.compileName, 'idle'),
      LIFETIME_MS
    )
    this.lifeTimer.unref()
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
    this.transition = this.transition
      .then(change)
      .catch(err => destroy(this.compileName, err.message))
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
      if (!this.busy && !this.dead) await this._drop()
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
    const container = await this.created
    await withDeadline(
      UPDATE_TIMEOUT_MS,
      'docker update timed out',
      // MemorySwap includes Memory: at the full limit there is no swap
      container.update({ Memory: bytes, MemorySwap: this.memory })
    )
  }

  async stop(reason, props) {
    this.dead = newError(reason, props)
    clearTimeout(this.lifeTimer)
    this.supervisor?.close(reason, props)
    try {
      if (this.created) {
        await withDeadline(
          DOCKER_TIMEOUT_MS,
          'docker remove timed out',
          this.created.then(removeContainer, () => {})
        )
      }
    } catch (err) {
      logger.warn(
        { err, compileName: this.compileName },
        'could not remove fast compile container'
      )
    }
    if (this.controlDir) {
      await fs.promises
        .rm(this.controlDir, { recursive: true, force: true })
        .catch(err =>
          logger.warn(
            { err, compileName: this.compileName },
            'could not remove fast compile files'
          )
        )
    }
  }
}

// Containers are created with AutoRemove, so docker may be faster
async function removeContainer(container) {
  try {
    await container.remove({ force: true, v: true })
  } catch (err) {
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
    .filter(c => !c.busy)
    .sort((a, b) => a.lastUsed - b.lastUsed)
}

async function enforceLimit() {
  for (const container of idleContainers().filter(c => !c.dropped)) {
    if (usedMemory() <= Settings.fastCompileMemoryLimit) return
    await container.drop()
  }
}

/** Copies the binaries to a directory that the docker host can mount. */
async function copyFiles() {
  const dir = Path.join(Settings.path.compilesDir, FILES_DIR)
  // left by an earlier process, whose containers ended with it
  await fs.promises
    .rm(dir, { recursive: true, force: true })
    .catch(err => logger.warn({ err, dir }, 'could not remove old files'))
  const binDir = Path.join(dir, `bin-${crypto.randomBytes(4).toString('hex')}`)
  await fs.promises.mkdir(binDir, { recursive: true })
  for (const name of ['fcp', 'fcp.so']) {
    const file = Path.join(binDir, name)
    await fs.promises.copyFile(Path.join(BIN_SOURCE, name), file)
    await fs.promises.chmod(file, 0o755)
  }
  await fs.promises.chmod(binDir, 0o755)
  return binDir
}

/** What the container and the run for this request look like. */
async function describe(request, env, compileDir) {
  files ??= copyFiles().catch(err => {
    files = null
    throw err
  })
  const binDir = await files
  const image = CommandRunner.selectImage(request.imageName)
  if (!image) throw new Error('image not allowed')
  const hostDir = await CommandRunner.promises.toHostDirectory(compileDir)
  const hostBinDir = await CommandRunner.promises.toHostDirectory(binDir)
  const options = CommandRunner._getContainerOptions(
    ['/fcp/fcp', 'serve', '/fcp-control', '/compile'],
    image,
    { [hostDir]: '/compile' },
    null, // its CPU limit is for one run
    env,
    request.compileGroup
  )
  const { Memory, MemorySwappiness, Ulimits, Binds } = options.HostConfig
  options.HostConfig = {
    ...options.HostConfig,
    AutoRemove: true,
    Binds: [...Binds, `${hostBinDir}:/fcp:ro`],
    // only _swapOut uses swap
    ...(Memory && { MemorySwap: Memory }),
    Ulimits: [
      ...(Ulimits || []).filter(limit => limit.Name !== 'cpu'),
      { Name: 'cpu', Soft: CPU_SECONDS, Hard: CPU_SECONDS + 5 },
    ],
  }
  const { rootResourcePath, compiler, flags, stopOnFirstError } = request
  return {
    options,
    fingerprint: CommandRunner._fingerprintContainer(options),
    // docker cannot take a limit away again
    canSwap: Memory > 0 && MemorySwappiness !== 0,
    requestKey: JSON.stringify([
      rootResourcePath,
      compiler,
      flags,
      Boolean(stopOnFirstError),
    ]),
  }
}

/**
 * Why this request cannot use a warm container, if so. `code` is for the user.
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
    oldImages.has(CommandRunner.selectImage(image))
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
  const args = [request.rootResourcePath, ...(request.flags || [])]
  // eslint-disable-next-line no-control-regex
  if (args.join('').length > 8192 || /[\x00-\x1f]/.test(args.join(''))) {
    return { reason: 'characters in the command' }
  }
  return null
}

/**
 * Stops work in progress before files in the project change.
 *
 * @return {Promise<boolean>} whether there is a warm container
 */
async function prepareSync(compileName) {
  const container = containers.get(compileName)
  if (!container) return false
  container.moveOut = false
  container.touch()
  try {
    await container.supervisor.cancel()
  } catch (err) {
    await destroy(compileName, err.message)
  }
  return containers.has(compileName)
}

/**
 * The warm container for a whole document, or null: then use a normal compile.
 */
async function getContainer(compileName, request, env, compileDir) {
  try {
    if (Date.now() < failed.get(compileName)) {
      throw new Error('failed a short time ago')
    }
    failed.delete(compileName)
    const { requestKey, ...wanted } = await describe(request, env, compileDir)
    let container = containers.get(compileName)
    if (
      container?.dead ||
      (container && container.fingerprint !== wanted.fingerprint)
    ) {
      await destroy(compileName, 'other container options')
      container = null
    }
    if (!container) {
      const limit = Settings.fastCompileMemoryLimit
      await enforceLimit()
      while (
        usedMemory() >= limit ||
        containers.size >= limit / MIN_CONTAINER_MEMORY
      ) {
        const [oldest] = idleContainers()
        if (!oldest) throw new Error('memory limit for all projects')
        await destroy(oldest.compileName, 'memory limit for all projects')
      }
      container = new WarmContainer(compileName, wanted)
      containers.set(compileName, container)
      try {
        await container.start()
      } catch (err) {
        await destroy(compileName, err.message)
        if (!err.terminated) {
          failed.set(compileName, Date.now() + RETRY_AFTER_MS)
        }
        throw err
      }
    }
    container.compiler = request.compiler
    container.requestKey = requestKey
    container.superseded = false
    container.onLatexStart = request.onLatexStart
    return container
  } catch (err) {
    log(compileName, err.message)
    return null
  }
}

/** The PDFs of the pages that exist, and the build of the last full run. */
async function makePages(compileName, request, env, compileDir, isSuperseded) {
  const container = containers.get(compileName)
  if (!container?.buildId) throw new Error('no saved pages')
  const wanted = await describe(request, env, compileDir)
  if (
    container.fingerprint !== wanted.fingerprint ||
    container.finishKey !== wanted.requestKey
  ) {
    throw new Error('other compile options')
  }
  const pages = await container.makePages(
    compileDir,
    request.currentPages,
    isSuperseded
  )
  if (pages.length === 0) throw new Error('the document ends before the page')
  return { pages, buildId: container.buildId }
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

/** Resolves when nothing in the container can touch the project any more. */
async function destroy(compileName, reason, props) {
  const container = containers.get(compileName)
  if (!container) return
  if (!container.stopped) {
    logger.debug({ compileName, reason }, 'removing fast compile container')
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
  getRefusal,
  log,
  isFinishing,
  supersede,
  setBuild,
  promises: { prepareSync, getContainer, makePages, destroy },
}
