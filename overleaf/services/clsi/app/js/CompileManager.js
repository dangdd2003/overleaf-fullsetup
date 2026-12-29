import fsPromises from 'node:fs/promises'
import os from 'node:os'
import Path from 'node:path'
import { callbackify, promisify } from 'node:util'
import zlib from 'node:zlib'
import Settings from '@overleaf/settings'
import logger from '@overleaf/logger'
import Metrics from '@overleaf/metrics'
import OError from '@overleaf/o-error'
import ResourceWriter from './ResourceWriter.js'
import LatexRunner from './LatexRunner.js'
import OutputFileFinder from './OutputFileFinder.js'
import OutputCacheManager from './OutputCacheManager.js'
import ClsiMetrics from './Metrics.js'
import DraftModeManager from './DraftModeManager.js'
import TikzManager from './TikzManager.js'
import LockManager from './LockManager.js'
import Errors from './Errors.js'
import CommandRunner from './CommandRunner.js'
import ContentCacheMetrics from './ContentCacheMetrics.js'
import SynctexOutputParser from './SynctexOutputParser.js'
import CLSICacheHandler from './CLSICacheHandler.js'
import StatsManager from './StatsManager.js'
import SafeReader from './SafeReader.js'
import LatexMetrics from './LatexMetrics.js'
import { callbackifyMultiResult } from '@overleaf/promise-utils'
import * as HistoryResourceWriter from './HistoryResourceWriter.js'
import Png2Pdf from './Png2Pdf.js'
import RequestParser from './RequestParser.js'
import TexLiveContainer from './TexLiveContainer.js'
import TypstPackages from './TypstPackages.js'
import TypstSync from './TypstSync.js'
import { within } from './UntrustedFiles.js'

const { downloadLatestCompileCache, downloadOutputDotSynctexFromCompileCache } =
  CLSICacheHandler
const { emitPdfStats } = ContentCacheMetrics
const { enableLatexMkMetrics, addLatexFdbMetrics } = LatexMetrics
const { shouldSkipMetrics } = ClsiMetrics
const gunzip = promisify(zlib.gunzip)

const KNOWN_LATEXMK_RULES = new Set([
  'biber',
  'bibtex',
  'dvipdf',
  'latex',
  'lualatex',
  'makeindex',
  'pdflatex',
  'xdvipdfmx',
  'xelatex',
])

const LATEX_PASSES_RULES = new Set(['latex', 'lualatex', 'xelatex', 'pdflatex'])

function getCompileName(projectId, userId) {
  if (userId != null) {
    return `${projectId}-${userId}`
  } else {
    return projectId
  }
}

function getCompileDir(projectId, userId) {
  return Path.join(Settings.path.compilesDir, getCompileName(projectId, userId))
}

function getOutputDir(projectId, userId) {
  return Path.join(Settings.path.outputDir, getCompileName(projectId, userId))
}

// Bounds a sandboxed compile: resource sync, then latexmk (re-armed when it
// starts, so slow syncing does not eat into its own timeout), then saving. The
// lock is extended along with it, so it cannot expire before the kill lands.
const COMPILE_DEADLINE_MS = RequestParser.MAX_TIMEOUT * 1000 + 60 * 1000
const COMPILE_DEADLINE_MARGIN_MS = 60 * 1000
// unwinding after the kill (output save) is bounded by the output dir queue
const COMPILE_UNWIND_MS = 11 * 60 * 1000

function compileCancelled() {
  const error = new Error('compile cancelled')
  error.terminated = true
  return error
}

async function doCompileWithLock(request, stats, timings) {
  if (request.currentPages) {
    return await doPageCompileWithLock(request, stats, timings)
  }
  const compileDir = getCompileDir(request.project_id, request.user_id)
  if (request.admissionSignal?.aborted) throw compileCancelled()
  // A refused request must not create the directory: its creation triggers cache restore.
  const lock = Settings.enableCurrentPageCompile
    ? await takeOverLock(request)
    : LockManager.acquire(compileDir)
  try {
    request.isInitialCompile =
      (await fsPromises.mkdir(compileDir, { recursive: true })) !== undefined
    if (lock.stopRequested || request.admissionSignal?.aborted) {
      // Undo only our empty directory, never an existing project's files.
      if (request.isInitialCompile) await fsPromises.rmdir(compileDir)
      throw compileCancelled()
    }
  } catch (error) {
    lock.release()
    throw error
  }
  const compile = doCompile(request, stats, timings, lock)
  // the lock follows the work in compileDir, not the caller: it is released
  // once doCompile settles, even when the caller gave up at the deadline
  const release = () => {
    lock.release()
  }
  compile.then(release, release)
  if (Settings.clsi?.dockerRunner !== true) {
    if (request.timeout === -1) {
      request.onLatexStart = () => lock.extend(Infinity)
      request.onLatexEnd = () => lock.resumeExpiry(COMPILE_UNWIND_MS)
    }
    return await compile
  }
  const compileName = getCompileName(request.project_id, request.user_id)
  let timer
  const deadline = new Promise((resolve, reject) => {
    const arm = ms => {
      clearTimeout(timer)
      lock.extend(ms + COMPILE_DEADLINE_MARGIN_MS)
      timer = setTimeout(() => {
        request.compileDeadlineExceeded = true
        lock.extend(COMPILE_UNWIND_MS)
        logger.warn(
          { compileName },
          'compile exceeded its deadline, killing it'
        )
        LatexRunner.promises.killLatex(compileName).catch(err => {
          logger.warn({ err, compileName }, 'failed to kill compile')
        })
        const error = new OError('compile deadline exceeded')
        error.timedout = true
        reject(error)
      }, ms)
    }
    arm(COMPILE_DEADLINE_MS)
    request.onLatexStart = () => {
      if (request.timeout === -1) {
        clearTimeout(timer)
        lock.extend(Infinity)
      } else {
        arm((request.timeout || 0) + COMPILE_DEADLINE_MARGIN_MS)
      }
    }
    if (request.timeout === -1) {
      request.onLatexEnd = () => {
        lock.resumeExpiry(COMPILE_UNWIND_MS)
        arm(COMPILE_UNWIND_MS - COMPILE_DEADLINE_MARGIN_MS)
      }
    }
  })
  try {
    return await Promise.race([compile, deadline])
  } finally {
    clearTimeout(timer)
  }
}

