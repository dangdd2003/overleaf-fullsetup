import { RequestFailedError } from '@overleaf/fetch-utils'
import { normalizeProjectPath } from './AiAssistProjectPath.mjs'

// The version history tools: who changed what and when (listHistory), and the
// text that changed (getHistoryDiff). Reading goes through the gateway's
// `history`; everything else here works on what it returns.

/** Sessions of the same people closer together than this are one stretch. */
const SESSION_GAP_MS = 30 * 60_000
/** Updates asked for per page. */
const PAGE_UPDATES = 200
// project-history pages back from the newest version and cannot start at a
// date, so a read stops after this many pages or this long
const MAX_PAGES = 20
const READ_BUDGET_MS = 15_000
/** Files or stretches listed in one result. */
const MAX_ROWS = 100
/** Changed text returned in full; a longer diff comes as a map of its ranges. */
const MAX_DIFF_CHARS = 12_000
const MAX_DIFF_CHANGES = 80
/** Changes with at most this many lines between them share a range of the map. */
const MAP_GAP_LINES = 3
/** Origins project-history uses for its own housekeeping. */
const SYSTEM_ORIGINS = new Set(['history-resync', 'history-migration'])

// ---------------------------------------------------------------- time

export function isTimeZone(value) {
  if (typeof value !== 'string' || !value || value.length > 64) return false
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value })
    return true
  } catch {
    return false
  }
}

/** The wall-clock time of an instant in a zone, as if that time were UTC. */
function wallClock(ms, timeZone) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })
      .formatToParts(ms)
      .map(part => [part.type, Number(part.value)])
  )
  return Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour,
    parts.minute,
    parts.second
  )
}

/** `2026-12-23 14:05` in the zone. */
export function formatTime(ms, timeZone) {
  return new Date(wallClock(ms, timeZone))
    .toISOString()
    .slice(0, 16)
    .replace('T', ' ')
}

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?$/

/**
 * The instant a date parameter names, in the user's zone, or null when it is
 * not a valid one. With `endOfDay`, a date without a time means the end of it.
 */
export function parseDate(value, timeZone, { endOfDay = false } = {}) {
  const match = typeof value === 'string' ? DATE_RE.exec(value.trim()) : null
  if (!match) return null
  const [year, month, day, hour = 0, minute = 0] = match
    .slice(1)
    .map(part => (part === undefined ? undefined : Number(part)))
  const date = new Date(Date.UTC(year, month - 1, day, hour, minute))
  const isReal =
    date.toISOString().slice(0, 16) ===
    `${match[1]}-${match[2]}-${match[3]}T${match[4] ?? '00'}:${match[5] ?? '00'}`
  if (!isReal) return null
  if (endOfDay && match[4] === undefined) date.setUTCDate(day + 1)
  const wanted = date.getTime()
  // The zone's offset depends on the instant, so correct a first guess once
  const guess = wanted - (wallClock(wanted, timeZone) - wanted)
  return guess - (wallClock(guess, timeZone) - wanted)
}

// ---------------------------------------------------------------- authors

function authorName(user) {
  if (user === null) return 'Anonymous'
  return (
    [user?.first_name, user?.last_name].filter(Boolean).join(' ') ||
    user?.email?.split('@')[0] ||
    'Unknown user'
  )
}

function authorsOf(meta) {
  if (SYSTEM_ORIGINS.has(meta?.origin?.kind)) return ['System']
  const users = meta?.users?.length ? meta.users : [undefined]
  return [...new Set(users.map(authorName))].sort()
}

// ---------------------------------------------------------------- list_history

/**
 * The files an update touched, under the names they have today. Updates are
 * read newest first, so a rename seen here gives the older name of the file.
 */
function touchedFiles(update, names) {
  const today = path => names.get(path) ?? path
  const files = new Map()
  const touch = (path, change) => {
    const file = files.get(today(path)) ?? { changes: new Set(), then: path }
    file.changes.add(change)
    files.set(today(path), file)
  }
  for (const path of update.pathnames ?? []) touch(path, 'edited')
  for (const op of update.project_ops ?? []) {
    if (op.rename) {
      const { pathname: before, newPathname: after } = op.rename
      touch(after, `renamed from ${before}`)
      names.set(before, today(after))
      // An older file of the new name was another file
      names.delete(after)
    } else if (op.add) {
      touch(op.add.pathname, 'added')
      // An older file of this name was another file
      names.delete(op.add.pathname)
    } else if (op.remove) {
      touch(op.remove.pathname, 'deleted')
    }
  }
  return files
}

/** Joins updates (oldest first) by the same people less than 30 minutes apart. */
function joinSessions(updates) {
  const sessions = []
  for (const update of updates) {
    const last = sessions.at(-1)
    if (
      last &&
      last.authors.join('\n') === update.authors.join('\n') &&
      update.start - last.end < SESSION_GAP_MS
    ) {
      last.end = Math.max(last.end, update.end)
      last.toVersion = update.toVersion
      last.updates.push(update)
    } else {
      sessions.push({ ...update, updates: [update] })
    }
  }
  return sessions
}

