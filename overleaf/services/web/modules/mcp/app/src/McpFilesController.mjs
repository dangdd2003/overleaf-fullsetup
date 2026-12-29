import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { pipeline } from 'node:stream/promises'
import Settings from '@overleaf/settings'
import logger from '@overleaf/logger'
import { promiseMapWithLimit } from '@overleaf/promise-utils'
import ProjectGetter from '../../../../app/src/Features/Project/ProjectGetter.mjs'
import ProjectEntityHandler from '../../../../app/src/Features/Project/ProjectEntityHandler.mjs'
import ProjectZipStreamManager from '../../../../app/src/Features/Downloads/ProjectZipStreamManager.mjs'
import AuthorizationManager from '../../../../app/src/Features/Authorization/AuthorizationManager.mjs'
import HistoryManager from '../../../../app/src/Features/History/HistoryManager.mjs'
import DocstoreManager from '../../../../app/src/Features/Docstore/DocstoreManager.mjs'
import DocumentUpdaterHandler from '../../../../app/src/Features/DocumentUpdater/DocumentUpdaterHandler.mjs'
import EditorController from '../../../../app/src/Features/Editor/EditorController.mjs'
import { docHash } from '../../../git-sync/app/src/ProjectContentIO.mjs'
import Errors from '../../../../app/src/Features/Errors/Errors.js'
import McpErrors from './McpErrors.mjs'
import { MAX_BINARY_BYTES, limitBinaryStream, tooLargeMessage } from './McpBinaryLimit.mjs'
import McpUrlFetcher from './McpUrlFetcher.mjs'
import { regexSearchLines } from './McpRegexSearch.mjs'
import {
  hasDotSegment,
  invalid,
  isTrueParam,
  parseIntParam,
  splitLines,
} from './McpRequestParams.mjs'

// Most projects a single multi-project zip may bundle. Each one costs an access
// check and a flush, so the count is bounded.
const MAX_ZIP_PROJECTS = 500
// Paths one batch document read may ask for.
const MAX_BATCH_DOCS = 200
// Documents fetched at a time while searching a project without a regex.
const SEARCH_BATCH_SIZE = 10
// Caps on search parameters, so one request cannot ask for an unbounded reply.
const MAX_SEARCH_MATCHES = 500
const MAX_SEARCH_CONTEXT_LINES = 20
const MAX_SEARCH_QUERY_CHARS = 1000
// The longest path a project can hold (SafePath), and so the longest glob
const MAX_PATH_CHARS = 1024
// Character pairs that one search for similar paths may compare
const MAX_SUGGEST_WORK = 20_000_000
// Document text copied into the regex worker for one search. A larger project
// is refused, and the caller is told to narrow the search with path or glob.
const MAX_REGEX_SEARCH_CHARS = 16 * 1024 * 1024

const MIME_TYPES = {
  '.tex': 'application/x-tex',
  '.latex': 'application/x-latex',
  '.bib': 'application/x-bibtex',
  '.cls': 'text/x-tex',
  '.sty': 'text/x-tex',
  '.bst': 'text/x-tex',
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.eps': 'application/postscript',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.json': 'application/json',
  '.zip': 'application/zip',
  '.tar': 'application/x-tar',
  '.gz': 'application/gzip',
  '.csv': 'text/csv',
}

function lookupMimeType(filename) {
  const ext = path.extname(filename).toLowerCase()
  return MIME_TYPES[ext] || null
}

/**
 * Canonical project path: a leading slash, forward slashes, no empty or '.'
 * segments and no trailing slash. A '..' segment is kept so the write paths
 * still refuse it; the MCP adapter resolves those before calling here.
 */
function normalise(p) {
  const segments = []
  for (const segment of String(p || '').replace(/\\/g, '/').split('/')) {
    if (segment === '' || segment === '.') continue
    segments.push(segment)
  }
  return '/' + segments.join('/')
}

/** Every normalised path across the given entity lists. */
function pathsOf(...lists) {
  return lists.flat().map(entity => normalise(entity.path))
}

/**
 * An existing folder that a folder path names in a different letter case, or
 * null. Upstream folder creation folds case, so a write through such a path
 * would land in that folder, while the MCP's exact-match lookups would miss
 * it. The MCP refuses instead.
 *
 * @param {string} folderPath a normalised folder path
 * @param {Array<{path: string}>} folders every folder in the project
 */
function caseVariantFolder(folderPath, folders) {
  const exact = new Set(folders.map(f => normalise(f.path)))
  const segments = folderPath.split('/').filter(Boolean)
  for (let i = 1; i <= segments.length; i++) {
    const prefix = '/' + segments.slice(0, i).join('/')
    if (exact.has(prefix)) continue
    // The first folder that does not exist exactly decides it: anything below
    // it is new, so only this level can be a case variant.
    const variant = [...exact].find(p => p.toLowerCase() === prefix.toLowerCase())
    return variant ?? null
  }
  return null
}

function folderCaseConflict(res, target, variant) {
  return McpErrors.send(
    res,
    McpErrors.CODES.CONFLICT,
    `a folder named ${variant} already exists, and ${target} differs from it only in letter case`,
    {
      hint: `Use ${variant} exactly as it is named in the project.`,
      details: { folder: variant },
    }
  )
}

/** Bytes of binary files in a project. They do not compress, so this bounds a zip from below. */
async function binaryBytes(projectId) {
  const { files } = await ProjectEntityHandler.promises.getAllEntities(projectId)
  return files.reduce((sum, f) => sum + (f.file?.size || 0), 0)
}

/**
 * Content-Disposition for a download. Node refuses header values containing
 * characters above U+00FF, so a name such as "bảng.png" needs the RFC 5987
 * `filename*` parameter alongside an ASCII fallback.
 */
