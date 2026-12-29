import crypto from 'node:crypto'
import Settings from '@overleaf/settings'
import logger from '@overleaf/logger'
import CommandRunner from './CommandRunner.js'
import CompilerPolicy from './CompilerPolicy.js'
import LatexRunner from './LatexRunner.js'
import {
  removeContainer,
  runInContainer,
  withDeadline,
} from './TexLiveContainer.js'
import TypstProxy from './TypstProxy.js'
import TypstVolume from './TypstVolume.js'
import { readUntrusted, walk } from './UntrustedFiles.js'

// Fills the volume of TypstVolume.js. After a compile, the packages that the
// project imports and that are not in the volume are downloaded in the
// background, by Typst itself in a container of its own: the only one that can
// write to the volume. It has no files of projects. It also removes packages.
//
// Typst opens the files of a package one by one, so a package must not go while
// a document uses it. A run of Typst takes an hour at most, and what it imports
// counts as used from its start, with all that these packages import.

const DEFAULT_LIMITS = { downloads: 4, cacheGB: 2 }

const GB = 1024 ** 3
const CONTAINER_CPUS = 1
const CONTAINER_MEMORY = 512 * 1024 * 1024
const DOCKER_TIMEOUT_MS = 60 * 1000
const DOWNLOAD_TIMEOUT_MS = 60 * 1000
const HOUSEKEEPING_TIMEOUT_MS = 5 * 60 * 1000
const IDLE_MS = 60 * 1000
const RETRY_AFTER_MS = 60 * 60 * 1000
const KEEP_MS = 2 * 60 * 60 * 1000
const MAX_NEW = 20 // of one compile
const MAX_WAITING = 100
const MAX_DOWNLOADS_BEFORE_CHECK = 20 // of the size
const MAX_SOURCE_BYTES = 1024 * 1024 // imports are at the start of a file
const MAX_IMPORTS = 500 // of one project
const MAX_TOUCHED = 5000 // at once: a command line has a limit

// All packages of Typst Universe have such a name and version
const PACKAGE =
  /^[a-z][a-z0-9-]{0,63}:(?:0|[1-9]\d{0,8})(?:\.(?:0|[1-9]\d{0,8})){2}$/
const IMPORT = /"@preview\/([a-z0-9-]+:[\d.]+)"/g

// For <name> <version>. The container has the proxy for all downloads. Typst
// moves a finished package into place, so several can download the same one. On
// XFS the second one fails, and runs again. An error in an old package does not
// matter: it is there.
const DOWNLOAD = `
until grep -q :01BB /proc/net/tcp; do sleep 0.01; done
cd "$(mktemp -d)" || exit
printf '#import "@preview/%s:%s"\\n' "$0" "$1" >main.typ
export TYPST_PACKAGE_CACHE_PATH=${TypstVolume.DIR}
for attempt in 1 2 3; do
  typst compile --jobs 1 --ignore-system-fonts main.typ main.pdf 2>log
  grep -q 'failed to move downloaded package' log || break
done
cat log >&2
[ -d "${TypstVolume.DIR}/preview/$0/$1" ]`

// For <folder> <time> of each package that was used. The times are kept in the
// volume, for the next clsi. Folders with a dot are from downloads and removals
// that were cut off.
const LIST = `
mkdir -p ${TypstVolume.DIR}/preview && cd ${TypstVolume.DIR}/preview || exit
find . -mindepth 2 -maxdepth 2 -name '.*' -cmin +5 -exec rm -rf {} +
while [ $# -gt 0 ]; do [ ! -d "$1" ] || touch -d "@$2" "$1"; shift 2; done
find . -mindepth 2 -maxdepth 2 -type d ! -name '.*' -printf '%P used %T@\\n'
find . -mindepth 2 -maxdepth 2 -type d ! -name '.*' -exec du -sk {} + |
  sed -nE 's|^([0-9]+)[[:space:]]+\\./(.*)$|\\2 size \\1|p'
grep -roE --include='*.typ' '"@preview/[a-z0-9-]+:[0-9.]+"' . |
  sed -nE 's|^\\./([^/]+/[^/]+)/.*"@preview/([^"]*)"$|\\1 needs \\2|p' | sort -u`