// A page request replaces a running page or finish run, and a full request a
// page run. Nothing replaces latexmk, which would leave no saved pages.
async function takeOverLock(request) {
  const compileName = getCompileName(request.project_id, request.user_id)
  const compileDir = getCompileDir(request.project_id, request.user_id)
  for (;;) {
    const current = LockManager.getExistingLock(compileDir)
    const canReplace =
      current &&
      !current.isExpired() &&
      (current.isPageCompile ||
        (request.currentPages && TexLiveContainer.isFinishing(compileName)))
    if (!canReplace) {
      const lock = LockManager.acquire(compileDir)
      lock.isPageCompile = Boolean(request.currentPages)
      return lock
    }
    current.superseded = true
    TexLiveContainer.supersede(compileName)
    await current.waitForRelease()
  }
}

async function doPageCompileWithLock(request, stats, timings) {
  const compileName = getCompileName(request.project_id, request.user_id)
  let lock
  try {
    if (request.admissionSignal?.aborted) throw compileCancelled()
    lock = await takeOverLock(request)
    return await doPageCompile(request, stats, timings, lock)
  } catch (error) {
    if (error.superseded) return { status: 'page-superseded' }
    if (lock?.stopRequested) throw compileCancelled()
    // the client has to send all files again
    if (error instanceof Errors.FilesOutOfSyncError || error.terminated) {
      throw error
    }
    TexLiveContainer.log(compileName, error.message)
    return {
      status: 'page-unavailable',
      ...(error.currentPageCompileReason && {
        currentPageCompileReason: error.currentPageCompileReason,
      }),
    }
  } finally {
    lock?.release()
  }
}

async function doPageCompile(request, stats, timings, lock) {
  const compileName = getCompileName(request.project_id, request.user_id)
  const compileDir = getCompileDir(request.project_id, request.user_id)
  const start = Date.now()
  const refusal = TexLiveContainer.getRefusal(request)
  if (refusal) {
    throw Object.assign(new Error(refusal.reason), {
      currentPageCompileReason: refusal.code,
    })
  }
  if (!(await TexLiveContainer.promises.prepareSync(compileName, request))) {
    throw new Error('no saved pages')
  }
  await _syncResources(request, compileDir, stats, timings)
  if (lock.stopRequested) throw compileCancelled()
  const env = _getEnvironment(request)
  const { pages, synctex, buildId } = await TexLiveContainer.promises.makePages(
    compileName,
    request,
    env,
    compileDir,
    () => lock.superseded
  )
  // the last full build stays as it is, only page files are added
  const outputFiles = await OutputCacheManager.promises.savePageFiles(
    getOutputDir(request.project_id, request.user_id),
    buildId,
    pages,
    synctex
  )
  timings.compileE2E = Date.now() - start
  const { from } = request.currentPages
  return {
    status: 'success',
    currentPages: pages.map((page, i) => from + i),
    outputFiles,
    buildId,
  }
}