function attachmentHeader(filename) {
  const fallback = filename.replace(/[^\x20-\x7e]|["\\]/g, '_')
  if (fallback === filename) {
    return `attachment; filename="${filename}"`
  }
  const encoded = encodeURIComponent(filename).replace(
    /['()*]/g,
    c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`
  )
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`
}

function setDownloadHeaders(res, filename, fallbackType) {
  const contentType = lookupMimeType(filename) || fallbackType
  res.contentType(contentType)
  res.setHeader('Content-Disposition', attachmentHeader(filename))
}

function linesOrBlank(lines) {
  return Array.isArray(lines) && lines.length > 0 ? lines : ['']
}

function byPath(a, b) {
  return a.path < b.path ? -1 : a.path > b.path ? 1 : 0
}

/** Levenshtein distance, two rows at a time. */
function editDistance(a, b) {
  let previous = Array.from({ length: b.length + 1 }, (_, j) => j)
  for (let i = 1; i <= a.length; i++) {
    const current = [i]
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      current[j] = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + cost)
    }
    previous = current
  }
  return previous[b.length]
}

/**
 * The paths closest to a path that did not match, for a not_found reply.
 * Case-insensitive; a prefix match ('/intro' for '/intro.tex') ranks first.
 *
 * @param {string} target the normalised path that was asked for
 * @param {string[]} paths every normalised path in the project
 * @returns {string[]} at most `limit` paths, closest first
 */
export function suggestPaths(target, paths, limit = 5) {
  if (target.length > MAX_PATH_CHARS) return []
  let work = MAX_SUGGEST_WORK
  const want = target.toLowerCase()
  const wantBase = path.basename(want)
  const threshold = Math.max(2, Math.ceil(wantBase.length * 0.4))
  const scored = []
  for (const candidate of new Set(paths)) {
    const lower = candidate.toLowerCase()
    const lowerBase = path.basename(lower)
    if (
      !lower.startsWith(want) &&
      Math.abs(lower.length - want.length) > threshold &&
      Math.abs(lowerBase.length - wantBase.length) > threshold
    ) {
      continue
    }
    work -= lower.length * want.length + lowerBase.length * wantBase.length
    if (work < 0) break
    let distance = Math.min(
      editDistance(lower, want),
      editDistance(lowerBase, wantBase)
    )
    if (lower.startsWith(want)) distance = Math.min(distance, 1)
    if (distance <= threshold) scored.push({ path: candidate, distance })
  }
  return scored
    .sort((a, b) => a.distance - b.distance || a.path.localeCompare(b.path))
    .slice(0, limit)
    .map(entry => entry.path)
}

/** Send a not_found reply that names the closest real paths, when there are any. */
function notFound(res, target, paths) {
  const candidates = suggestPaths(target, paths)
  return McpErrors.send(res, McpErrors.CODES.NOT_FOUND, `no document or file at ${target}`, {
    hint: candidates.length
      ? 'Retry with one of details.candidates, or call list_files for the exact paths.'
      : 'Call list_files to find the exact path.',
    details: candidates.length ? { candidates } : undefined,
  })
}

/**
 * Compile a glob into a predicate over normalised paths; see the adapter's
 * globMatcher. Walks a small NFA instead of a regex built from the user's
 * `*`s, so matching is O(path x pattern) and cannot backtrack.
 */
function globMatcher(glob) {
  const pattern = normalise(glob).slice(1).toLowerCase()
  const states = []
  const notSlash = c => c !== '/'
  const anyChar = () => true
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i]
    const at = states.length
    if (ch === '*' && pattern[i + 1] === '*') {
      if (pattern[i + 2] === '/') {
        // `**/`: nothing, or anything ending in a slash
        states.push({ skip: [at + 1, at + 3] })
        states.push({ loop: anyChar, skip: [at + 2] })
        states.push({ step: c => c === '/' })
        i += 2
      } else {
        states.push({ loop: anyChar, skip: [at + 1] })
        i += 1
      }
    } else if (ch === '*') {
      states.push({ loop: notSlash, skip: [at + 1] })
    } else if (ch === '?') {
      states.push({ step: notSlash })
    } else {
      states.push({ step: c => c === ch })
    }
  }
  const accept = states.length
  const addClosed = (live, start) => {
    const stack = [start]
    while (stack.length) {
      const state = stack.pop()
      if (live[state] === 1) continue
      live[state] = 1
      for (const next of states[state]?.skip ?? []) stack.push(next)
    }
  }
  const fullPath = pattern.includes('/')
  let live = new Uint8Array(accept + 1)
  let next = new Uint8Array(accept + 1)
  return candidatePath => {
    const subject = (fullPath ? candidatePath.slice(1) : path.basename(candidatePath)).toLowerCase()
    live.fill(0)
    addClosed(live, 0)
    for (const c of subject) {
      next.fill(0)
      let any = false
      for (let state = 0; state < accept; state++) {
        if (live[state] === 0) continue
        const { step, loop } = states[state]
        if (step?.(c)) {
          addClosed(next, state + 1)
          any = true
        }
        if (loop?.(c)) {
          addClosed(next, state)
          any = true
        }
      }
      if (!any) return false
      const tmp = live
      live = next
      next = tmp
    }
    return live[accept] === 1
  }
}

/** The project's tree and root document, from one read. */
async function entitiesWithRootDoc(projectId) {
  const project = await ProjectGetter.promises.getProject(projectId, {
    rootFolder: 1,
    rootDoc_id: 1,
  })
  if (!project) throw new Errors.NotFoundError('project not found')
  return { ...ProjectEntityHandler.getAllEntitiesFromProject(project), project }
}

