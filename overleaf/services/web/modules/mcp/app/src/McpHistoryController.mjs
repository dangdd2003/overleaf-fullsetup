import logger from '@overleaf/logger'
import Settings from '@overleaf/settings'
import { fetchJson } from '@overleaf/fetch-utils'
import HistoryManager from '../../../../app/src/Features/History/HistoryManager.mjs'
import McpErrors from './McpErrors.mjs'
import { invalid, parseIntParam } from './McpRequestParams.mjs'

// project-history returns at least min_count updates per page.
const DEFAULT_LIMIT = 20
// Upper bound on one page, whatever limit a caller asks for, so one request
// cannot pull the whole history into memory.
const MAX_LIMIT = 1000
// Pages read in one request when a path filter leaves a page short.
const MAX_FILTER_PAGES = 10
const REQUEST_TIMEOUT_MS = 60_000

/** project-history paths have no leading slash; MCP paths do. */
function historyPath(path) {
  return String(path || '')
    .replace(/\\/g, '/')
    .replace(/^(\.\/|\/)+/, '')
}

function mcpPath(pathname) {
  return `/${historyPath(pathname)}`
}

function renamedTo(path) {
  return `renamed to ${path}`
}

/**
 * Make recent edits visible to history before reading it.
 *
 * Edits sit in a queue until project-history processes them, so without this
 * an edit the model just made would be missing from the list or the diff.
 */
async function flush(projectId) {
  try {
    await HistoryManager.promises.flushProject(projectId)
  } catch (err) {
    logger.warn({ err, projectId }, 'mcp history flush failed')
  }
}

async function readHistory(url, userId) {
  return await fetchJson(url, {
    headers: { 'X-User-Id': String(userId) },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  })
}

function userName(user) {
  if (!user || typeof user !== 'object') return null
  const name = [user.first_name, user.last_name].filter(Boolean).join(' ')
  return name || null
}

function toIso(ts) {
  return Number.isFinite(ts) ? new Date(ts).toISOString() : null
}

/** Paths an update touched, with what happened to each. */
function changedPaths(update) {
  const paths = new Map()
  for (const pathname of update.pathnames || []) {
    paths.set(mcpPath(pathname), 'edited')
  }
  for (const op of update.project_ops || []) {
    if (op.add) paths.set(mcpPath(op.add.pathname), 'added')
    if (op.remove) paths.set(mcpPath(op.remove.pathname), 'deleted')
    if (op.rename) {
      paths.set(mcpPath(op.rename.pathname), renamedTo(mcpPath(op.rename.newPathname)))
    }
  }
  return [...paths].map(([path, change]) => ({ path, change }))
}

async function listHistory(req, res) {
  const { projectId } = req.params
  const limit = parseIntParam(req.query?.limit, DEFAULT_LIMIT, { min: 1 })
  const before = parseIntParam(req.query?.before, null, { min: 0 })
  if (limit === null || (req.query?.before != null && before === null)) {
    return invalid(
      res,
      'limit must be a whole number of at least 1, and before a timestamp from nextBefore'
    )
  }
  const filter = req.query?.path ? mcpPath(req.query.path) : null

  await flush(projectId)
  const entriesOf = updates =>
    (updates || []).map(update => ({
      fromVersion: update.fromV,
      toVersion: update.toV,
      startedAt: toIso(update.meta?.start_ts),
      endedAt: toIso(update.meta?.end_ts),
      authors: (update.meta?.users || []).map(userName).filter(Boolean),
      origin: update.meta?.origin?.kind ?? null,
      labels: (update.labels || []).map(label => label.comment),
      changes: changedPaths(update),
    }))
  const touches = entry =>
    entry.changes.some(
      c => c.path === filter || c.change === renamedTo(filter)
    )

  // A filter is applied to each page, so one page can come back empty while
  // older updates still match. Keep reading pages until the filtered list
  // fills, history runs out, or the page budget is spent; nextBefore then
  // resumes from the last page read, so no update is skipped.
  let entries = []
  let cursor = before
  for (let page = 0; page < MAX_FILTER_PAGES; page++) {
    const url = new URL(
      `${Settings.apis.project_history.url}/project/${projectId}/updates`
    )
    url.searchParams.set('min_count', String(Math.min(limit, MAX_LIMIT)))
    if (cursor != null) url.searchParams.set('before', String(cursor))
    const body = await HistoryManager.promises.injectUserDetails(
      await readHistory(url, req.mcpUserId)
    )
    const pageEntries = entriesOf(body.updates)
    entries = entries.concat(filter ? pageEntries.filter(touches) : pageEntries)
    cursor = body.nextBeforeTimestamp ?? null
    if (!filter || entries.length >= limit || cursor == null) break
  }

  // A page can overshoot the limit. Keep only the newest `limit` entries and
  // resume just before the oldest one kept: project-history's `before` returns
  // updates older than the version given, so the dropped entries are read again.
  if (entries.length > limit) {
    entries = entries.slice(0, limit)
    cursor = entries[limit - 1].fromVersion
  }

  res.json({
    entries,
    nextBefore: cursor,
    path: filter,
  })
}

/**
 * Turn project-history's chunk list into line-anchored changes.
 *
 * Chunks are `{ u }` unchanged, `{ i }` inserted and `{ d }` deleted text, in
 * document order. Line numbers count through unchanged and inserted text, so
 * each change is anchored to a 1-based line of the newer version.
 */
export function summariseDiff(chunks) {
  const changes = []
  let line = 1
  let inserted = 0
  let deleted = 0
  for (const chunk of chunks) {
    const text = chunk.u ?? chunk.i ?? chunk.d ?? ''
    const newlines = (text.match(/\n/g) || []).length
    if (chunk.u != null) {
      line += newlines
      continue
    }
    const type = chunk.i != null ? 'insert' : 'delete'
    if (type === 'insert') inserted += text.length
    else deleted += text.length
    changes.push({
      type,
      line,
      text,
      author: userName(chunk.meta?.users?.[0]),
    })
    if (type === 'insert') line += newlines
  }
  return { changes, insertedChars: inserted, deletedChars: deleted }
}

async function getDiff(req, res) {
  const { projectId } = req.params
  const { path } = req.query || {}
  const from = parseIntParam(req.query?.fromVersion, null, { min: 0 })
  const to = parseIntParam(req.query?.toVersion, null, { min: 0 })
  if (!path || from === null || to === null || from > to) {
    return McpErrors.send(
      res,
      McpErrors.CODES.VALIDATION,
      'path, fromVersion and toVersion are required, with fromVersion <= toVersion',
      { hint: 'Take versions from list_history entries (fromVersion/toVersion).' }
    )
  }

  await flush(projectId)
  const url = new URL(
    `${Settings.apis.project_history.url}/project/${projectId}/diff`
  )
  url.searchParams.set('pathname', historyPath(path))
  url.searchParams.set('from', String(from))
  url.searchParams.set('to', String(to))
  const body = await HistoryManager.promises.injectUserDetails(
    await readHistory(url, req.mcpUserId)
  )

  if (!Array.isArray(body.diff)) {
    return res.json({
      path: mcpPath(path),
      fromVersion: from,
      toVersion: to,
      binary: true,
      changes: [],
      insertedChars: 0,
      deletedChars: 0,
    })
  }
  res.json({
    path: mcpPath(path),
    fromVersion: from,
    toVersion: to,
    binary: false,
    ...summariseDiff(body.diff),
  })
}

export default { listHistory, getDiff }