async function doCompile(request, stats, timings, lock) {
  const { project_id: projectId, user_id: userId } = request
  const compileDir = getCompileDir(request.project_id, request.user_id)

  const e2eCompileStart = Date.now()

  if (request.isInitialCompile) {
    stats.isInitialCompile = 1
    request.metricsOpts.compile = 'initial'
    if (request.compileFromClsiCache) {
      try {
        if (await downloadLatestCompileCache(projectId, userId, compileDir)) {
          stats.restoredClsiCache = 1
          request.metricsOpts.compile = 'from-clsi-cache'
        }
      } catch (err) {
        logger.warn(
          { err, projectId, userId },
          'failed to populate compile dir from cache'
        )
      }
    }
  } else {
    request.metricsOpts.compile = 'recompile'
  }

  const compileName = getCompileName(request.project_id, request.user_id)
  // Nothing in the container may use the project while its files change
  await TexLiveContainer.promises.prepareSync(compileName, request)

  const { resourceList, baseHistoryVersion } = await _syncResources(
    request,
    compileDir,
    stats,
    timings
  )

  const env = _getEnvironment(request)

  const compileStart = Date.now()

  // Record latexmk -time stats for a subset of users
  const recordPerformanceMetrics = StatsManager.sampleRequest(
    request,
    Settings.performanceLogSamplingPercentage
  )

  // Define a `latexmk` property on the stats object
  // to collect latexmk -time stats.
  enableLatexMkMetrics(stats)

  // Stop may arrive during resource sync, before there is a process to kill.
  if (lock.stopRequested || request.admissionSignal?.aborted) throw compileCancelled()

  try {
    if (request.compileDeadlineExceeded) {
      // the deadline fired while syncing: do not start latexmk after the kill
      const error = new OError('compile deadline exceeded before latexmk')
      error.timedout = true
      throw error
    }
    request.onLatexStart?.()
    const typstPackages =
      request.compiler === 'typst' && TypstPackages.findImports(compileDir)
    let kill
    const abortLatex = () => {
      kill = LatexRunner.promises.killLatex(compileName).catch(err => {
        logger.warn({ err, compileName }, 'failed to kill disconnected compile')
      })
    }
    try {
      const latexOptions = {
        directory: compileDir,
        mainFile: request.rootResourcePath,
        compiler: request.compiler,
        timeout: request.timeout,
        image: request.imageName,
        flags: request.flags,
        environment: env,
        compileGroup: request.compileGroup,
        stopOnFirstError: request.stopOnFirstError,
        ...(request.draft && { draft: true }),
        stats,
        timings,
      }
      const latex =
        Settings.clsi?.dockerRunner === true
          ? _runLatexInContainer(compileName, request, env, lock, latexOptions)
          : LatexRunner.promises.runLatex(compileName, latexOptions)
      if (request.timeout === -1 && request.admissionSignal) {
        request.admissionSignal.addEventListener('abort', abortLatex, { once: true })
        if (request.admissionSignal.aborted) abortLatex()
      }
      await latex
    } finally {
      request.admissionSignal?.removeEventListener('abort', abortLatex)
      // A delayed kill must finish before the lock permits a subsequent compile.
      await kill
      request.onLatexEnd?.()
      // in the background
      if (typstPackages) TypstPackages.add(typstPackages)
    }

    // We use errors to return the validation state. It would be nice to use a
    // more appropriate mechanism.
    if (request.check === 'validate') {
      const validationError = new Error('validation')
      validationError.validate = 'pass'
      throw validationError
    }
  } catch (originalError) {
    // a page request has stopped this run, there is nothing to save
    if (originalError.superseded) return { status: 'page-superseded' }
    let error = originalError
    // request was for validation only
    if (request.check === 'validate' && !error.validate) {
      error = new Error('validation')
      error.validate = originalError.code ? 'fail' : 'pass'
    }

    // request was for compile, and failed on validation
    if (request.check === 'error' && originalError.message === 'exited') {
      error = new Error('compilation')
      error.validate = 'fail'
    }

    const { outputFiles, allEntries, buildId } = await _saveOutputFiles({
      request,
      compileDir,
      resourceList,
      stats,
      timings,
    })
    error.outputFiles = outputFiles // return output files so user can check logs
    error.buildId = buildId
    // Clear project if this compile was abruptly terminated
    if ((error.terminated || error.timedout) && !error.keepProject) {
      await clearProjectWithListing(
        request.project_id,
        request.user_id,
        allEntries
      )
    }

    if (!shouldSkipMetrics(request)) {
      const status = error.timedout
        ? 'timeout'
        : error.terminated
          ? 'terminated'
          : error.oomKilled
            ? 'resource-limit'
            : 'failure'
      timings.compile = Date.now() - compileStart
      _emitMetrics(request, status, stats, timings)
    }
    throw error
  }

  timings.compile = Date.now() - compileStart

  // Record the PNGs this compile flagged as "slow" so the next sync can convert
  // them to PDFs (see HistoryResourceWriter).
  // todo: generated for every project for analytics, filter to only  request.png2pdf once rollout completes
  if (request.isCompileFromHistory && Png2Pdf.isEnabled()) {
    try {
      const slowPngs = stats.latexmk?.['latexmk-png-slow'] || []
      await HistoryResourceWriter.saveSlowPngList(
        Path.basename(compileDir),
        slowPngs
      )
    } catch (err) {
      logger.warn(
        { err, projectId, userId },
        'failed to save png2pdf slow-png list'
      )
    }
  }

  logger.debug(
    {
      projectId: request.project_id,
      userId: request.user_id,
      timeTaken: timings.compile,
      stats,
      timings,
    },
    'done compile'
  )

  const { outputFiles, buildId } = await _saveOutputFiles({
    request,
    compileDir,
    resourceList,
    stats,
    timings,
  })
  TexLiveContainer.setBuild(compileName, buildId)
  TypstSync.remember(compileName, request)
  timings.compileE2E = Date.now() - e2eCompileStart

  const status = stats['latexmk-errors'] ? 'error' : 'success'
  _emitMetrics(request, status, stats, timings)

  if (stats['pdf-size'] && !shouldSkipMetrics(request)) {
    emitPdfStats(stats, timings, request)
  }

  // Record compile performance for a subset of users
  if (recordPerformanceMetrics) {
    // Add fdb metrics if available
    try {
      const fdbFileContent = await _readFdbFile(compileDir)
      if (fdbFileContent) {
        addLatexFdbMetrics(fdbFileContent, stats)
      }
    } catch (err) {
      // ignore errors reading fdb file
      logger.warn(
        { err, projectId, userId },
        'error reading fdb file for performance metrics'
      )
    }

    const loadavg = typeof os.loadavg === 'function' ? os.loadavg() : undefined

    logger.info(
      {
        userId: request.user_id,
        projectId: request.project_id,
        timeTaken: timings.compile,
        clsiRequest: request,
        stats,
        timings,
        // explicitly include latexmk stats to bypass the non-enumerable property
        latexmk: stats.latexmk,
        loadavg1m: loadavg?.[0],
        loadavg5m: loadavg?.[1],
        loadavg15m: loadavg?.[2],
        samplingPercentage: Settings.performanceLogSamplingPercentage,
      },
      'sampled performance log'
    )
  }
  const currentPageCompileReason =
    request.currentPageCompile && TexLiveContainer.getRefusal(request)?.code
  return {
    outputFiles,
    buildId,
    baseHistoryVersion,
    ...(currentPageCompileReason && { currentPageCompileReason }),
  }
}

