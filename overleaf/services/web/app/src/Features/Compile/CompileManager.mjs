import Crypto from 'node:crypto'
import Settings from '@overleaf/settings'
import RedisWrapper from '../../infrastructure/RedisWrapper.mjs'
import ProjectGetter from '../Project/ProjectGetter.mjs'
import ProjectRootDocManager from '../Project/ProjectRootDocManager.mjs'
import UserGetter from '../User/UserGetter.mjs'
import ClsiManager from './ClsiManager.mjs'
import { trackCompile } from './CompileStats.mjs'
import { hasPhitexAccess } from './PhitexAccess.mjs'
import { canUseTypst } from './TypstAccess.mjs'
import Metrics from '@overleaf/metrics'
import { RateLimiter } from '../../infrastructure/RateLimiter.mjs'
import { callbackify, callbackifyMultiResult } from '@overleaf/promise-utils'
import Errors from '../Errors/Errors.js'
let CompileManager
const rclient = RedisWrapper.client('clsi_recently_compiled')

function instrumentWithTimer(fn, key) {
  return async (...args) => {
    const timer = new Metrics.Timer(key)
    try {
      return await fn(...args)
    } finally {
      timer.done()
    }
  }
}

function generateBuildId() {
  return `${Date.now().toString(16)}-${Crypto.randomBytes(8).toString('hex')}`
}