async function getTree(req, res) {
  const projectId = req.params.projectId
  const { docs, files, folders, project } = await entitiesWithRootDoc(projectId)
  const rootDocId = project.rootDoc_id?.toString()
  const rootDoc = rootDocId
    ? docs.find(d => d.doc._id.toString() === rootDocId)
    : undefined
  res.json({
    docs: docs.map(d => ({
      path: normalise(d.path),
      id: d.doc._id.toString(),
    })),
    files: files.map(f => ({
      path: normalise(f.path),
      id: f.file._id.toString(),
      ...(typeof f.file.size === 'number' ? { size: f.file.size } : {}),
    })),
    folders: folders
      .map(f => ({ path: normalise(f.path), id: f.folder._id.toString() }))
      .filter(f => f.path !== '/'),
    rootDocPath: rootDoc ? normalise(rootDoc.path) : null,
  })
}

// Edits wait in the document updater before they are saved. Docstore only has
// them once they are flushed, so every read of a document starts with one.
async function readDocLines(projectId, docId) {
  await DocumentUpdaterHandler.promises.flushDocToMongo(projectId, docId)
  const { lines } = await DocstoreManager.promises.getDoc(projectId, docId)
  return lines
}

async function getDoc(req, res) {
  const projectId = req.params.projectId
  const target = normalise(req.query?.path)
  const { docs, files } = await ProjectEntityHandler.promises.getAllEntities(
    projectId
  )
  const match = docs.find(d => normalise(d.path) === target)
  if (!match) {
    if (files.some(f => normalise(f.path) === target)) {
      return McpErrors.send(
        res,
        McpErrors.CODES.VALIDATION,
        `${target} is a binary file, not a text document`,
        { hint: 'Use download_file for images, PDFs and other binary files.' }
      )
    }
    return notFound(res, target, pathsOf(docs, files))
  }
  const lines = await readDocLines(projectId, match.doc._id)
  const all = Array.isArray(lines) && lines.length > 0 ? lines : ['']
  const total = all.length
  const start = parseIntParam(req.query?.startLine, 1, { min: 1 })
  const requestedEnd = parseIntParam(req.query?.endLine, total, { min: 1 })
  if (start === null || requestedEnd === null) {
    return McpErrors.send(
      res,
      McpErrors.CODES.VALIDATION,
      'startLine and endLine must be positive integers'
    )
  }
  if (start > total) {
    return McpErrors.send(
      res,
      McpErrors.CODES.VALIDATION,
      `startLine ${start} is past the end of ${target} (${total} lines)`,
      {
        hint: 'Use a startLine between 1 and totalLines.',
        details: { totalLines: total },
      }
    )
  }
  const end = Math.min(requestedEnd, total)
  if (end < start) {
    return McpErrors.send(
      res,
      McpErrors.CODES.VALIDATION,
      'endLine must not be before startLine'
    )
  }
  res.json({
    path: target,
    content: all.slice(start - 1, end).join('\n'),
    totalLines: total,
    startLine: start,
    endLine: end,
    // The expectedHash for a write, over the whole document rather than the range.
    hash: contentHash(all),
  })
}

/**
 * Read many documents in one request. `paths` lists them (answered in that
 * order); without `paths`, `ext` selects every document with that extension
 * and neither selects the whole project. `startLine` and `endLine` apply to
 * each document. A document whose range starts past its end gets an `error`
 * entry instead of content.
 */
async function readDocs(req, res) {
  const projectId = req.params.projectId
  const body = req.body || {}
  // null counts as absent, so a client may send every field it has.
  const paths = body.paths ?? undefined
  const ext = body.ext ?? undefined
  if (
    paths !== undefined &&
    (!Array.isArray(paths) ||
      paths.some(p => typeof p !== 'string' || p.trim() === ''))
  ) {
    return invalid(res, 'paths must be an array of non-empty strings')
  }
  if (Array.isArray(paths) && paths.length > MAX_BATCH_DOCS) {
    return invalid(res, `at most ${MAX_BATCH_DOCS} paths per request`)
  }
  const extName = typeof ext === 'string' ? ext.trim().replace(/^\./, '') : ''
  if (ext !== undefined && extName === '') {
    return invalid(res, 'ext must be a non-empty string')
  }
  const start = parseIntParam(body.startLine, 1, { min: 1 })
  const requestedEnd = parseIntParam(body.endLine, Infinity, { min: 1 })
  if (start === null || requestedEnd === null) {
    return invalid(res, 'startLine and endLine must be positive integers')
  }
  if (requestedEnd < start) {
    return invalid(res, 'endLine must not be before startLine')
  }
  const targetPaths = Array.isArray(paths) ? paths.map(normalise) : null
  if (targetPaths?.some(hasDotSegment)) {
    return invalid(res, 'paths must not contain .. segments')
  }

  const { docs, files } = await ProjectEntityHandler.promises.getAllEntities(
    projectId
  )
  const binaryPaths = new Set(files.map(f => normalise(f.path)))
  const selected = []
  const missing = []
  if (targetPaths) {
    const docByPath = new Map(docs.map(d => [normalise(d.path), d]))
    for (const target of targetPaths) {
      const match = docByPath.get(target)
      if (match) {
        selected.push({ path: target, doc: match.doc })
      } else {
        missing.push({
          path: target,
          reason: binaryPaths.has(target) ? 'binary' : 'not_found',
        })
      }
    }
  } else {
    const suffix = ext === undefined ? '' : '.' + extName.toLowerCase()
    for (const d of docs) {
      const docPath = normalise(d.path)
      if (suffix && !docPath.toLowerCase().endsWith(suffix)) continue
      selected.push({ path: docPath, doc: d.doc })
    }
    selected.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  }

  // Every document's lines come from one docstore call; ids it misses are
  // fetched one by one.
  const linesById = new Map()
  if (selected.length > 0) {
    await DocumentUpdaterHandler.promises.flushProjectToMongo(projectId)
    const all = await DocstoreManager.promises.getAllDocs(projectId)
    for (const d of all || []) linesById.set(String(d._id), d.lines)
    const absent = [
      ...new Set(
        selected.map(s => s.doc._id.toString()).filter(id => !linesById.has(id))
      ),
    ]
    const fetched = await promiseMapWithLimit(
      SEARCH_BATCH_SIZE,
      absent,
      id => DocstoreManager.promises.getDoc(projectId, id)
    )
    absent.forEach((id, i) => linesById.set(id, fetched[i]?.lines))
  }

  const documents = selected.map(({ path: docPath, doc }) => {
    const lines = linesById.get(doc._id.toString())
    const all = Array.isArray(lines) && lines.length > 0 ? lines : ['']
    const total = all.length
    if (start > total) {
      return {
        path: docPath,
        totalLines: total,
        error: `startLine ${start} is past the end (${total} lines)`,
      }
    }
    const end = Math.min(requestedEnd, total)
    return {
      path: docPath,
      content: all.slice(start - 1, end).join('\n'),
      totalLines: total,
      startLine: start,
      endLine: end,
      hash: contentHash(all),
    }
  })
  res.json({ documents, missing })
}