async function _syncResources(request, compileDir, stats, timings) {
  const syncStart = Date.now()
  logger.debug(
    { projectId: request.project_id, userId: request.user_id },
    'syncing resources to disk'
  )

  let resourceList, baseHistoryVersion
  try {
    if (request.isCompileFromHistory) {
      ;({ resourceList, baseHistoryVersion } =
        await HistoryResourceWriter.syncResourcesToDisk(
          request.project_id,
          request.user_id,
          request,
          compileDir,
          timings,
          stats
        ))
    } else {
      // NOTE: resourceList is insecure, it should only be used to exclude files from the output list
      resourceList = await ResourceWriter.promises.syncResourcesToDisk(
        request,
        compileDir
      )

      // apply a series of file modifications/creations for draft mode and tikz
      // (LatexRunner does draft mode for Typst)
      if (request.draft && request.compiler !== 'typst') {
        await DraftModeManager.promises.injectDraftMode(
          compileDir,
          request.rootResourcePath
        )
      }

      const needsMainFile = await TikzManager.promises.checkMainFile(
        compileDir,
        request.rootResourcePath,
        resourceList
      )
      if (needsMainFile) {
        await TikzManager.promises.injectOutputFile(
          compileDir,
          request.rootResourcePath
        )
      }
    }
  } catch (error) {
    if (error instanceof Errors.FilesOutOfSyncError) {
      OError.tag(error, 'files out of sync, please retry', {
        projectId: request.project_id,
        userId: request.user_id,
      })
    } else {
      OError.tag(error, 'error writing resources to disk', {
        projectId: request.project_id,
        userId: request.user_id,
      })
    }
    throw error
  }

  timings.sync = Date.now() - syncStart
  logger.debug(
    {
      projectId: request.project_id,
      userId: request.user_id,
      timeTaken: timings.sync,
    },
    'written files to disk'
  )
  return { resourceList, baseHistoryVersion }
}

function _getEnvironment(request) {
  // set up environment variables for chktex
  const env = {
    OVERLEAF_PROJECT_ID: request.project_id,
  }
  if (Settings.texliveOpenoutAny && Settings.texliveOpenoutAny !== '') {
    // override default texlive openout_any environment variable
    env.openout_any = Settings.texliveOpenoutAny
  }
  if (Settings.texliveMaxPrintLine && Settings.texliveMaxPrintLine !== '') {
    // override default texlive max_print_line environment variable
    env.max_print_line = Settings.texliveMaxPrintLine
  }
  // only run chktex on LaTeX files (not knitr .Rtex files or any others)
  const isLaTeXFile = request.rootResourcePath?.match(/\.tex$/i)
  if (request.check != null && isLaTeXFile) {
    env.CHKTEX_OPTIONS = '-nall -e9 -e10 -w15 -w16'
    env.CHKTEX_ULIMIT_OPTIONS = '-t 5 -v 64000'
    if (request.check === 'error') {
      env.CHKTEX_EXIT_ON_ERROR = 1
    }
    if (request.check === 'validate') {
      env.CHKTEX_VALIDATE = 1
    }
  }

  // the requested compile options may need a variant of the requested image,
  // which brings its own environment
  const imageVariantSettings = _getImageVariantSettings(request)
  request.imageName = imageVariantSettings.imageName
  return { ...env, ...imageVariantSettings.env }
}

async function _runLatexInContainer(compileName, request, env, lock, options) {
  // Stop may arrive while there is no process to kill
  const checkCancelled = () => {
    if (
      lock.stopRequested ||
      request.admissionSignal?.aborted ||
      request.compileDeadlineExceeded
    ) {
      throw compileCancelled()
    }
  }
  const runPlain = async () => {
    // one from an image that has compiler-init may still use the project
    await TexLiveContainer.promises.destroy(
      compileName,
      'image without compiler-init'
    )
    checkCancelled()
    return await LatexRunner.promises.runLatex(compileName, options)
  }
  if (TexLiveContainer.isPlainImage(request.imageName)) return await runPlain()
  const run = async () => {
    const container = await TexLiveContainer.promises.getContainer(
      compileName,
      request,
      env
    )
    checkCancelled()
    return await LatexRunner.promises.runLatex(compileName, {
      ...options,
      container,
    })
  }
  try {
    return await run()
  } catch (error) {
    if (!error.terminated && !error.timedout) checkCancelled()
    if (error.noCompiler) {
      request.onLatexStart?.()
      return await runPlain()
    }
    if (!error.retryWithoutPages) throw error
    TexLiveContainer.log(compileName, error.message)
  }
  // once more, in a new container that does not save pages
  request.onLatexStart?.()
  return await run()
}

async function _saveOutputFiles({
  request,
  compileDir,
  resourceList,
  stats,
  timings,
}) {
  const start = Date.now()
  const outputDir = getOutputDir(request.project_id, request.user_id)

  const { outputFiles: rawOutputFiles, allEntries } =
    await OutputFileFinder.promises.findOutputFiles(resourceList, compileDir)

  const { buildId, outputFiles } =
    await OutputCacheManager.promises.saveOutputFiles(
      { request, stats, timings },
      rawOutputFiles,
      compileDir,
      outputDir
    )

  timings.output = Date.now() - start
  return { outputFiles, allEntries, buildId }
}

// Set a maximum size for reading output.fdb_latexmk files
// This limit is chosen to prevent excessive memory usage and ensure performance,
// as fdb files are typically much smaller and only metrics are extracted from them.
const MAX_FDB_FILE_SIZE = 1024 * 1024 // 1 MB

// Unpacked. Comes from the container of a compile, so it can be a gzip bomb
const MAX_SYNCTEX_SIZE = 64 * 1024 * 1024

const STOP_COMPILE_TIMEOUT_MS = 30 * 1000

async function _readFdbFile(compileDir) {
  const fdbFile = Path.join(compileDir, 'output.fdb_latexmk')
  const { result } = await SafeReader.promises.readFile(
    fdbFile,
    MAX_FDB_FILE_SIZE,
    'utf8'
  )
  return result
}

