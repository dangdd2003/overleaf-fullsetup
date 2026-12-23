import Settings from '@overleaf/settings'
import {
  ObjectId,
  READ_PREFERENCE_SECONDARY,
} from '../../../../../app/src/infrastructure/mongodb.mjs'

export const DAY_MS = 24 * 60 * 60 * 1000
// Rows kept of every top list
export const TOP_LIMIT = 100
// Days in every per-day table
export const SERIES_DAYS = 30

// One slow query ends as "can't be read" instead of running on. Mongo has to
// give up before the driver does: a socket that times out leaves the query
// running, and the driver sends it a second time.
const MAX_QUERY_MS = 10 * 1000
const socketTimeoutMs = Settings.mongo?.options?.socketTimeoutMS
export const QUERY_TIMEOUT_MS = socketTimeoutMs
  ? Math.min(MAX_QUERY_MS, Math.round(socketTimeoutMs * 0.8))
  : MAX_QUERY_MS

// For every query of the statistics: a secondary answers when there is one, so
// that the primary keeps its time for the editor
export const READ_OPTIONS = {
  maxTimeMS: QUERY_TIMEOUT_MS,
  readPreference: READ_PREFERENCE_SECONDARY,
}

export function daysAgo(days) {
  return new Date(Date.now() - days * DAY_MS)
}

export function daysAhead(days) {
  return daysAgo(-days)
}

/** Midnight UTC of the first day in a per-day table */
export function seriesStart() {
  return new Date(midnight(new Date()).getTime() - (SERIES_DAYS - 1) * DAY_MS)
}

function midnight(date) {
  return new Date(date.toISOString().slice(0, 10))
}

/** The smallest ObjectId created at a date, for ranges over the _id index */
export function objectIdAt(date) {
  return ObjectId.createFromTime(Math.floor(date.getTime() / 1000))
}

export function runPipeline(collection, pipeline, options = {}) {
  return collection
    .aggregate(pipeline, {
      ...READ_OPTIONS,
      ...options,
    })
    .toArray()
}

export function count(collection, filter = {}) {
  return collection.countDocuments(filter, READ_OPTIONS)
}

// ---- pipeline parts ----

export const dayOf = date => ({
  $dateToString: { format: '%Y-%m-%d', date },
})

export const sumIf = (condition, value = 1) => ({
  $sum: { $cond: [condition, value, 0] },
})

/** Expression: number of entries of a field that may be missing or no array */
export const sizeOf = field => ({
  $size: { $cond: [{ $isArray: field }, field, []] },
})

/**
 * Stages: drops the rows of deleted projects. Their texts and comments stay in
 * Mongo until the project is purged.
 */
export const onlyLiveProjects = projectId => [
  {
    $lookup: {
      from: 'projects',
      localField: projectId,
      foreignField: '_id',
      pipeline: [{ $project: { _id: 1 } }],
      as: 'project',
    },
  },
  { $match: { project: { $ne: [] } } },
]

// ---- results ----

/**
 * Rows for a per-day table, newest day first, without gaps.
 *
 * @param {Array<{ day: string } & Record<string, any>>} rows a day can appear
 *   more than once: its numbers are added up
 * @param {string[]} columns
 */
export function fillDays(rows, columns) {
  const start = seriesStart().getTime()
  const days = new Map()
  for (let i = SERIES_DAYS - 1; i >= 0; i--) {
    const day = new Date(start + i * DAY_MS).toISOString().slice(0, 10)
    days.set(day, Object.fromEntries(columns.map(column => [column, 0])))
  }
  for (const { day, ...values } of rows) {
    const entry = days.get(day)
    if (!entry) continue
    for (const column of columns) entry[column] += values[column] ?? 0
  }
  return [...days].map(([day, values]) => ({ day, ...values }))
}

/** A part that gets its previous value, see AdminStats */
export const incremental = load => Object.assign(load, { incremental: true })

// Entries that are written a little late still count for their day
const LATE_MS = 60 * 60 * 1000

/**
 * Midnight UTC of the first day that a per-day table has to read again. The
 * days before it were over at the last run.
 */
export function firstOpenDay(previous) {
  if (!previous) return seriesStart()
  const day = midnight(new Date(previous.at.getTime() - LATE_MS))
  return new Date(Math.max(day.getTime(), seriesStart().getTime()))
}

/** The rows of the days before a date, with only these columns */
export function daysBefore(rows, date, columns) {
  const first = date.toISOString().slice(0, 10)
  return (rows ?? [])
    .filter(row => row.day < first)
    .map(row =>
      Object.fromEntries(['day', ...columns].map(key => [key, row[key]]))
    )
}

/**
 * [{ key, count }] of $sortByCount rows. Values that users can set to anything
 * are never returned: all but the known ones become 'other'.
 */
export function knownCounts(rows, known, missing = 'other') {
  const counts = new Map()
  for (const { _id, count } of rows) {
    const value = _id ?? missing
    const key = known.includes(value) ? value : 'other'
    counts.set(key, (counts.get(key) ?? 0) + count)
  }
  return [...counts]
    .map(([key, count]) => ({ key, count }))
    .sort((a, b) => b.count - a.count)
}

/** Operations of an audit log since a date: [{ operation, day, count }] */
export async function auditCounts(collection, operations, since) {
  const rows = await runPipeline(collection, [
    { $match: { timestamp: { $gte: since }, operation: { $in: operations } } },
    {
      $group: {
        _id: { operation: '$operation', day: dayOf('$timestamp') },
        count: { $sum: 1 },
      },
    },
  ])
  return rows.map(row => ({ ...row._id, count: row.count }))
}
