// The only place the agent tools reach into core (app/src/Features). Every
// project read is checked against AuthorizationManager for the user that
// started the tool call, every write or settings change is checked again per
// call, and writes, settings changes and compiles are written to the audit log.
//
// The calling user and project come from a per-call scope (AsyncLocalStorage),
// so the tool code keeps its plain `(projectId, ...)` calls. A call with no
// scope fails closed.
import { AsyncLocalStorage } from 'node:async_hooks'
import fs from 'node:fs/promises'
import logger from '@overleaf/logger'
import Settings from '@overleaf/settings'
import { fetchJson } from '@overleaf/fetch-utils'
import AuthorizationManager from '../../../../app/src/Features/Authorization/AuthorizationManager.mjs'
import DocstoreManager from '../../../../app/src/Features/Docstore/DocstoreManager.mjs'
import DocumentUpdaterHandler from '../../../../app/src/Features/DocumentUpdater/DocumentUpdaterHandler.mjs'
import ProjectEntityHandler from '../../../../app/src/Features/Project/ProjectEntityHandler.mjs'
import ProjectGetter from '../../../../app/src/Features/Project/ProjectGetter.mjs'
import ProjectHelper from '../../../../app/src/Features/Project/ProjectHelper.mjs'
import ProjectOptionsHandler from '../../../../app/src/Features/Project/ProjectOptionsHandler.mjs'
import EditorController from '../../../../app/src/Features/Editor/EditorController.mjs'
import CompileManager from '../../../../app/src/Features/Compile/CompileManager.mjs'
import ClsiManager from '../../../../app/src/Features/Compile/ClsiManager.mjs'
import HistoryManager from '../../../../app/src/Features/History/HistoryManager.mjs'
import FileWriter from '../../../../app/src/infrastructure/FileWriter.mjs'
import { getAdminFeatureOverride } from '../../../../app/src/Features/Subscription/AdminFeatureOverride.mjs'
import { User } from '../../../../app/src/models/User.mjs'
import { CollaboratorError } from '../../../collaboration/app/src/CollaboratorTools.mjs'
import CommentService from '../../../collaboration/app/src/CommentService.mjs'
import ReviewService from '../../../collaboration/app/src/ReviewService.mjs'
import * as CrossReferencesAccess from '../../../cross-references/app/src/CrossReferencesAccess.mjs'
import { getIndex } from '../../../cross-references/app/src/ProjectIndex.mjs'
import * as Rename from '../../../cross-references/app/src/Rename.mjs'
import { docHash } from '../../../git-sync/app/src/ProjectContentIO.mjs'
import * as LibraryManager from '../../../references/app/src/LibraryManager.mjs'
import { matchTokensOf } from '../../../references/app/src/MatchTokens.mjs'
import * as ReferencesAccess from '../../../references/app/src/ReferencesAccess.mjs'
import { fromRoot } from './AiAssistProjectPath.mjs'
import {
  inspectPdfPage,
  overviewPdfPages,
  searchPdfText,
  highlightSourceInPdf,
  PdfPageError,
  PDF_PAGE_ERRORS,
  REGIONS,
  resolveBlock,
} from '../../../../app/src/Features/PdfInspection/PdfPageInspector.mjs'
import {
  diffBuilds,
  rememberBuildPages,
} from '../../../../app/src/Features/PdfInspection/PdfVisualDiff.mjs'
import { inspectCompiledStyle } from '../../../../app/src/Features/PdfInspection/PdfStyleInspector.mjs'
import {
  buildFingerprint,
  digestContent,
  diffFingerprints,
} from '../../../../app/src/Features/PdfInspection/BuildFingerprint.mjs'

// A positive read check is reused for a tool run so a long run does not query
// Mongo on every call. Writes are never cached.
const READ_CACHE_TTL_MS = 30_000

const scopeStore = new AsyncLocalStorage()

// Positive read checks, keyed by user and project, shared by the calls of a run.
const readOkUntil = new Map()
const MAX_READ_CACHE_ENTRIES = 1000
function rememberReadOk(key) {
  if (readOkUntil.size >= MAX_READ_CACHE_ENTRIES) readOkUntil.clear()
  readOkUntil.set(key, Date.now() + READ_CACHE_TTL_MS)
}