async function stopCompile(projectId, userId) {
  const compileName = getCompileName(projectId, userId)
  const compileDir = getCompileDir(projectId, userId)
  const lock = LockManager.getExistingLock(compileDir)
  let lockReleased
  if (lock) {
    lock.stopRequested = true
    lockReleased = lock.waitForRelease()
  }
  await TexLiveContainer.promises.stop(compileName)
  if (!lock) {
    if (!LatexRunner.isRunning(compileName)) return
    logger.warn({ projectId, userId }, 'found running compile without lock')
    lockReleased = Promise.resolve()
  }
  try {
    await LatexRunner.promises.killLatex(compileName)
  } catch (err) {
    logger.warn({ err, projectId, userId }, 'failed to kill compile')
  }
  // do not hang the stop request on a compile that never settles
  let timer
  await Promise.race([
    lockReleased,
    new Promise(resolve => {
      timer = setTimeout(resolve, STOP_COMPILE_TIMEOUT_MS)
    }),
  ])
  clearTimeout(timer)
}

async function clearProject(projectId, userId) {
  const compileDir = getCompileDir(projectId, userId)
  // stopCompile gives up after STOP_COMPILE_TIMEOUT_MS: holding the lock
  // refuses (AlreadyCompilingError) while a compile still works in the dir,
  // and keeps a new compile from starting mid-removal
  const lock = LockManager.acquire(compileDir)
  try {
    await TexLiveContainer.promises.destroy(
      getCompileName(projectId, userId),
      'project cleared'
    )
    await fsPromises.rm(compileDir, { force: true, recursive: true })
  } finally {
    lock.release()
  }
}

async function clearProjectWithListing(projectId, userId, allEntries) {
  const compileDir = getCompileDir(projectId, userId)

  const exists = await _checkDirectory(compileDir)
  if (!exists) {
    // skip removal if no directory present
    return
  }
  await TexLiveContainer.promises.release(getCompileName(projectId, userId))

  for (const pathInProject of allEntries) {
    await within(compileDir, pathInProject, path =>
      pathInProject.endsWith('/')
        ? fsPromises.rmdir(path)
        : fsPromises.unlink(path)
    )
  }
  await fsPromises.rmdir(compileDir)
}

async function _findAllDirs() {
  const root = Settings.path.compilesDir
  const files = await fsPromises.readdir(root)
  const allDirs = files
    .filter(file => file !== TexLiveContainer.FILES_DIR)
    .map(file => Path.join(root, file))
  return allDirs
}

async function clearExpiredProjects(maxCacheAgeMs) {
  const now = Date.now()
  const dirs = await _findAllDirs()
  for (const dir of dirs) {
    let stats
    try {
      stats = await fsPromises.stat(dir)
    } catch (err) {
      // ignore errors checking directory
      continue
    }

    const age = now - stats.mtime
    const hasExpired = age > maxCacheAgeMs
    if (hasExpired) {
      let lock
      try {
        lock = LockManager.acquire(dir)
      } catch (err) {
        // still compiling (or at the concurrency limit), retry next round
        continue
      }
      try {
        await TexLiveContainer.promises.destroy(
          Path.basename(dir),
          'project expired'
        )
        await fsPromises.rm(dir, { force: true, recursive: true })
      } catch (err) {
        // e.g. a folder that only the user of the container can write
        logger.warn({ err, dir }, 'could not clear expired project')
      } finally {
        lock.release()
      }
    }
  }
}

async function _checkDirectory(compileDir) {
  let stats
  try {
    stats = await fsPromises.lstat(compileDir)
  } catch (err) {
    if (err.code === 'ENOENT') {
      //  directory does not exist
      return false
    }
    OError.tag(err, 'error on stat of project directory for removal', {
      dir: compileDir,
    })
    throw err
  }
  if (!stats.isDirectory()) {
    throw new OError('project directory is not directory', {
      dir: compileDir,
      stats,
    })
  }
  return true
}

async function syncFromCode(projectId, userId, filename, line, column, opts) {
  // If LaTeX was run in a virtual environment, the file path that synctex expects
  // might not match the file path on the host. The .synctex.gz file however, will be accessed
  // wherever it is on the host.
  const compileName = getCompileName(projectId, userId)
  if (TypstSync.has(compileName)) {
    return {
      codePositions: await TypstSync.fromCode(
        ..._getTypstSyncOptions(projectId, userId),
        filename,
        line
      ),
      downloadedFromCache: false,
    }
  }
  const baseDir = Settings.path.synctexBaseDir(compileName)
  const inputFilePath = Path.join(baseDir, filename)
  const pageSynctex = await _findPageSynctex(projectId, userId, opts)
  // synctex would place code behind the last page of the file on that page
  const usePageFile =
    pageSynctex && line <= (await _getLastLine(pageSynctex, inputFilePath))
  const outputFilePath = Path.join(
    _getSynctexOutputDir(baseDir, opts),
    usePageFile ? opts.pageFile : 'output.pdf'
  )
  const command = [
    'synctex',
    'view',
    '-i',
    `${line}:${column}:${inputFilePath}`,
    '-o',
    outputFilePath,
  ]
  const { stdout, downloadedFromCache } = await _runSynctex(
    projectId,
    userId,
    command,
    opts
  )
  logger.debug(
    { projectId, userId, filename, line, column, command, stdout },
    'synctex code output'
  )
  return {
    codePositions: SynctexOutputParser.parseViewOutput(stdout),
    downloadedFromCache,
  }
}

async function syncFromPdf(projectId, userId, page, h, v, opts) {
  const compileName = getCompileName(projectId, userId)
  if (TypstSync.has(compileName)) {
    return {
      pdfPositions: await TypstSync.fromPdf(
        ..._getTypstSyncOptions(projectId, userId),
        page,
        h,
        v
      ),
      downloadedFromCache: false,
    }
  }
  const baseDir = Settings.path.synctexBaseDir(compileName)
  const pageSynctex = await _findPageSynctex(projectId, userId, opts)
  const outputFilePath = `${_getSynctexOutputDir(baseDir, opts)}/${pageSynctex ? opts.pageFile : 'output.pdf'}`
  const command = [
    'synctex',
    'edit',
    '-o',
    `${page}:${h}:${v}:${outputFilePath}`,
  ]
  const { stdout, downloadedFromCache } = await _runSynctex(
    projectId,
    userId,
    command,
    opts
  )
  logger.debug({ projectId, userId, page, h, v, stdout }, 'synctex pdf output')
  return {
    pdfPositions: SynctexOutputParser.parseEditOutput(stdout, baseDir),
    downloadedFromCache,
  }
}