async function compile(projectId, userId, options = {}) {
  // A compile of the pages on screen has its own limit instead of the checks
  // for whole-document compiles.
  const isPageRequest = Boolean(
    options.currentPageCompile && options.currentPages
  )
  // So has PhiTeX, which only typesets what an edit changes
  const usesPhitex = await _usesPhitex(projectId, options.compiler)
  const isPhitex = usesPhitex && !isPageRequest
  if (isPhitex) {
    if (!(await CompileManager._checkPhitexLimit(userId || projectId))) {
      return { status: 'too-recently-compiled', outputFiles: [] }
    }
  } else if (isPageRequest) {
    if (!(await CompileManager._checkPageCompileLimit(userId))) {
      return { status: 'page-unavailable', outputFiles: [] }
    }
    delete options.populateClsiCache
  } else {
    const recentlyCompiled = await CompileManager._checkIfRecentlyCompiled(
      projectId,
      userId
    )
    if (recentlyCompiled) {
      return { status: 'too-recently-compiled', outputFiles: [] }
    }

    try {
      const canCompile = await CompileManager._checkIfAutoCompileLimitHasBeenHit(
        options.isAutoCompile,
        'everyone'
      )
      if (!canCompile) {
        return { status: 'autocompile-backoff', outputFiles: [] }
      }
    } catch (error) {
      return { status: 'autocompile-backoff', outputFiles: [] }
    }
  }

  if (!options.rootResourcePath) {
    const result =
      await ProjectRootDocManager.promises.ensureRootDocumentIsValid(projectId)
    if (result) {
      options.rootDoc_id = result.rootDocId
      options.rootResourcePath = result.rootResourcePath.replace(/^\//, '')
    } else {
      return {
        status: 'validation-problems',
        validationProblems: { mainFile: 'no main file specified' },
        outputFiles: [],
      }
    }
  }

  // Generate the buildId ahead of fetching the project content from redis/mongo so that the buildId's timestamp is before any lastUpdated date.
  options.buildId = generateBuildId()

  const project = await ProjectGetter.promises.getProject(projectId, {
    // _getProjectCompileLimits
    owner_ref: 1,
    fromV1TemplateId: 1,
    // _build_request
    compiler: 1,
    imageName: 1,
    typstVersion: 1,
    'overleaf.history.id': 1,
    ...(options.compileFromHistory ? {} : { rootDoc_id: 1, rootFolder: 1 }),
  })
  if (project == null) {
    throw new Errors.NotFoundError(`project does not exist: ${projectId}`)
  }
  // a site admin may have switched PhiTeX off for the owner, and Typst may be
  // turned off for the site or for the owner
  const refused = usesPhitex ? [] : ['phitex']
  if (
    (options.compiler === 'typst' || project.compiler === 'typst') &&
    !(await canUseTypst(project.owner_ref))
  ) {
    refused.push('typst')
  }
  if (refused.includes(options.compiler)) delete options.compiler
  if (refused.includes(project.compiler)) {
    project.compiler = Settings.defaultLatexCompiler
    // a build from the history and a retry read the project again
    if (!Settings.safeCompilers.includes(options.compiler)) {
      options.compiler = Settings.defaultLatexCompiler
    }
  }
  const limits = await _getProjectCompileLimits(project)
  options.onCompileLimits?.(limits)
  for (const key in limits) {
    const value = limits[key]
    options[key] = value
  }

  try {
    const canCompile = await CompileManager._checkCompileGroupAutoCompileLimit(
      options.isAutoCompile && !isPageRequest && !isPhitex,
      limits.compileGroup
    )
    if (!canCompile) {
      return { status: 'autocompile-backoff', outputFiles: [] }
    }
  } catch (error) {
    return { message: 'autocompile-backoff', outputFiles: [] }
  }

  // only pass userId down to clsi if this is a per-user compile
  const compileAsUser = Settings.disablePerUserCompiles ? undefined : userId
  const {
    status,
    outputFiles,
    clsiServerId,
    validationProblems,
    stats,
    timings,
    outputUrlPrefix,
    buildId,
    clsiCacheShard,
    baseHistoryVersion,
    instanceType,
    currentPages,
    currentPageCompileReason,
  } = await (isPageRequest
    ? // page compiles are not counted in the compile statistics
      ClsiManager.promises.sendRequest(project, projectId, compileAsUser, options)
    : trackCompile(userId, options, () =>
        ClsiManager.promises.sendRequest(project, projectId, compileAsUser, options)
      ))

  return {
    status,
    outputFiles,
    clsiServerId,
    limits,
    validationProblems,
    stats,
    timings,
    outputUrlPrefix,
    buildId,
    clsiCacheShard,
    baseHistoryVersion,
    instanceType,
    ...(currentPages && { currentPages }),
    ...(currentPageCompileReason && { currentPageCompileReason }),
  }
}

const instrumentedCompile = instrumentWithTimer(compile, 'editor.compile')

async function _usesPhitex(projectId, compiler) {
  if (!Settings.safeCompilers.includes('phitex')) return false
  const project = await ProjectGetter.promises.getProject(projectId, {
    compiler: 1,
    owner_ref: 1,
  })
  // as in ClsiManager, the compiler of a request comes first
  if (!Settings.safeCompilers.includes(compiler)) compiler = project?.compiler
  if (!project || compiler !== 'phitex') return false
  return await hasPhitexAccess(project.owner_ref)
}

async function getProjectCompileLimits(projectId) {
  const project = await ProjectGetter.promises.getProject(projectId, {
    owner_ref: 1,
    fromV1TemplateId: 1,
  })
  return _getProjectCompileLimits(project)
}

async function _getProjectCompileLimits(project) {
  if (!project) {
    throw new Error('project not found')
  }
  const limits = await _getUserCompileLimits(project.owner_ref)
  if (
    limits.timeout !== -1 &&
    Settings.overrideCompileTimeForTemplate != null &&
    project.fromV1TemplateId === Settings.overrideCompileTimeForTemplate
  ) {
    limits.timeout = Math.max(limits.timeout, 20)
  }
  return limits
}

async function _getUserCompileLimits(userId) {
  const owner = await UserGetter.promises.getUser(userId, {
    _id: 1,
    alphaProgram: 1,
    analyticsId: 1,
    betaProgram: 1,
    features: 1,
  })

  const ownerFeatures = (owner && owner.features) || {}
  // put alpha users into their own compile group
  if (owner && owner.alphaProgram) {
    ownerFeatures.compileGroup = 'alpha'
  }

  const compileGroup =
    ownerFeatures.compileGroup || Settings.defaultFeatures.compileGroup
  let timeout =
    ownerFeatures.compileTimeout || Settings.defaultFeatures.compileTimeout
  if (!Number.isFinite(timeout) || (timeout <= 0 && timeout !== -1)) {
    timeout = Settings.defaultFeatures.compileTimeout
  }
  const limits = {
    timeout,
    compileGroup,
    compileBackendClass:
      compileGroup === 'standard'
        ? Settings.apis.clsi.standardCompileBackendClass
        : Settings.apis.clsi.priorityCompileBackendClass,
    ownerAnalyticsId: owner.analyticsId,
  }

  return limits
}

async function wordCount(
  projectId,
  userId,
  file,
  clsiserverid,
  rootResourcePath
) {
  const limits =
    await CompileManager.promises.getProjectCompileLimits(projectId)
  return await ClsiManager.promises.wordCount(
    projectId,
    userId,
    file,
    limits,
    clsiserverid,
    { rootResourcePath }
  )
}

async function syncTeX(
  projectId,
  userId,
  { direction, compileFromClsiCache, validatedOptions, clsiServerId }
) {
  const project = await ProjectGetter.promises.getProject(projectId, {
    owner_ref: 1,
    imageName: 1,
    fromV1TemplateId: 1,
  })
  const limits = await _getProjectCompileLimits(project)
  const { imageName } = project
  return await ClsiManager.promises.syncTeX(projectId, userId, {
    direction,
    limits,
    imageName,
    compileFromClsiCache,
    validatedOptions,
    clsiServerId,
  })
}

async function stopCompile(projectId, userId) {
  const limits =
    await CompileManager.promises.getProjectCompileLimits(projectId)

  return await ClsiManager.promises.stopCompile(projectId, userId, limits)
}

async function deleteAuxFiles(projectId, userId, clsiserverid) {
  const limits =
    await CompileManager.promises.getProjectCompileLimits(projectId)

  return await ClsiManager.promises.deleteAuxFiles(
    projectId,
    userId,
    limits,
    clsiserverid
  )
}

export default CompileManager = {
  promises: {
    compile: instrumentedCompile,
    deleteAuxFiles,
    getProjectCompileLimits,
    stopCompile,
    wordCount,
    syncTeX,
    _getUserCompileLimits,
  },
  compile: callbackifyMultiResult(instrumentedCompile, [
    'status',
    'outputFiles',
    'clsiServerId',
    'limits',
    'validationProblems',
    'stats',
    'timings',
    'outputUrlPrefix',
    'buildId',
    'clsiCacheShard',
    'instanceType',
  ]),

  stopCompile: callbackify(stopCompile),

  deleteAuxFiles: callbackify(deleteAuxFiles),

  getProjectCompileLimits: callbackify(getProjectCompileLimits),

  COMPILE_DELAY: 1, // seconds
  async _checkIfRecentlyCompiled(projectId, userId) {
    const key = `compile:${projectId}:${userId}`
    const ok = await rclient.set(key, true, 'EX', this.COMPILE_DELAY, 'NX')
    return ok !== 'OK'
  },

  _checkPhitexLimit(userId) {
    return CompileManager._checkPageCompileLimit(userId, phitexRateLimiter)
  },

  async _checkPageCompileLimit(userId, rateLimiter = pageCompileRateLimiter) {
    try {
      await rateLimiter.consume(userId, 1, { method: 'userId' })
      return true
    } catch (e) {
      // as for auto compiles, an error counts as the limit
      return false
    }
  },

  async _checkCompileGroupAutoCompileLimit(isAutoCompile, compileGroup) {
    if (!isAutoCompile) {
      return true
    }
    if (compileGroup === 'standard') {
      // apply extra limits to the standard compile group
      return await CompileManager._checkIfAutoCompileLimitHasBeenHit(
        isAutoCompile,
        compileGroup
      )
    } else {
      Metrics.inc(`auto-compile-${compileGroup}`)
      return true
    }
  }, // always allow priority group users to compile

  async _checkIfAutoCompileLimitHasBeenHit(isAutoCompile, compileGroup) {
    if (!isAutoCompile) {
      return true
    }
    Metrics.inc(`auto-compile-${compileGroup}`)
    const rateLimiter = getAutoCompileRateLimiter(compileGroup)
    try {
      await rateLimiter.consume('global', 1, { method: 'global' })
      return true
    } catch (e) {
      // Don't differentiate between errors and rate limits. Silently trigger
      // the rate limit if there's an error consuming the points.
      Metrics.inc(`auto-compile-${compileGroup}-limited`)
      return false
    }
  },

  wordCount: callbackify(wordCount),
  syncTeX: callbackify(syncTeX),
}

const pageCompileRateLimiter = new RateLimiter('current-page-compile', {
  points: 60,
  duration: 20,
})

// The editor compiles at most four times a second while the user types
const phitexRateLimiter = new RateLimiter('phitex-compile', {
  points: 100,
  duration: 20,
})

const autoCompileRateLimiters = new Map()
function getAutoCompileRateLimiter(compileGroup) {
  let rateLimiter = autoCompileRateLimiters.get(compileGroup)
  if (rateLimiter == null) {
    rateLimiter = new RateLimiter(`auto-compile:${compileGroup}`, {
      points: Settings.rateLimit.autoCompile[compileGroup] || 25,
      duration: 20,
    })
    autoCompileRateLimiters.set(compileGroup, rateLimiter)
  }
  return rateLimiter
}