/** Runs fn with the project and user every gateway call in it is checked for. */
export function runInProjectScope({ projectId, userId, runId }, fn) {
  if (!projectId || !userId) {
    throw new Error('A tool call needs a project and a user')
  }
  return scopeStore.run(
    {
      projectId: String(projectId),
      userId: String(userId),
      runId: runId ?? null,
    },
    fn
  )
}

function currentScope() {
  const scope = scopeStore.getStore()
  if (!scope) throw new Error('AI tool call has no project scope')
  return scope
}

/**
 * Throws an Error with code 'accessRevoked' unless userId may do `level`
 * ('read' or 'write') on the project.
 */
export async function assertProjectAccess(projectId, userId, level) {
  let allowed
  if (level === 'read') {
    allowed = await AuthorizationManager.promises.canUserReadProject(
      userId,
      projectId,
      undefined
    )
  } else if (level === 'write') {
    allowed = await AuthorizationManager.promises.canUserWriteProjectContent(
      userId,
      projectId,
      undefined
    )
  } else {
    throw new Error(`Unknown access level: ${level}`)
  }
  if (!allowed) {
    const err = new Error(`Access to project ${projectId} was revoked`)
    err.code = 'accessRevoked'
    throw err
  }
}

async function checkRead(projectId) {
  const scope = currentScope()
  const pid = String(projectId ?? scope.projectId)
  if (pid !== scope.projectId) {
    const err = new Error('Tool call tried to reach another project')
    err.code = 'accessRevoked'
    throw err
  }
  const key = `${scope.userId}:${pid}`
  const until = readOkUntil.get(key)
  if (until && until > Date.now()) return
  await assertProjectAccess(pid, scope.userId, 'read')
  rememberReadOk(key)
}

/** Read check for the project in the current scope, for code that serves cached data. */
export function checkProjectRead() {
  return checkRead(currentScope().projectId)
}

async function checkWrite(projectId, op, target) {
  const scope = currentScope()
  const pid = String(projectId ?? scope.projectId)
  if (pid !== scope.projectId) {
    const err = new Error('Tool call tried to reach another project')
    err.code = 'accessRevoked'
    throw err
  }
  await assertProjectAccess(pid, scope.userId, 'write')
  logMutation(scope, op, target)
}

function logMutation(scope, op, target) {
  logger.info(
    {
      runId: scope.runId ?? undefined,
      projectId: scope.projectId,
      userId: scope.userId,
      op,
      path: target ?? undefined,
    },
    'ai-assist project mutation'
  )
}

/** Wraps a core promise-returning function behind a read check, with an audit line when `op` is given. */
function read(fn, { op } = {}) {
  return async (projectId, ...rest) => {
    await checkRead(projectId)
    if (op) logMutation(currentScope(), op)
    return fn(projectId, ...rest)
  }
}

/** Wraps a core promise-returning function behind a write check and audit line. */
function write(op, fn, { targetIndex = -1 } = {}) {
  return async (projectId, ...rest) => {
    const target = targetIndex >= 0 ? rest[targetIndex] : undefined
    await checkWrite(projectId, op, target)
    return fn(projectId, ...rest)
  }
}

/** Callback-style core function as a promise (the callback is the last argument). */
function callbackAsPromise(fn) {
  return (...args) =>
    new Promise((resolve, reject) => {
      fn(...args, (err, result) => (err ? reject(err) : resolve(result)))
    })
}

/**
 * Whether what the user of the scope types is saved as tracked changes. Then
 * what the tools write for them is, too.
 */
async function isTrackingUser() {
  const { projectId, userId } = currentScope()
  const project = await ProjectGetter.promises.getProject(projectId, {
    track_changes: 1,
  })
  return ProjectHelper.isTrackChangesEnabledForUser(
    project?.track_changes,
    userId
  )
}