/**
 * SHA-256 of a document's text, as lines joined by newlines. Edit clients send
 * the hash of what they read, so a write made on a stale read is refused.
 */
export function contentHash(lines) {
  return crypto.createHash('sha256').update(lines.join('\n')).digest('hex')
}

async function writeDoc(req, res) {
  const { path: docPath, content, expectedHash } = req.body || {}
  if (!docPath || typeof content !== 'string') {
    return McpErrors.send(
      res,
      McpErrors.CODES.VALIDATION,
      'path and content are required'
    )
  }
  if (expectedHash != null && typeof expectedHash !== 'string') {
    return McpErrors.send(
      res,
      McpErrors.CODES.VALIDATION,
      'expectedHash must be a string'
    )
  }
  const target = normalise(docPath)
  if (hasDotSegment(target)) {
    return McpErrors.send(res, McpErrors.CODES.VALIDATION, 'invalid path')
  }
  const projectId = req.params.projectId
  const { docs, files, folders } =
    await ProjectEntityHandler.promises.getAllEntities(projectId)
  if (files.some(f => normalise(f.path) === target)) {
    return McpErrors.send(
      res,
      McpErrors.CODES.CONFLICT,
      `a binary file already exists at ${target}`,
      { hint: 'Delete it with delete_file, or choose another path.' }
    )
  }
  const variant = caseVariantFolder(path.dirname(target), folders)
  if (variant) return folderCaseConflict(res, target, variant)
  const existing = docs.find(d => normalise(d.path) === target)
  let previousLineCount
  let expected
  if (existing) {
    const previous = await readDocLines(projectId, existing.doc._id)
    previousLineCount = Array.isArray(previous) ? previous.length : 0
    if (expectedHash != null) {
      const current = Array.isArray(previous) && previous.length > 0 ? previous : ['']
      if (contentHash(current) !== expectedHash) {
        return McpErrors.send(
          res,
          McpErrors.CODES.CONFLICT,
          `${target} changed since it was read; nothing was written`,
          { hint: 'Read the document again, reapply the edit, then write it.' }
        )
      }
      // Checked again under the document's lock, for an edit made meanwhile
      expected = { id: String(existing.doc._id), hash: docHash(current) }
    }
  } else if (expectedHash != null) {
    return McpErrors.send(
      res,
      McpErrors.CODES.CONFLICT,
      `${target} no longer exists; nothing was written`,
      { hint: 'Check the path with list_files, then create the document.' }
    )
  }
  const lines = splitLines(content)
  let doc
  try {
    ;({ doc } = await EditorController.promises.upsertDocWithPath(
      projectId,
      target,
      lines,
      'mcp',
      req.mcpUserId,
      ...(expected ? [expected] : [])
    ))
  } catch (err) {
    if (!(err instanceof Errors.UploadConflictError)) throw err
    return McpErrors.send(
      res,
      McpErrors.CODES.CONFLICT,
      `${target} changed since it was read; nothing was written`,
      { hint: 'Read the document again, reapply the edit, then write it.' }
    )
  }
  const docId = doc?._id || doc?.id
  res.json({
    status: 'ok',
    docId: docId ? docId.toString() : undefined,
    created: !existing,
    lineCount: lines.length,
    previousLineCount,
  })
}

async function createFolder(req, res) {
  const { path: folderPath } = req.body || {}
  if (!folderPath || typeof folderPath !== 'string') {
    return McpErrors.send(res, McpErrors.CODES.VALIDATION, 'path is required')
  }
  const target = normalise(folderPath)
  if (hasDotSegment(target)) {
    return McpErrors.send(res, McpErrors.CODES.VALIDATION, 'invalid path')
  }
  const { folders } = await ProjectEntityHandler.promises.getAllEntities(
    req.params.projectId
  )
  const variant = caseVariantFolder(target, folders)
  if (variant) return folderCaseConflict(res, target, variant)
  await EditorController.promises.mkdirp(
    req.params.projectId,
    target,
    req.mcpUserId
  )
  res.json({ status: 'ok' })
}