// For the folders of packages. First all are out of sight, which takes no time.
const REMOVE = `
cd ${TypstVolume.DIR}/preview || exit
for package; do mv "$package" "\${package%/*}/.removed-\${package#*/}"; done
rm -rf */.removed-*`

const startedAt = Date.now()
let isRunning = false
let known = null // package -> { bytes, used, needs }, once the container said it
const uses = new Map() // package -> time, as far as this process has seen it
const failed = new Map() // package -> time from which to try again
const waiting = new Set()
const downloading = new Set()
const scans = new Set() // promises
const requests = [] // from the admin
let worker = null // promise, while there is a container
let news = Promise.withResolvers() // for the worker

const toFolder = spec => spec.replace(':', '/')

/** Site admins can change them. */
async function getLimits() {
  const policy = await CompilerPolicy.get()
  return policy ? policy.typstPackages : DEFAULT_LIMITS
}

/** Without a volume, each container downloads what it needs. */
async function start() {
  try {
    await close() // left by an earlier clsi
  } catch (err) {
    logger.warn({ err }, 'could not remove the container for Typst packages')
  }
  try {
    await withDeadline(
      DOCKER_TIMEOUT_MS,
      'docker volume timed out',
      TypstVolume.start(CommandRunner._getDocker())
    )
    isRunning = true
  } catch (err) {
    logger.warn({ err }, 'no shared cache for Typst packages')
  }
}

/**
 * The packages that a project imports. Call it when a run of Typst starts, and
 * do not wait for it: it never fails.
 */
function findImports(directory) {
  if (!isRunning) return Promise.resolve([])
  const scan = readImports(directory)
    .catch(err => {
      logger.warn({ err, directory }, 'could not look for Typst packages')
      return []
    })
    .then(imports => {
      noteUse(imports)
      scans.delete(scan)
      return imports
    })
  scans.add(scan)
  return scan
}

async function readImports(directory) {
  const imports = new Set()
  await walk(directory, async (path, entry, usePath) => {
    if (!entry.isFile() || !/\.typ$/i.test(entry.name)) return
    // one that is gone or not a file any more has no imports
    const source = await readUntrusted(usePath, MAX_SOURCE_BYTES, true).catch(
      () => ''
    )
    for (const [, spec] of source.toString('latin1').matchAll(IMPORT)) {
      if (imports.size === MAX_IMPORTS) return
      if (PACKAGE.test(spec)) imports.add(spec)
    }
  })
  return [...imports]
}

function noteUse(specs) {
  for (const spec of specs) {
    uses.delete(spec) // the latest use is the last entry
    uses.set(spec, Date.now())
  }
}

/** Downloads what is missing, for the result of findImports after a compile. */
async function add(imports) {
  const specs = await imports
  noteUse(specs)
  const missing = specs.filter(
    spec =>
      !known?.has(spec) &&
      !waiting.has(spec) &&
      !downloading.has(spec) &&
      !(Date.now() < failed.get(spec))
  )
  const free = Math.min(MAX_NEW, MAX_WAITING - waiting.size)
  for (const spec of missing.slice(0, free)) waiting.add(spec)
  if (missing.length > free) {
    logger.info({ dropped: missing.slice(free) }, 'too many Typst packages')
  }
  if (missing.length > 0) wakeUp()
}

/** Bytes and number of the packages, null without a shared cache. */
async function getUsage() {
  if (!isRunning) return null
  if (!known) return await check()
  let bytes = 0
  for (const entry of known.values()) bytes += entry.bytes
  return { bytes, packages: known.size }
}

/** Removes the packages, except for those that may be in use. */
async function clear() {
  return isRunning ? await check(true) : null
}