// The project, and how to run Typst on it
function _getTypstSyncOptions(projectId, userId) {
  const compileName = getCompileName(projectId, userId)
  const compileDir = getCompileDir(projectId, userId)
  const image = Settings.clsi?.docker?.typstImage
  const run = command => {
    TypstPackages.findImports(compileDir) // they are in use
    return _runHelper(compileName, command, compileDir, image, 'synctex')
  }
  return [compileName, compileDir, run]
}

// Where synctex finds the PDF. The TeX Live container has all builds.
function _getSynctexOutputDir(baseDir, { buildId }) {
  if (Settings.clsi?.dockerRunner !== true || !buildId) return baseDir
  return _getContainerBuildDir(buildId)
}

function _getContainerBuildDir(buildId) {
  return Path.join(
    TexLiveContainer.OUTPUT_DIR,
    OutputCacheManager.CACHE_SUBDIR,
    buildId
  )
}

// Runs a short TeX Live program for a project
async function _runHelper(compileName, command, directory, imageName, group) {
  const timeout = 60 * 1000 // for large projects
  if (Settings.clsi?.dockerRunner === true) {
    if (!TexLiveContainer.isPlainImage(imageName)) {
      try {
        return await TexLiveContainer.promises.run(
          compileName,
          command,
          imageName,
          timeout
        )
      } catch (error) {
        if (!error.noCompiler) throw error
        await TexLiveContainer.promises.destroy(compileName, error.message)
      }
    }
    // A container of its own has only this directory, not all builds
    const buildDir = _getContainerBuildDir(Path.basename(directory))
    command = command.map(arg => arg.replace(buildDir, '$COMPILE_DIR'))
  }
  return await CommandRunner.promises.run(
    compileName,
    command,
    directory,
    imageName,
    timeout,
    {},
    group,
    null
  )
}

// Pages of Current page mode are newer than the SyncTeX file of their build.
// They have their own, for all pages up to the last one that was made.
async function _findPageSynctex(projectId, userId, { buildId, pageFile }) {
  if (!pageFile || !buildId || !CommandRunner.canRunSyncTeXInOutputDir()) {
    return null
  }
  if (!OutputCacheManager.PAGE_FILE_REGEX.test(pageFile)) {
    throw new Errors.InvalidParameter('invalid pageFile')
  }
  if (!OutputCacheManager.BUILD_REGEX.test(buildId)) {
    throw new Errors.InvalidParameter('invalid buildId')
  }
  const dir = Path.join(
    getOutputDir(projectId, userId),
    OutputCacheManager.CACHE_SUBDIR,
    buildId
  )
  const file = OutputCacheManager.pageSynctexFile(pageFile)
  try {
    await _checkFileExists(dir, file)
  } catch (err) {
    if (err instanceof Errors.NotFoundError) return null
    throw err
  }
  return Path.join(dir, file)
}

// The last line of a source file that a SyncTeX file knows, 0 if none
async function _getLastLine(synctexPath, inputFilePath) {
  let content
  try {
    content = await gunzip(await fsPromises.readFile(synctexPath), {
      maxOutputLength: MAX_SYNCTEX_SIZE,
    })
  } catch (err) {
    logger.warn({ err, synctexPath }, 'could not read SyncTeX file of a page')
    return 0
  }
  const text = content.toString('latin1')
  const path = Buffer.from(Path.normalize(inputFilePath)).toString('latin1')
  const tags = new Set()
  for (const [, tag, input] of text.matchAll(/^Input:(\d+):(.+)$/gm)) {
    if (Path.normalize(input) === path) tags.add(tag)
  }
  let last = 0
  // such as "h1,42:4736286,5328281:0,0,0": source file 1, line 42
  for (const [, tag, line] of text.matchAll(/^[^\d\n](\d+),(\d+)/gm)) {
    if (tags.has(tag)) last = Math.max(last, parseInt(line, 10))
  }
  return last
}

async function _checkFileExists(dir, filename) {
  try {
    await fsPromises.stat(dir)
  } catch (error) {
    if (error.code === 'ENOENT') {
      throw new Errors.NotFoundError('no output directory')
    }
    throw error
  }

  const file = Path.join(dir, filename)
  let stats
  try {
    stats = await fsPromises.lstat(file)
  } catch (error) {
    if (error.code === 'ENOENT') {
      throw new Errors.NotFoundError('no output file')
    }
    throw error
  }
  if (!stats.isFile()) {
    throw new Error('not a file')
  }
}