async function moveEntity(req, res) {
  const { oldPath, newPath } = req.body || {}
  if (!oldPath || !newPath) {
    return McpErrors.send(
      res,
      McpErrors.CODES.VALIDATION,
      'oldPath and newPath are required'
    )
  }
  const projectId = req.params.projectId
  const from = normalise(oldPath)
  const to = normalise(newPath)
  if (from === to) {
    return res.json({ status: 'ok' })
  }
  // The root is in the folder list, so without this guard it would be matched
  // and moved or renamed like any other folder.
  if (from === '/') {
    return McpErrors.send(
      res,
      McpErrors.CODES.VALIDATION,
      'the project root cannot be moved or renamed'
    )
  }
  if (hasDotSegment(to)) {
    return McpErrors.send(
      res,
      McpErrors.CODES.VALIDATION,
      'invalid target path'
    )
  }

  const { docs, files, folders } =
    await ProjectEntityHandler.promises.getAllEntities(projectId)

  const targetExists =
    docs.some(d => normalise(d.path) === to) ||
    files.some(f => normalise(f.path) === to) ||
    folders.some(f => normalise(f.path) === to)
  if (targetExists) {
    return McpErrors.send(
      res,
      McpErrors.CODES.CONFLICT,
      `destination ${to} already exists`,
      { hint: 'Choose another newPath, or delete the existing entry first.' }
    )
  }

  let entityId, entityType
  const doc = docs.find(d => normalise(d.path) === from)
  const file = files.find(f => normalise(f.path) === from)
  const folder = folders.find(f => normalise(f.path) === from)
  if (doc) {
    entityId = doc.doc._id
    entityType = 'doc'
  } else if (file) {
    entityId = file.file._id
    entityType = 'file'
  } else if (folder) {
    entityId = folder.folder._id
    entityType = 'folder'
  } else {
    return notFound(res, from, pathsOf(docs, files, folders))
  }

  const srcFolderPath = normalise(path.dirname(from))
  const srcFolder = folders.find(f => normalise(f.path) === srcFolderPath)
  const srcFolderId = srcFolder?.folder?._id?.toString()

  const destFolderPath = normalise(path.dirname(to))
  const newName = path.basename(to)
  const folderToCheck = entityType === 'folder' ? to : destFolderPath
  const variant = caseVariantFolder(folderToCheck, folders)
  if (variant) return folderCaseConflict(res, folderToCheck, variant)

  let destFolder = folders.find(f => normalise(f.path) === destFolderPath)
  if (!destFolder) {
    const { lastFolder } = await EditorController.promises.mkdirp(
      projectId,
      destFolderPath,
      req.mcpUserId
    )
    destFolder = { folder: lastFolder }
  }

  const movedFolders = srcFolderPath !== destFolderPath
  const renamed = path.basename(from) !== newName

  if (movedFolders) {
    await EditorController.promises.moveEntity(
      projectId,
      entityId.toString(),
      destFolder.folder._id.toString(),
      entityType,
      req.mcpUserId,
      'mcp'
    )
  }
  if (renamed) {
    try {
      await EditorController.promises.renameEntity(
        projectId,
        entityId.toString(),
        entityType,
        newName,
        req.mcpUserId,
        'mcp'
      )
    } catch (renameErr) {
      if (movedFolders && srcFolderId) {
        try {
          await EditorController.promises.moveEntity(
            projectId,
            entityId.toString(),
            srcFolderId,
            entityType,
            req.mcpUserId,
            'mcp'
          )
        } catch {
          // ignore rollback error to propagate rename failure
        }
      }
      throw renameErr
    }
  }
  res.json({ status: 'ok' })
}

async function uploadFile(req, res) {
  const { path: target, contentBase64, url } = req.body || {}
  const overwrite = isTrueParam(req.body?.overwrite)
  if (!target || typeof target !== 'string') {
    return McpErrors.send(res, McpErrors.CODES.VALIDATION, 'path is required')
  }
  if (
    (contentBase64 != null && typeof contentBase64 !== 'string') ||
    (url != null && typeof url !== 'string')
  ) {
    return McpErrors.send(
      res,
      McpErrors.CODES.VALIDATION,
      'contentBase64 and url must be strings'
    )
  }

  const norm = normalise(target)
  if (hasDotSegment(norm)) {
    return McpErrors.send(res, McpErrors.CODES.VALIDATION, 'invalid path')
  }

  // Checked before the content is decoded or fetched. Replacing a text document
  // with a binary file drops its text, so that needs an explicit overwrite.
  const projectId = req.params.projectId
  const { docs, folders } =
    await ProjectEntityHandler.promises.getAllEntities(projectId)
  const variant = caseVariantFolder(path.dirname(norm), folders)
  if (variant) return folderCaseConflict(res, norm, variant)
  if (!overwrite && docs.some(d => normalise(d.path) === norm)) {
    return McpErrors.send(
      res,
      McpErrors.CODES.CONFLICT,
      `a text document already exists at ${norm}`,
      {
        hint: 'Uploading a binary file would replace the document and lose its text. Pass "overwrite": true to replace it, or choose another path.',
      }
    )
  }

  let buffer
  if (contentBase64 != null) {
    // The JSON body is capped by the 70 MB limit.
    buffer = Buffer.from(String(contentBase64), 'base64')
    if (buffer.length > Settings.maxUploadSize) {
      return McpErrors.send(res, McpErrors.CODES.VALIDATION, 'file is too large')
    }
  } else if (url != null) {
    try {
      ;({ buffer } = await McpUrlFetcher.fetchToBuffer(String(url), {
        maxBytes: Settings.maxUploadSize,
      }))
    } catch (err) {
      return McpErrors.send(
        res,
        McpErrors.CODES.VALIDATION,
        `url fetch rejected: ${err.info?.code || 'error'}`
      )
    }
  } else {
    return McpErrors.send(
      res,
      McpErrors.CODES.VALIDATION,
      'contentBase64 or url is required'
    )
  }

  const tmp = path.join(
    os.tmpdir(),
    `mcp-upload-${Date.now()}-${crypto.randomBytes(8).toString('hex')}`
  )
  await fs.writeFile(tmp, buffer)
  try {
    const { file } = await EditorController.promises.upsertFileWithPath(
      projectId,
      norm,
      tmp,
      null,
      'mcp',
      req.mcpUserId
    )
    res.json({ status: 'ok', path: norm, fileId: file?._id?.toString() })
  } finally {
    await fs.unlink(tmp).catch(() => {})
  }
}