function check(removesAll = false) {
  const { promise, resolve, reject } = Promise.withResolvers()
  requests.push({ removesAll, resolve, reject })
  wakeUp()
  return promise
}

function wakeUp() {
  news.resolve(true)
  news = Promise.withResolvers()
  worker ??= work().finally(() => {
    worker = null
    // came while the container was closing
    if (waiting.size > 0 || requests.length > 0) wakeUp()
  })
}

async function work() {
  try {
    await open()
    await keepHouse()
    do {
      while (waiting.size > 0 || requests.length > 0) {
        await downloadWaiting()
        await keepHouse()
      }
    } while (await hasNews(IDLE_MS))
  } catch (err) {
    logger.warn({ err }, 'could not cache Typst packages')
    waiting.clear()
    for (const { reject } of requests.splice(0)) reject(err)
  }
  await close().catch(err => {
    logger.warn({ err }, 'could not remove the container for Typst packages')
  })
}

async function hasNews(timeoutMs) {
  let timer
  const timeout = new Promise(resolve => {
    timer = setTimeout(resolve, timeoutMs, false)
  })
  try {
    return await Promise.race([news.promise, timeout])
  } finally {
    clearTimeout(timer)
  }
}

/** With the folder of this installation in its name: a machine can have two. */
async function getContainer() {
  const socketDir = await CommandRunner.promises.toHostDirectory(
    TypstProxy.socketDir()
  )
  const hash = crypto.createHash('md5').update(socketDir).digest('hex')
  const name = `typst-downloader-${hash}`
  const container = CommandRunner._getDocker().getContainer(name)
  return { name, socketDir, container }
}

async function open() {
  await close()
  const { name, socketDir, container } = await getContainer()
  const options = CommandRunner._getContainerOptions(
    ['sh', '-c', `${LatexRunner.TYPST_SETUP}exec sleep infinity`],
    CommandRunner.selectImage(Settings.clsi.docker.typstImage),
    { [socketDir]: '/typst-proxy:ro', ...TypstVolume.getVolumes('rw') },
    null,
    {},
    'typst-downloader'
  )
  options.name = name
  // The owner of the volume, see the Dockerfile. TEXLIVE_IMAGE_USER is for the
  // files of projects, and can read what this user writes.
  options.User = 'tex'
  Object.assign(options.HostConfig, {
    ExtraHosts: TypstProxy.EXTRA_HOSTS,
    NanoCpus: CONTAINER_CPUS * 1e9,
    Memory: CONTAINER_MEMORY,
    MemorySwap: CONTAINER_MEMORY,
  })
  await withDeadline(
    DOCKER_TIMEOUT_MS,
    'docker create timed out',
    CommandRunner._getDocker().createContainer(options)
  )
  await withDeadline(
    DOCKER_TIMEOUT_MS,
    'docker start timed out',
    container.start()
  )
}

async function close() {
  const { container } = await getContainer()
  await withDeadline(
    DOCKER_TIMEOUT_MS,
    'docker remove timed out',
    removeContainer(container)
  )
}

async function runScript(script, args, timeoutMs) {
  const { container } = await getContainer()
  const { exitCode, stdout, stderr } = await runInContainer(
    container,
    ['sh', '-c', script, ...args],
    timeoutMs
  )
  if (exitCode === 0) return stdout
  throw Object.assign(new Error(stderr.slice(-1000)), { exitCode })
}

/** Returns after a while even when more packages come, for a look at the size. */
async function downloadWaiting() {
  const { downloads } = await getLimits()
  const active = new Set()
  let started = 0
  for (;;) {
    while (
      waiting.size > 0 &&
      requests.length === 0 &&
      active.size < downloads &&
      started < MAX_DOWNLOADS_BEFORE_CHECK
    ) {
      const [spec] = waiting
      waiting.delete(spec)
      started++
      // the container just said what is there
      if (known.has(spec)) continue
      const run = download(spec).finally(() => active.delete(run))
      active.add(run)
    }
    if (active.size === 0) return
    await Promise.race([...active, news.promise])
  }
}