/** Reads updates back to `start`, or as far as the budget goes. */
async function readUpdates(history, { start, end, signal }) {
  const deadline = Date.now() + READ_BUDGET_MS
  const names = new Map()
  const updates = []
  let before
  let oldest = null
  for (let page = 0; page < MAX_PAGES && Date.now() < deadline; page++) {
    const body = await history.getUpdates({
      before,
      minCount: PAGE_UPDATES,
      signal,
    })
    for (const update of body.updates ?? []) {
      const from = update.meta.start_ts
      const to = update.meta.end_ts
      if (start !== null && to < start) return { updates, names, cutAt: null }
      oldest = from
      // Read even when it is too new to list: it may rename a file
      const files = touchedFiles(update, names)
      if (from >= end) continue
      updates.push({
        start: from,
        end: to,
        fromVersion: update.fromV,
        toVersion: update.toV,
        authors: authorsOf(update.meta),
        files,
      })
    }
    before = body.nextBeforeTimestamp
    if (before == null) return { updates, names, cutAt: null }
  }
  return { updates, names, cutAt: oldest ?? end }
}

function countVersions(updates) {
  return updates.reduce((sum, u) => sum + u.toVersion - u.fromVersion, 0)
}

function uniqueAuthors(updates) {
  return [...new Set(updates.flatMap(update => update.authors))]
}

const DATE_HINT =
  'Use YYYY-MM-DD for a whole day, or YYYY-MM-DDTHH:mm, in the user\'s time zone.'

/**
 * Who changed the project, or one file, in a period.
 *
 * @param {object} history the gateway's `history`
 * @param {{ path?: string, startDate?: string, endDate?: string }} args
 * @param {{ timeZone: string, signal?: AbortSignal }} options
 */
export async function listHistory(history, args, { timeZone, signal }) {
  const now = Date.now()
  const start = args.startDate ? parseDate(args.startDate, timeZone) : null
  const end = args.endDate
    ? parseDate(args.endDate, timeZone, { endOfDay: true })
    : now
  if ((args.startDate && start === null) || end === null) {
    return {
      error: `Invalid ${end === null ? 'endDate' : 'startDate'}. ${DATE_HINT}`,
    }
  }
  if (start !== null && start >= end) {
    return { error: `startDate must be before endDate. ${DATE_HINT}` }
  }

  const { updates, names, cutAt } = await readUpdates(history, {
    start,
    end,
    signal,
  })
  updates.reverse()

  const time = ms => formatTime(ms, timeZone)
  let selected = updates
  let path
  if (args.path) {
    const wanted = normalizeProjectPath(args.path)
    // The path may be a name the file had before a rename
    path = updates.some(update => update.files.has(wanted))
      ? wanted
      : (names.get(wanted) ?? wanted)
    selected = updates.filter(update => update.files.has(path))
  }
  const sessions = joinSessions(selected)
  const result = {
    ...(path ? { path } : {}),
    timeZone,
    from: start !== null ? time(start) : null,
    to: time(Math.min(end, now)),
    versions: countVersions(selected),
    firstVersion: selected[0]?.fromVersion ?? null,
    lastVersion: selected.at(-1)?.toVersion ?? null,
    sessionCount: sessions.length,
    ...(cutAt !== null ? { readBackTo: time(cutAt) } : {}),
  }

  if (path) {
    const rows = sessions.reverse()
    return {
      ...result,
      sessions: rows.slice(0, MAX_ROWS).map(session => {
        const files = session.updates.map(update => update.files.get(path))
        const pathThen = files.at(-1).then
        return {
          start: time(session.start),
          end: time(session.end),
          authors: session.authors,
          fromVersion: session.fromVersion,
          toVersion: session.toVersion,
          changes: [...new Set(files.flatMap(file => [...file.changes]))],
          ...(pathThen !== path ? { pathThen } : {}),
        }
      }),
      omitted: Math.max(0, rows.length - MAX_ROWS),
    }
  }

  const byFile = new Map()
  for (const update of selected) {
    for (const file of update.files.keys()) {
      if (!byFile.has(file)) byFile.set(file, [])
      byFile.get(file).push(update)
    }
  }
  const files = [...byFile]
    .sort(([, a], [, b]) => b.at(-1).end - a.at(-1).end)
    .map(([file, touching]) => ({
      path: file,
      changes: [
        ...new Set(touching.flatMap(u => [...u.files.get(file).changes])),
      ],
      fromVersion: touching[0].fromVersion,
      toVersion: touching.at(-1).toVersion,
      sessions: joinSessions(touching).length,
      authors: uniqueAuthors(touching),
      lastTime: time(touching.at(-1).end),
    }))
  return {
    ...result,
    fileCount: files.length,
    files: files.slice(0, MAX_ROWS),
    omitted: Math.max(0, files.length - MAX_ROWS),
  }
}

// ------------------------------------------------------------ get_history_diff

/**
 * project-history's chunks as changes on lines of the newer version. A
 * deletion has the line where its text was.
 */