async function _runSynctex(projectId, userId, command, opts) {
  const { imageName, editorId, buildId, compileFromClsiCache } = opts

  if (imageName && !_isImageNameAllowed(imageName)) {
    throw new Errors.InvalidParameter('invalid image')
  }
  if (editorId && !/^[a-f0-9-]+$/.test(editorId)) {
    throw new Errors.InvalidParameter('invalid editorId')
  }
  if (buildId && !OutputCacheManager.BUILD_REGEX.test(buildId)) {
    throw new Errors.InvalidParameter('invalid buildId')
  }

  const outputDir = getOutputDir(projectId, userId)
  const runInOutputDir = buildId && CommandRunner.canRunSyncTeXInOutputDir()

  const directory = runInOutputDir
    ? Path.join(outputDir, OutputCacheManager.CACHE_SUBDIR, buildId)
    : getCompileDir(projectId, userId)
  const compileName = getCompileName(projectId, userId)
  const compileGroup = runInOutputDir ? 'synctex-output' : 'synctex'
  const defaultImageName =
    Settings.clsi && Settings.clsi.docker && Settings.clsi.docker.image
  // eslint-disable-next-line @typescript-eslint/return-await
  return await OutputCacheManager.promises.queueDirOperation(
    outputDir,
    /**
     * @return {Promise<{stdout: string, downloadedFromCache: boolean}>}
     */
    async () => {
      let downloadedFromCache = false
      try {
        await _checkFileExists(directory, 'output.synctex.gz')
        if (compileFromClsiCache) {
          try {
            await _checkFileExists(directory, 'output.log')
          } catch (err) {
            if (err instanceof Errors.NotFoundError) downloadedFromCache = true
          }
        }
      } catch (err) {
        if (
          err instanceof Errors.NotFoundError &&
          compileFromClsiCache &&
          editorId &&
          buildId
        ) {
          try {
            downloadedFromCache =
              await downloadOutputDotSynctexFromCompileCache(
                projectId,
                userId,
                editorId,
                buildId,
                directory
              )
          } catch (err) {
            logger.warn(
              { err, projectId, userId, editorId, buildId },
              'failed to download output.synctex.gz from clsi-cache'
            )
          }
          await _checkFileExists(directory, 'output.synctex.gz')
        } else {
          throw err
        }
      }
      try {
        const { stdout } = await _runHelper(
          compileName,
          command,
          directory,
          imageName || defaultImageName,
          compileGroup
        )
        return {
          stdout,
          downloadedFromCache,
        }
      } catch (error) {
        throw OError.tag(error, 'error running synctex', {
          command,
          projectId,
          userId,
        })
      }
    }
  )
}

async function _syncResourcesForWordcount(
  projectId,
  userId,
  filename,
  compileDir,
  request,
  isNewCompileDir
) {
  // Always write, rather than skipping when the root file is already there:
  // texcount reads every included file, so they all have to be current.
  const lock = LockManager.acquire(compileDir)
  try {
    if (isNewCompileDir && request.compileFromClsiCache) {
      // We are bootstrapping the compile dir on this clsi. Restore the cached
      // outputs too, so the next compile does not start from scratch.
      // Not without the lock: a compile must not run meanwhile.
      try {
        await downloadLatestCompileCache(projectId, userId, compileDir)
      } catch (err) {
        logger.warn(
          { err, projectId, userId },
          'failed to populate compile dir from cache'
        )
      }
    }
    Metrics.inc('wordcount_sync_resources')
    if (request.isCompileFromHistory) {
      await HistoryResourceWriter.syncResourcesToDisk(
        projectId,
        userId,
        request,
        compileDir,
        {}, // timings
        {} // stats
      )
    } else {
      await ResourceWriter.promises.syncResourcesToDisk(request, compileDir)
    }
  } catch (err) {
    if (err instanceof Errors.MissingUpdatesError) throw err
    throw OError.tag(err, 'error syncing resources for wordcount', {
      projectId,
      userId,
      filename,
    })
  } finally {
    lock.release()
  }
}

async function wordcount(projectId, userId, filename, image, request) {
  logger.debug({ projectId, userId, filename, image }, 'running wordcount')
  const filePath = `$COMPILE_DIR/${filename}`
  const command = ['texcount', '-nocol', '-inc', filePath]
  const compileDir = getCompileDir(projectId, userId)
  const compileName = getCompileName(projectId, userId)
  const compileGroup = 'wordcount'

  if (image && !_isImageNameAllowed(image)) {
    throw new Errors.InvalidParameter('invalid image')
  }

  let isNewCompileDir
  try {
    isNewCompileDir =
      (await fsPromises.mkdir(compileDir, { recursive: true })) === compileDir
  } catch (err) {
    throw OError.tag(err, 'error ensuring dir for wordcount', {
      projectId,
      userId,
      filename,
    })
  }

  if (request) {
    await _syncResourcesForWordcount(
      projectId,
      userId,
      filename,
      compileDir,
      request,
      isNewCompileDir
    )
  }

  try {
    const { stdout } = await _runHelper(
      compileName,
      command,
      compileDir,
      image,
      compileGroup
    )
    const results = _parseWordcountFromOutput(stdout)
    logger.debug(
      { projectId, userId, wordcount: results },
      'word count results'
    )
    return results
  } catch (err) {
    throw OError.tag(err, 'error reading word count output', {
      command,
      compileDir,
      projectId,
      userId,
    })
  }
}

function _parseWordcountFromOutput(output) {
  const results = {
    encode: '',
    textWords: 0,
    headWords: 0,
    outside: 0,
    headers: 0,
    elements: 0,
    mathInline: 0,
    mathDisplay: 0,
    errors: 0,
    messages: '',
  }
  for (const line of output.split('\n')) {
    const [data, info] = line.split(':')
    if (data.indexOf('Encoding') > -1) {
      results.encode = info.trim()
    }
    if (data.indexOf('in text') > -1) {
      results.textWords = parseInt(info, 10)
    }
    if (data.indexOf('in head') > -1) {
      results.headWords = parseInt(info, 10)
    }
    if (data.indexOf('outside') > -1) {
      results.outside = parseInt(info, 10)
    }
    if (data.indexOf('of head') > -1) {
      results.headers = parseInt(info, 10)
    }
    if (data.indexOf('Number of floats/tables/figures') > -1) {
      results.elements = parseInt(info, 10)
    }
    if (data.indexOf('Number of math inlines') > -1) {
      results.mathInline = parseInt(info, 10)
    }
    if (data.indexOf('Number of math displayed') > -1) {
      results.mathDisplay = parseInt(info, 10)
    }
    if (data === '(errors') {
      // errors reported as (errors:123)
      results.errors = parseInt(info, 10)
    }
    if (line.indexOf('!!! ') > -1) {
      // errors logged as !!! message !!!
      results.messages += line + '\n'
    }
  }
  return results
}

function _getAllowedImages() {
  return Settings.clsi?.docker?.allowedImages
}