async function download(spec) {
  downloading.add(spec)
  try {
    await runScript(DOWNLOAD, spec.split(':'), DOWNLOAD_TIMEOUT_MS)
    known.set(spec, { bytes: 0, used: 0, needs: [] }) // until the next list
  } catch (err) {
    failed.set(spec, Date.now() + RETRY_AFTER_MS)
    logger.info({ err, spec }, 'could not download a Typst package')
    // not an answer of the script: something is wrong with the container
    if (!err.exitCode && !err.timedout) throw err
  } finally {
    downloading.delete(spec)
  }
}

/** Nothing is downloaded meanwhile, as that uses packages too. */
async function keepHouse() {
  const answered = requests.splice(0)
  try {
    const { cacheGB } = await getLimits()
    await list()
    await removeOld(
      answered.some(request => request.removesAll) ? 0 : cacheGB * GB
    )
    const usage = await getUsage()
    if (usage.bytes >= cacheGB * GB && waiting.size > 0) {
      logger.info({ usage }, 'all Typst packages in the full cache are in use')
      waiting.clear()
    }
    for (const { resolve } of answered) resolve(usage)
  } catch (err) {
    for (const { reject } of answered) reject(err)
    throw err
  }
}

async function list() {
  const args = [...uses]
    .filter(([spec]) => !known || known.has(spec))
    .slice(-MAX_TOUCHED)
    .flatMap(([spec, time]) => [
      toFolder(spec),
      String(Math.floor(time / 1000)),
    ])
  const output = await runScript(LIST, ['sh', ...args], HOUSEKEEPING_TIMEOUT_MS)
  known = new Map()
  for (const line of output.split('\n')) {
    const [folder, key, value] = line.split(' ')
    const spec = folder.replace('/', ':')
    if (!PACKAGE.test(spec)) continue
    if (key === 'used') {
      known.set(spec, { bytes: 0, used: parseFloat(value) * 1000, needs: [] })
    } else if (key === 'size' && known.has(spec)) {
      known.get(spec).bytes = parseInt(value, 10) * 1024
    } else if (key === 'needs') {
      known.get(spec)?.needs.push(value)
    }
  }
  for (const [spec, time] of uses) {
    if (!known.has(spec) && time < Date.now() - KEEP_MS) uses.delete(spec)
  }
  for (const [spec, time] of failed) {
    if (time < Date.now()) failed.delete(spec)
  }
}

/** When each package was last used, also by another one that imports it. */
function getLastUses() {
  const lastUses = new Map()
  for (const [spec, { used }] of known) {
    lastUses.set(spec, Math.max(used, uses.get(spec) ?? 0))
  }
  for (const [spec, time] of [...lastUses]) {
    const reached = new Set([spec])
    for (const user of reached) {
      for (const needed of known.get(user).needs) {
        if (!known.has(needed) || reached.has(needed)) continue
        reached.add(needed)
        // a bit later, so that it goes after the one that imports it
        const later = time + reached.size
        lastUses.set(needed, Math.max(lastUses.get(needed), later))
      }
    }
  }
  return lastUses
}

/** The package that is unused for longest goes first. */
async function removeOld(maxBytes) {
  await Promise.all(scans) // of runs that have just started
  const lastUses = getLastUses()
  let { bytes } = await getUsage()
  const removed = []
  for (const [spec, time] of [...lastUses].sort((a, b) => a[1] - b[1])) {
    // what an earlier clsi has seen last is not known
    if (Math.max(time, startedAt) > Date.now() - KEEP_MS) break
    if (bytes <= maxBytes) break
    bytes -= known.get(spec).bytes
    removed.push(spec)
  }
  if (removed.length === 0) return
  await runScript(
    REMOVE,
    ['sh', ...removed.map(toFolder)],
    HOUSEKEEPING_TIMEOUT_MS
  )
  for (const spec of removed) known.delete(spec)
  logger.info({ removed }, 'removed Typst packages')
}

export default { start, findImports, add, getUsage, clear }