// Document updater: the live text of the project's documents.
const docUpdater = {
  getDocument: read((projectId, docId, fromVersion) =>
    DocumentUpdaterHandler.promises.getDocument(projectId, docId, fromVersion)
  ),
  // Writes the live doc. `docId` is the audit target. `isTracked` in the
  // result: the change waits in the review panel.
  setDocument: async (projectId, docId, userId, lines, source, expectedVersion) => {
    await checkWrite(projectId, 'setDocument', docId)
    const isTracked = await isTrackingUser()
    const result = await DocumentUpdaterHandler.promises.setDocument(
      projectId,
      docId,
      userId,
      lines,
      source,
      isTracked,
      expectedVersion
    )
    return { ...result, isTracked }
  },
  flushProjectToMongo: read(projectId =>
    DocumentUpdaterHandler.promises.flushProjectToMongo(projectId)
  ),
  // The version that each document has in storage, by document id
  getStoredVersions: read(async projectId => {
    const docs = await DocstoreManager.promises.getAllDocVersions(projectId)
    return new Map(docs.map(({ _id, version }) => [String(_id), version]))
  }),
}

const entityHandler = {
  // Ids and paths only: getAllDocs also loads the text of every document
  getAllDocPaths: read(async projectId => {
    const { docs } = await ProjectEntityHandler.promises.getAllEntities(projectId)
    return docs.map(({ path, doc }) => ({ _id: doc._id, name: doc.name, path }))
  }),
  // Docs, uploaded files and folders, without their text
  getAllEntities: read(projectId =>
    ProjectEntityHandler.promises.getAllEntities(projectId)
  ),
  getAllDocs: read(projectId => ProjectEntityHandler.promises.getAllDocs(projectId)),
  getAllFiles: read(projectId => ProjectEntityHandler.promises.getAllFiles(projectId)),
}

const projectGetter = {
  getProject: read((projectId, projection) =>
    ProjectGetter.promises.getProject(projectId, projection)
  ),
}

const editorPromises = {
  upsertDocWithPath: write(
    'upsertDocWithPath',
    (projectId, path, lines, source, userId) =>
      EditorController.promises.upsertDocWithPath(
        projectId,
        fromRoot(path),
        lines,
        source,
        userId
      ),
    { targetIndex: 0 }
  ),
  // Creates the folders that are missing, and gives the last one
  mkdirp: write(
    'mkdirp',
    (projectId, path, userId) =>
      EditorController.promises.mkdirp(projectId, path, userId),
    { targetIndex: 0 }
  ),
  moveEntity: write(
    'moveEntity',
    (projectId, entityId, folderId, entityType, userId, source) =>
      EditorController.promises.moveEntity(
        projectId,
        entityId,
        folderId,
        entityType,
        userId,
        source
      ),
    { targetIndex: 0 }
  ),
  renameEntity: write(
    'renameEntity',
    (projectId, entityId, entityType, newName, userId, source) =>
      EditorController.promises.renameEntity(
        projectId,
        entityId,
        entityType,
        newName,
        userId,
        source
      ),
    { targetIndex: 0 }
  ),
  // `expected` is what the file was when it was looked at: its id, and the
  // lines of a document or the hash of an uploaded file. Core compares them
  // under the lock that it deletes with.
  deleteEntityWithPath: write(
    'deleteEntityWithPath',
    (projectId, path, source, userId, { id, lines, hash }) =>
      EditorController.promises.deleteEntityWithPath(
        projectId,
        path,
        source,
        userId,
        { id, hash: lines ? docHash(lines) : `file:${hash}` }
      ),
    { targetIndex: 0 }
  ),
  setCompiler: write('setCompiler', (projectId, compiler) =>
    EditorController.promises.setCompiler(projectId, compiler)
  ),
  setImageName: write('setImageName', (projectId, imageName) =>
    EditorController.promises.setImageName(projectId, imageName)
  ),
  setTypstVersion: write('setTypstVersion', (projectId, typstVersion) =>
    EditorController.promises.setTypstVersion(projectId, typstVersion)
  ),
  setRootDoc: write('setRootDoc', (projectId, rootDocId) =>
    EditorController.promises.setRootDoc(projectId, rootDocId)
  ),
}