function _isImageNameAllowed(imageName) {
  // only the sandboxed runner picks an image, see RequestParser
  if (Settings.clsi?.dockerRunner !== true) {
    return true
  }
  const allowedImages = _getAllowedImages()
  return !allowedImages || allowedImages.includes(imageName)
}

// Variants are images built on top of a base image, tagged with a suffix, eg
// texlive-full:2026.1.checkpointing is the checkpointing variant of
// texlive-full:2026.1. Returns the settings needed to compile the request on
// the variant its options call for: the image to run and the environment that
// image needs. Falls back to the requested image when no variant applies, or
// when the variant is not available on this host.
function _getImageVariantSettings(request) {
  const { imageName } = request

  // Typst has one image for all its versions
  if (request.compiler === 'typst') {
    const { typstVersion } = request
    return {
      imageName: Settings.clsi?.docker?.typstImage ?? imageName,
      env: typstVersion ? { TYPST_VERSION: typstVersion } : {},
    }
  }

  // checkpointing compiles run on the checkpointing variant of the image
  if (request.enableCheckpoint) {
    const checkpointingImageName = `${imageName}.checkpointing`
    if (imageName && _getAllowedImages()?.includes(checkpointingImageName)) {
      return {
        imageName: checkpointingImageName,
        env: { ENABLE_CHECKPOINT: '1' },
      }
    }
    // variant either doesnt exist when it should, or user was able to make a request they shouldnt be able to
    logger.error(
      {
        projectId: request.project_id,
        userId: request.user_id,
        imageName,
      },
      'no checkpointing variant available for image, compiling without it'
    )
  }

  return { imageName, env: {} }
}

function _emitMetrics(request, status, stats, timings) {
  if (request.metricsOpts.path === 'clsi-perf') {
    ClsiMetrics.e2eCompileDurationClsiPerfSeconds.set(
      { variant: request.metricsOpts.method },
      timings.compileE2E / 1000
    )
  }
  if (shouldSkipMetrics(request)) {
    return
  }

  // find the image tag to log it as a metric, e.g. 2015.1
  let tag = 'default'
  if (request.imageName != null) {
    const match = request.imageName.match(/:(.*)/)
    if (match != null) {
      tag = match[1]
    }
  }

  const runs = stats.latexmk?.['latexmk-rule-times']
  let passes = 0
  if (runs != null) {
    let cumulativeRuleTimeMs = 0
    for (const run of runs) {
      if (LATEX_PASSES_RULES.has(run.rule)) {
        passes += 1
      }

      const rule = KNOWN_LATEXMK_RULES.has(run.rule) ? run.rule : 'other'
      ClsiMetrics.latexmkRuleDurationSeconds.observe(
        {
          group: request.compileGroup,
          rule,
        },
        run.time_ms / 1000
      )
      cumulativeRuleTimeMs += run.time_ms
    }

    const totalTimeMs = stats.latexmk?.['latexmk-time']?.total
    if (totalTimeMs != null) {
      ClsiMetrics.latexmkRuleDurationSeconds.observe(
        { group: request.compileGroup, rule: 'overhead' },
        (totalTimeMs - cumulativeRuleTimeMs) / 1000
      )
    }
  }

  const imgTimings = stats.latexmk?.['latexmk-img-times']
  if (imgTimings != null) {
    for (const timing of imgTimings) {
      ClsiMetrics.imageProcessingDurationSeconds.observe(
        {
          group: request.compileGroup,
          type: timing.type,
        },
        timing.time_ms / 1000
      )
    }
  }

  ClsiMetrics.compilesTotal.inc({
    status,
    engine: request.compiler,
    image: tag,
    compile: request.metricsOpts.compile,
    group: request.compileGroup,
    draft: request.draft ? 'true' : 'false',
    stop_on_first_error: request.stopOnFirstError ? 'true' : 'false',
    passes,
    type: request.syncType,
    png2pdf: request.png2pdf ? 'true' : 'false',
  })

  if (timings.sync != null) {
    ClsiMetrics.syncResourcesDurationSeconds.observe(
      {
        type: request.syncType,
        compile: request.metricsOpts.compile,
        group: request.compileGroup,
      },
      timings.sync / 1000
    )
  }

  if (timings.compile != null) {
    ClsiMetrics.compileDurationSeconds.observe(
      {
        status,
        engine: request.compiler,
        compile: request.metricsOpts.compile,
        group: request.compileGroup,
        passes: passes === 0 ? 'none' : passes === 1 ? 'single' : 'multiple',
      },
      timings.compile / 1000
    )
  }

  if (timings.output != null) {
    ClsiMetrics.processOutputFilesDurationSeconds.observe(
      {
        compile: request.metricsOpts.compile,
        group: request.compileGroup,
      },
      timings.output / 1000
    )
  }

  if (timings.compileE2E != null) {
    ClsiMetrics.e2eCompileDurationSeconds.observe(
      {
        compileFromHistory: request.isCompileFromHistory,
        compile: request.metricsOpts.compile,
        group: request.compileGroup,
      },
      timings.compileE2E / 1000
    )
  }
}

export default {
  doCompileWithLock: callbackify(doCompileWithLock),
  stopCompile: callbackify(stopCompile),
  clearProject: callbackify(clearProject),
  clearExpiredProjects: callbackify(clearExpiredProjects),
  syncFromCode: callbackifyMultiResult(syncFromCode, [
    'codePositions',
    'downloadedFromCache',
  ]),
  syncFromPdf: callbackifyMultiResult(syncFromPdf, [
    'pdfPositions',
    'downloadedFromCache',
  ]),
  wordcount: callbackify(wordcount),
  promises: {
    doCompileWithLock,
    stopCompile,
    clearProject,
    clearExpiredProjects,
    syncFromCode,
    syncFromPdf,
    wordcount,
  },
}