function changesFrom(chunks) {
  const changes = []
  let line = 1
  for (const chunk of chunks) {
    const text = chunk.u ?? chunk.i ?? chunk.d ?? ''
    const newlines = text.split('\n').length - 1
    if (chunk.u === undefined) {
      const added = chunk.i !== undefined
      changes.push({
        type: added ? 'added' : 'deleted',
        startLine: line,
        endLine: added
          ? Math.max(line, line + newlines - (text.endsWith('\n') ? 1 : 0))
          : line,
        text,
        authors: authorsOf(chunk.meta),
      })
    }
    if (chunk.d === undefined) line += newlines
  }
  return changes
}

/** Changed ranges with counts and authors, few enough to list. */
function mapChanges(changes) {
  for (let gap = MAP_GAP_LINES; ; gap *= 2) {
    const ranges = []
    for (const change of changes) {
      let range = ranges.at(-1)
      if (!range || change.startLine - range.endLine > gap) {
        range = {
          startLine: change.startLine,
          endLine: change.endLine,
          addedChars: 0,
          deletedChars: 0,
          authors: [],
        }
        ranges.push(range)
      }
      range.endLine = Math.max(range.endLine, change.endLine)
      range[`${change.type}Chars`] += change.text.length
      range.authors = [...new Set([...range.authors, ...change.authors])]
    }
    if (ranges.length <= MAX_ROWS) return ranges
  }
}

/** Cuts an addition to the lines asked for. */
function clipToLines(change, startLine, endLine) {
  if (
    change.type === 'deleted' ||
    (change.startLine >= startLine && change.endLine <= endLine)
  ) {
    return change
  }
  const from = Math.max(startLine, change.startLine)
  const to = Math.min(endLine, change.endLine)
  return {
    ...change,
    startLine: from,
    endLine: to,
    text: change.text
      .split('\n')
      .slice(from - change.startLine, to - change.startLine + 1)
      .join('\n'),
  }
}

/** The changes that fit in one result, and the line to carry on from. */
function fitChanges(changes) {
  const shown = []
  let room = MAX_DIFF_CHARS
  for (const change of changes) {
    if (room <= 0 || shown.length === MAX_DIFF_CHANGES) {
      return { shown, nextStartLine: change.startLine }
    }
    const cut = change.text.length - room
    if (cut > 0) {
      const kept = change.text.slice(0, room)
      shown.push({ ...change, text: `${kept}... [${cut} more characters]` })
      if (change.type === 'added') {
        const line = change.startLine + kept.split('\n').length - 1
        return { shown, nextStartLine: Math.max(line, change.startLine + 1) }
      }
    } else {
      shown.push(change)
    }
    room -= change.text.length
  }
  return { shown }
}

const isVersion = value => Number.isInteger(value) && value >= 0

/**
 * The text that changed in one file between two versions.
 *
 * @param {object} history the gateway's `history`
 * @param {{ path: string, fromVersion: number, toVersion: number,
 *   startLine?: number, endLine?: number }} args
 */
export async function getHistoryDiff(history, args, { signal } = {}) {
  const { fromVersion, toVersion } = args
  const path = args.path ? normalizeProjectPath(args.path) : ''
  if (!path) return { error: "Parameter 'path' is required for get_history_diff." }
  if (
    !isVersion(fromVersion) ||
    !isVersion(toVersion) ||
    fromVersion >= toVersion
  ) {
    return {
      error:
        'fromVersion and toVersion must be version numbers, with fromVersion the smaller one. Take them from list_history.',
    }
  }
  const startLine = args.startLine ?? 1
  const endLine = args.endLine ?? Infinity
  if (!(startLine >= 1) || !(endLine >= startLine)) {
    return { error: 'startLine must be at least 1 and not after endLine.' }
  }

  let body
  try {
    body = await history.getDiff({
      path,
      from: fromVersion,
      to: toVersion,
      signal,
    })
  } catch (err) {
    if (err instanceof RequestFailedError) {
      return {
        error: `${path} could not be compared between versions ${fromVersion} and ${toVersion}. Call list_history with this path, and use the versions and the path it gives.`,
      }
    }
    throw err
  }
  const result = { path, fromVersion, toVersion }
  if (!Array.isArray(body.diff)) return { ...result, binary: true }

  const all = changesFrom(body.diff)
  const changes = all
    .filter(
      change => change.startLine <= endLine && change.endLine >= startLine
    )
    .map(change => clipToLines(change, startLine, endLine))
  const size = changes.reduce((sum, change) => sum + change.text.length, 0)
  const isLong = size > MAX_DIFF_CHARS || changes.length > MAX_DIFF_CHANGES
  const hasLines = args.startLine !== undefined || args.endLine !== undefined
  if (isLong && !hasLines) {
    return { ...result, changeCount: all.length, ranges: mapChanges(changes) }
  }
  const { shown, nextStartLine } = fitChanges(changes)
  return {
    ...result,
    changeCount: all.length,
    ...(hasLines
      ? { startLine, ...(args.endLine ? { endLine: args.endLine } : {}) }
      : {}),
    changes: shown,
    ...(nextStartLine ? { nextStartLine } : {}),
  }
}