const editorController = {
  promises: editorPromises,
  // Callback style, as EditorController.addDoc is. Checked like the promise
  // wrappers.
  addDoc: (projectId, folderId, docName, docLines, source, userId, callback) => {
    checkWrite(projectId, 'addDoc', docName)
      .then(() =>
        callbackAsPromise(EditorController.addDoc)(
          projectId,
          folderId,
          docName,
          docLines,
          source,
          userId
        )
      )
      .then(
        doc => callback(null, doc),
        err => callback(err)
      )
  },
  setRootDoc: (projectId, rootDocId, callback) => {
    checkWrite(projectId, 'setRootDoc', rootDocId)
      .then(() => EditorController.promises.setRootDoc(projectId, rootDocId))
      .then(
        () => callback(null),
        err => callback(err)
      )
  },
}

const projectOptionsHandler = {
  setCompiler: write('setCompiler', (projectId, compiler) =>
    ProjectOptionsHandler.promises.setCompiler(projectId, compiler)
  ),
  setImageName: write('setImageName', (projectId, imageName) =>
    ProjectOptionsHandler.promises.setImageName(projectId, imageName)
  ),
}

// Compiling needs read access only, as in the editor's own compile routes
const compileManager = {
  compile: read(
    (projectId, userId, options) =>
      CompileManager.promises.compile(projectId, userId, options),
    { op: 'compile' }
  ),
  deleteAuxFiles: read(
    (projectId, userId, limits) =>
      CompileManager.promises.deleteAuxFiles(projectId, userId, limits),
    { op: 'deleteAuxFiles' }
  ),
}

const clsiManager = {
  getOutputFileStream: read(
    (projectId, userId, clsiServerId, buildId, path) =>
      ClsiManager.promises.getOutputFileStream(
        projectId,
        userId,
        clsiServerId,
        buildId,
        path
      )
  ),
}

// The editor settings of the signed-in user, and nothing else of the account:
// no email, password hash, role or token is ever loaded for a tool.
const userModel = {
  // Returns the query, as the model does: callers add select() and exec()
  findById: userId => {
    const scope = currentScope()
    if (String(userId ?? '') !== scope.userId) {
      const err = new Error('Tool call tried to reach another user')
      err.code = 'accessRevoked'
      throw err
    }
    return User.findById(userId, { ace: 1 })
  },
}

// Comments and tracked changes. The collaboration module's services check what
// the user may do, as its routes do, so a Reviewer can use them. The project
// and the user always come from the scope.
function collaboratorRead(fn) {
  return async args => {
    const { projectId, userId } = currentScope()
    await checkRead(projectId)
    return fn({ ...args, projectId, userId })
  }
}

function collaboratorWrite(op, fn) {
  return async args => {
    const scope = currentScope()
    await checkRead(scope.projectId)
    logMutation(scope, op, args.path ?? args.threadId)
    return fn({ ...args, projectId: scope.projectId, userId: scope.userId })
  }
}

const collaborator = {
  listComments: collaboratorRead(CommentService.listComments),
  previewComment: (action, args) =>
    collaboratorRead(scoped => CommentService.previewComment(action, scoped))(
      args
    ),
  addComment: collaboratorWrite('addComment', CommentService.addComment),
  replyToComment: collaboratorWrite(
    'replyToComment',
    CommentService.replyToComment
  ),
  resolveComment: collaboratorWrite(
    'resolveComment',
    CommentService.resolveComment
  ),
  listReviews: collaboratorRead(ReviewService.listReviews),
  addReview: collaboratorWrite('addReview', args =>
    ReviewService.addReview({ ...args, source: 'ai-assist' })
  ),
}

// Version history. Like the editor's history view, it is closed to people who
// opened the project through a read-only link.
async function fetchHistory(path, query, signal) {
  const { projectId, userId } = currentScope()
  await checkRead(projectId)
  if (
    await AuthorizationManager.promises.isRestrictedUserForProject(
      userId,
      projectId,
      null
    )
  ) {
    throw new Error(
      'This user opened the project through a view-only link, which does not give access to its history. Tell the user.'
    )
  }
  const url = new URL(
    `${Settings.apis.project_history.url}/project/${projectId}/${path}`
  )
  for (const [name, value] of Object.entries(query)) {
    if (value !== undefined) url.searchParams.set(name, String(value))
  }
  const body = await fetchJson(url, {
    headers: { 'X-User-Id': userId },
    signal,
  })
  return HistoryManager.promises.injectUserDetails(body)
}