async function downloadProjectZip(req, res) {
  const { projectId } = req.params
  const project = await ProjectGetter.promises.getProject(projectId, {
    name: 1,
  })
  if (!project) {
    return McpErrors.send(res, McpErrors.CODES.NOT_FOUND)
  }

  await DocumentUpdaterHandler.promises.flushProjectToMongo(projectId)

  // Refused before headers are sent: once streaming starts, the cap can only
  // cut the zip off, and the client never sees the error envelope.
  const bytes = await binaryBytes(projectId)
  if (bytes > MAX_BINARY_BYTES) {
    return McpErrors.send(
      res,
      McpErrors.CODES.TOO_LARGE,
      tooLargeMessage(bytes)
    )
  }

  const safeName = (project.name || 'project').replace(/[^a-zA-Z0-9_\-.]/g, '_')
  ProjectZipStreamManager.createZipStreamForProject(
    projectId,
    false,
    null,
    (error, stream) => {
      if (error) {
        return McpErrors.send(res, McpErrors.CODES.UPSTREAM)
      }
      res.contentType('application/zip')
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="${safeName}.zip"`
      )
      pipeline(stream, limitBinaryStream(), res).catch(() => {})
    }
  )
}

/**
 * Name a multi-project bundle after the moment it was exported.
 *
 * A bundle has no project name to borrow, so the export time identifies it,
 * written the way someone reading their downloads folder would want to read
 * it. It keeps the dashboard's "Overleaf Projects (N items)" phrasing, dates
 * first so the names still sort chronologically, and says UTC out loud
 * because the server has no idea what clock the reader is on. The clock uses
 * hyphens rather than colons: a colon is illegal in a Windows filename.
 *
 * e.g. Overleaf Projects 2026-09-21 14-25-30 UTC (3 projects).zip
 */
function bundleFilename(count, now = new Date()) {
  const [date, clock] = now
    .toISOString()
    .replace(/\.\d+Z$/, '')
    .split('T')
  return `Overleaf Projects ${date} ${clock.replace(/:/g, '-')} UTC (${count} project${count === 1 ? '' : 's'}).zip`
}

async function downloadMultipleProjectsZip(req, res) {
  let projectIds = req.body?.projectIds || req.query?.projectIds
  if (typeof projectIds === 'string') {
    projectIds = projectIds
      .split(',')
      .map(s => s.trim())
      .filter(Boolean)
  }
  // Every id must be a plain string. An object here (e.g. {"$ne": null}) would
  // reach the Mongo queries below as an operator and match arbitrary projects.
  if (
    !Array.isArray(projectIds) ||
    projectIds.length === 0 ||
    projectIds.some(pid => typeof pid !== 'string' || !pid)
  ) {
    return McpErrors.send(
      res,
      McpErrors.CODES.VALIDATION,
      'projectIds must be a non-empty array of project IDs'
    )
  }
  if (projectIds.length > MAX_ZIP_PROJECTS) {
    return McpErrors.send(
      res,
      McpErrors.CODES.VALIDATION,
      `at most ${MAX_ZIP_PROJECTS} projects can be bundled in one zip`
    )
  }
  const readable = await Promise.all(
    projectIds.map(pid =>
      AuthorizationManager.promises.canUserReadProject(req.mcpUserId, pid, null)
    )
  )
  const denied = projectIds.find((_, i) => !readable[i])
  if (denied !== undefined) {
    return McpErrors.send(
      res,
      McpErrors.CODES.NOT_FOUND,
      `project not found or access denied: ${denied}`
    )
  }

  await promiseMapWithLimit(5, projectIds, pid =>
    DocumentUpdaterHandler.promises.flushProjectToMongo(pid)
  )

  // Refused before headers are sent (see downloadProjectZip).
  const sizes = await promiseMapWithLimit(5, projectIds, binaryBytes)
  const totalBytes = sizes.reduce((sum, n) => sum + n, 0)
  if (totalBytes > MAX_BINARY_BYTES) {
    return McpErrors.send(
      res,
      McpErrors.CODES.TOO_LARGE,
      tooLargeMessage(totalBytes)
    )
  }

  ProjectZipStreamManager.createZipStreamForMultipleProjects(
    projectIds,
    false,
    (error, stream) => {
      if (error) {
        return McpErrors.send(res, McpErrors.CODES.UPSTREAM)
      }
      res.contentType('application/zip')
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="${bundleFilename(projectIds.length)}"`
      )
      pipeline(stream, limitBinaryStream(), res).catch(() => {})
    }
  )
}

async function downloadFile(req, res) {
  const { projectId } = req.params
  const target = normalise(req.query?.path)
  if (!target || target === '/') {
    return McpErrors.send(res, McpErrors.CODES.VALIDATION, 'path is required')
  }

  const { docs, files } =
    await ProjectEntityHandler.promises.getAllEntities(projectId)

  // 1. Check if it is a binary file in FileStore / History
  const fileMatch = files.find(f => normalise(f.path) === target)
  if (fileMatch) {
    let stream, contentLength
    try {
      ;({ stream, contentLength } =
        await HistoryManager.promises.requestBlobWithProjectId(
          projectId,
          fileMatch.file.hash,
          'GET'
        ))
    } catch (err) {
      if (err instanceof Errors.NotFoundError) {
        return McpErrors.send(res, McpErrors.CODES.NOT_FOUND)
      }
      logger.error(
        { err, projectId, path: target },
        'error requesting blob for mcp download file'
      )
      return McpErrors.send(res, McpErrors.CODES.UPSTREAM)
    }

    if (contentLength > MAX_BINARY_BYTES) {
      stream.destroy()
      return McpErrors.send(
        res,
        McpErrors.CODES.TOO_LARGE,
        tooLargeMessage(contentLength)
      )
    }

    const filename = path.basename(target)
    const contentType = lookupMimeType(filename) || 'application/octet-stream'
    res.contentType(contentType)
    res.setHeader('Content-Disposition', attachmentHeader(filename))
    if (contentLength) {
      res.setHeader('Content-Length', contentLength)
    }
    return pipeline(stream, limitBinaryStream(), res)
  }

  // 2. Check if it is a text document in Docstore
  const docMatch = docs.find(d => normalise(d.path) === target)
  if (docMatch) {
    const lines = await readDocLines(projectId, docMatch.doc._id)
    const content = (lines || []).join('\n')
    const filename = path.basename(target)
    const contentType = lookupMimeType(filename) || 'text/plain; charset=utf-8'
    res.contentType(contentType)
    res.setHeader('Content-Disposition', attachmentHeader(filename))
    return res.send(content)
  }

  // 3. Not found
  return notFound(res, target, pathsOf(docs, files))
}

/**
 * Reads the lines of a project's documents by id. More than a few come from
 * one docstore call; an id it misses is fetched on its own.
 */
async function linesReader(projectId, count) {
  const linesById = new Map()
  if (count > 0) {
    await DocumentUpdaterHandler.promises.flushProjectToMongo(projectId)
  }
  if (count > 2) {
    const all = await DocstoreManager.promises.getAllDocs(projectId)
    for (const d of all || []) linesById.set(String(d._id), d.lines)
  }
  return async id =>
    linesById.has(String(id))
      ? linesById.get(String(id))
      : (await DocstoreManager.promises.getDoc(projectId, id)).lines
}

async function searchFiles(req, res) {
  const { projectId } = req.params
  const query = req.query?.query
  if (!query || typeof query !== 'string' || !query.trim()) {
    return McpErrors.send(res, McpErrors.CODES.VALIDATION, 'query is required')
  }
  if (query.length > MAX_SEARCH_QUERY_CHARS) {
    return invalid(res, `query must be at most ${MAX_SEARCH_QUERY_CHARS} characters`)
  }
  if (String(req.query.glob ?? '').length > MAX_PATH_CHARS) {
    return invalid(res, `glob must be at most ${MAX_PATH_CHARS} characters`)
  }

  const regex = isTrueParam(req.query?.regex)
  const caseSensitive = isTrueParam(req.query?.caseSensitive)
  const maxMatches = parseIntParam(req.query?.maxMatches, 50, { min: 1 })
  const contextLines = parseIntParam(req.query?.contextLines, 0, { min: 0 })
  if (maxMatches === null || contextLines === null) {
    return McpErrors.send(
      res,
      McpErrors.CODES.VALIDATION,
      'maxMatches must be at least 1 and contextLines at least 0'
    )
  }
  if (maxMatches > MAX_SEARCH_MATCHES || contextLines > MAX_SEARCH_CONTEXT_LINES) {
    return McpErrors.send(
      res,
      McpErrors.CODES.VALIDATION,
      `maxMatches must be at most ${MAX_SEARCH_MATCHES} and contextLines at most ${MAX_SEARCH_CONTEXT_LINES}`
    )
  }

  const folder = req.query?.path ? normalise(req.query.path) : '/'
  const inScope = path =>
    folder === '/' || path === folder || path.startsWith(`${folder}/`)
  const matchesGlob = req.query?.glob ? globMatcher(req.query.glob) : () => true

  let matchesLine
  if (regex) {
    try {
      // Compile here so an invalid pattern fails fast; the search itself
      // runs in a worker that can be stopped (see McpRegexSearch)
      // eslint-disable-next-line no-new
      new RegExp(query, caseSensitive ? '' : 'i')
    } catch (err) {
      return McpErrors.send(
        res,
        McpErrors.CODES.VALIDATION,
        `invalid regular expression: ${err.message}`,
        { hint: 'Escape regex metacharacters, or pass regex: false for a literal search.' }
      )
    }
  } else {
    const needle = caseSensitive ? query : query.toLowerCase()
    matchesLine = line =>
      (caseSensitive ? line : line.toLowerCase()).includes(needle)
  }

  const { docs } = await ProjectEntityHandler.promises.getAllEntities(projectId)
  const candidates = docs
    .map(d => ({ path: normalise(d.path), id: d.doc._id }))
    .filter(d => inScope(d.path) && matchesGlob(d.path))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))

  const readLines = await linesReader(projectId, candidates.length)
  const matches = []
  let filesSearched = 0
  let truncated = false
  const trimmed = line => String(line ?? '').trim()
  const matchAt = (path, lines, i) => ({
    path,
    line: i + 1,
    text: trimmed(lines[i]),
    before: lines.slice(Math.max(0, i - contextLines), i).map(trimmed),
    after: lines.slice(i + 1, i + 1 + contextLines).map(trimmed),
  })

  if (regex) {
    // Each document is copied into the search worker, so the text is capped
    const docLines = []
    let chars = 0
    for (let start = 0; start < candidates.length; start += SEARCH_BATCH_SIZE) {
      const batch = candidates.slice(start, start + SEARCH_BATCH_SIZE)
      const batchLines = await Promise.all(
        batch.map(async d => {
          const lines = await readLines(d.id)
          return Array.isArray(lines) ? lines : []
        })
      )
      for (const lines of batchLines) {
        for (const line of lines) chars += String(line ?? '').length
      }
      if (chars > MAX_REGEX_SEARCH_CHARS) {
        return McpErrors.send(
          res,
          McpErrors.CODES.VALIDATION,
          'the project is too large for a regular expression search',
          {
            hint: 'Narrow the search with path or glob, or search without regex.',
          }
        )
      }
      docLines.push(...batchLines)
    }
    filesSearched = docLines.length
    // A pattern can run for as long as it likes; the search stops only when
    // the client has gone away, so nobody waits on a response it cannot get.
    const abort = new AbortController()
    res.once('close', () => abort.abort())
    let hits
    try {
      hits = await regexSearchLines({
        query,
        caseSensitive,
        docs: docLines,
        limit: maxMatches + 1,
        signal: abort.signal,
        ownerId: req.mcpTokenId || req.mcpUserId,
      })
    } catch (err) {
      if (err.name === 'AbortError') return
      if (err.name === 'SearchBusyError') {
        return McpErrors.send(
          res,
          McpErrors.CODES.RATE_LIMITED,
          'too many regular expression searches are running',
          { hint: 'Retry in a few seconds.' }
        )
      }
      if (err.name === 'RegexTimeoutError') {
        return McpErrors.send(
          res,
          McpErrors.CODES.VALIDATION,
          'the regular expression took too long to search this project',
          {
            hint: 'Use a simpler pattern, or narrow the search with path or glob.',
          }
        )
      }
      throw err
    }
    truncated = hits.length > maxMatches
    for (const { doc, line } of hits.slice(0, maxMatches)) {
      matches.push(matchAt(candidates[doc].path, docLines[doc], line))
    }
    return res.json({
      query,
      regex,
      caseSensitive,
      totalMatches: matches.length,
      truncated,
      filesSearched,
      matches,
    })
  }

  // Documents are searched a batch at a time. The early stop still happens
  // within a batch.
  search: for (
    let start = 0;
    start < candidates.length;
    start += SEARCH_BATCH_SIZE
  ) {
    const batch = candidates.slice(start, start + SEARCH_BATCH_SIZE)
    const batchLines = await Promise.all(batch.map(d => readLines(d.id)))
    for (let k = 0; k < batch.length; k++) {
      const d = batch[k]
      const lines = batchLines[k]
      filesSearched++
      if (!Array.isArray(lines)) continue
      for (let i = 0; i < lines.length; i++) {
        if (!matchesLine(lines[i] || '')) continue
        if (matches.length >= maxMatches) {
          truncated = true
          break search
        }
        matches.push(matchAt(d.path, lines, i))
      }
    }
  }

  return res.json({
    query,
    regex,
    caseSensitive,
    totalMatches: matches.length,
    truncated,
    filesSearched,
    matches,
  })
}