const history = {
  /** One page of updates, newest first: `{ updates, nextBeforeTimestamp? }`. */
  getUpdates: ({ before, minCount, signal }) =>
    fetchHistory('updates', { min_count: minCount, before }, signal),
  /** One document's chunks between two versions: `{ diff }`. */
  getDiff: ({ path, from, to, signal }) =>
    fetchHistory('diff', { pathname: path, from, to }, signal),
}

// Labels, citation keys and macros. The rename is always made as the user of
// the scope.
const crossReferences = {
  hasAccess: () => CrossReferencesAccess.hasAccess(currentScope().userId),
  getIndex: read(projectId => getIndex(projectId, { force: true })),
  preview: read((projectId, change) =>
    Rename.preview(projectId, change, { withText: true })
  ),
  apply: write('renameSymbol', async (projectId, change) => {
    const isTracked = await isTrackingUser()
    const result = await Rename.apply(projectId, currentScope().userId, {
      ...change,
      trackChanges: isTracked,
    })
    return { ...result, isTracked }
  }),
}

// The Library of the user of the scope, and never of another one
const library = {
  hasAccess: async () =>
    (await ReferencesAccess.getAccess(currentScope().userId)).library === true,
  /** The entries that match, with every field. `total` counts at most 200. */
  search: async (query, { limit }) => {
    const { userId } = currentScope()
    const hits = await LibraryManager.searchLibrary(userId, query, {
      limit: 200,
    })
    const entries = await Promise.all(
      hits.slice(0, limit).map(({ id }) => LibraryManager.getEntry(userId, id))
    )
    return {
      total: hits.length,
      entries: entries.map(({ type, key, fields }) => ({
        type,
        key,
        fields: LibraryManager.fieldsToRecord(fields),
      })),
    }
  },
}

/** Puts an uploaded file back from the project's history, only at a free path. */
export const restoreUploadedFile = write(
  'restoreUploadedFile',
  async (projectId, path, { hash, linkedFileData }) => {
    const { stream } = await HistoryManager.promises.requestBlobWithProjectId(
      projectId,
      hash
    )
    const fsPath = await FileWriter.promises.writeStreamToDisk(
      projectId,
      stream
    )
    try {
      return await EditorController.promises.upsertFileWithPath(
        projectId,
        fromRoot(path),
        fsPath,
        linkedFileData ?? null,
        'ai-assist',
        currentScope().userId,
        'new'
      )
    } finally {
      await fs.rm(fsPath, { force: true })
    }
  },
  { targetIndex: 0 }
)

// PDF builds: a read of compile output for one project. The inspectors take
// the project in their options object.
function pdfRead(fn) {
  return async options => {
    await checkRead(options?.projectId)
    return fn(options)
  }
}

const pdfPageInspector = {
  inspect: pdfRead(inspectPdfPage),
  overview: pdfRead(overviewPdfPages),
  search: pdfRead(searchPdfText),
  highlight: pdfRead(highlightSourceInPdf),
}

const pdfStyleInspector = {
  inspect: pdfRead(options => inspectCompiledStyle(options)),
}

const pdfVisualDiff = {
  diff: pdfRead(options => diffBuilds(options)),
  remember: pdfRead(options => rememberBuildPages(options)),
}

/**
 * The core handlers the tools use, in the shape AiAssistTools takes them.
 * Pass an object with the same keys to AiAssistTools to test without core.
 */
export const projectGateway = {
  docUpdater,
  entityHandler,
  projectGetter,
  editorController,
  compileManager,
  clsiManager,
  projectOptionsHandler,
  userModel,
  pdfPageInspector,
  pdfStyleInspector,
  pdfVisualDiff,
  collaborator,
  history,
  crossReferences,
  library,
}

// Pure helpers and error classes from core. They touch no project data, so
// they are re-exported here rather than imported by the tools.
export {
  CollaboratorError,
  PdfPageError,
  PDF_PAGE_ERRORS,
  REGIONS,
  resolveBlock,
  buildFingerprint,
  digestContent,
  diffFingerprints,
  matchTokensOf,
}

// A site admin's switch for one account, not project data
export { getAdminFeatureOverride }

export default projectGateway