/**
 * Delete a document, binary file or folder. A folder takes its contents with
 * it, and the project's root document is never removed.
 */
async function deleteEntity(req, res) {
  const { projectId } = req.params
  if (typeof req.query?.path !== 'string' || !req.query.path.trim()) {
    return McpErrors.send(res, McpErrors.CODES.VALIDATION, 'path is required')
  }
  const target = normalise(req.query.path)
  if (target === '/') {
    return McpErrors.send(
      res,
      McpErrors.CODES.VALIDATION,
      'the project root cannot be deleted'
    )
  }

  const { docs, files, folders, project } = await entitiesWithRootDoc(projectId)
  const doc = docs.find(d => normalise(d.path) === target)
  const file = files.find(f => normalise(f.path) === target)
  const folder = folders.find(f => normalise(f.path) === target)
  if (!doc && !file && !folder) {
    return notFound(res, target, pathsOf(docs, files, folders))
  }

  const rootDocId = project.rootDoc_id?.toString()
  const insideTarget = path => path === target || path.startsWith(`${target}/`)
  if (
    rootDocId &&
    docs.some(
      d =>
        d.doc._id.toString() === rootDocId && insideTarget(normalise(d.path))
    )
  ) {
    return McpErrors.send(
      res,
      McpErrors.CODES.VALIDATION,
      'refusing to delete the root document',
      {
        hint: 'The root document cannot be removed through the MCP API; delete it in the Overleaf editor instead.',
      }
    )
  }

  let entityId
  let entityType
  let deleted
  if (doc) {
    entityId = doc.doc._id
    entityType = 'doc'
    deleted = { docs: 1, files: 0, folders: 0 }
  } else if (file) {
    entityId = file.file._id
    entityType = 'file'
    deleted = { docs: 0, files: 1, folders: 0 }
  } else {
    const within = list => list.filter(e => insideTarget(normalise(e.path))).length
    entityId = folder.folder._id
    entityType = 'folder'
    deleted = {
      docs: within(docs),
      files: within(files),
      folders: within(folders),
    }
  }

  await EditorController.promises.deleteEntity(
    projectId,
    entityId.toString(),
    entityType,
    'mcp',
    req.mcpUserId
  )
  res.json({ status: 'ok', path: target, deleted })
}

export default {
  getTree,
  getDoc,
  readDocs,
  writeDoc,
  createFolder,
  moveEntity,
  uploadFile,
  downloadFile,
  downloadProjectZip,
  downloadMultipleProjectsZip,
  searchFiles,
  deleteEntity,
}
