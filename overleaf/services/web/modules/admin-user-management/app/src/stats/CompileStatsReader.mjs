import { db } from '../../../../../app/src/infrastructure/mongodb.mjs'
import {
  READ_OPTIONS,
  TOP_LIMIT,
  daysAgo,
  fillDays,
  incremental,
  runPipeline,
  seriesStart,
} from './StatsQueries.mjs'

const OUTCOMES = ['success', 'failure', 'timedout', 'stopped']
const COLUMNS = [...OUTCOMES, 'ms', 'timed']

const dayKey = date => date.toISOString().slice(0, 10)
const average = ({ ms, timed }) => (timed ? ms / timed : null)

function withTotal(row) {
  const { ms, timed, ...outcomes } = row
  return {
    ...outcomes,
    total: OUTCOMES.reduce((sum, key) => sum + row[key], 0),
    averageMs: average(row),
  }
}

function addUp(rows) {
  return Object.fromEntries(
    COLUMNS.map(column => [
      column,
      rows.reduce((sum, row) => sum + (row?.[column] ?? 0), 0),
    ])
  )
}

// Counted by Features/Compile/CompileStats.mjs, one small document per day
async function lastDays() {
  const rows = await db.compileStats
    .find(
      { _id: { $gte: dayKey(seriesStart()) } },
      { ...READ_OPTIONS, projection: { users: 0 } }
    )
    .toArray()
  return rows.map(({ _id, ...values }) => ({ day: _id, ...values }))
}

// The sum of the days before yesterday, which no longer change. Each run adds
// the days that passed since the last one.
async function closedDays(last) {
  const before = dayKey(daysAgo(1))
  if (last?.before >= before) return last
  const [row] = await runPipeline(db.compileStats, [
    {
      $match: {
        _id: { $lt: before, ...(last ? { $gte: last.before } : {}) },
      },
    },
    {
      $group: {
        _id: null,
        since: { $min: '$_id' },
        ...Object.fromEntries(
          COLUMNS.map(column => [column, { $sum: `$${column}` }])
        ),
      },
    },
  ])
  return {
    before,
    since: last?.since ?? row?.since ?? null,
    ...addUp([last, row]),
  }
}

async function summary({ previous } = {}) {
  const closed = await closedDays(previous?.value.closed)
  const days = await lastDays()
  const from = day => days.filter(row => row.day >= day)
  const open = from(closed.before)
  const period = (key, rows) => ({ key, ...withTotal(addUp(rows)) })
  return {
    since: closed.since ?? open.map(row => row.day).sort()[0] ?? null,
    closed,
    periods: [
      period('today', from(dayKey(new Date()))),
      period('week', from(dayKey(daysAgo(6)))),
      period('month', days),
      period('all', [closed, ...open]),
    ],
  }
}

async function perDay() {
  return fillDays(await lastDays(), COLUMNS).map(withTotal)
}

async function busiestUsers() {
  const rows = await runPipeline(db.compileStats, [
    { $match: { _id: { $gte: dayKey(daysAgo(29)) } } },
    { $project: { users: { $objectToArray: { $ifNull: ['$users', {}] } } } },
    { $unwind: '$users' },
    { $group: { _id: '$users.k', count: { $sum: '$users.v' } } },
    { $sort: { count: -1 } },
    { $limit: TOP_LIMIT },
  ])
  return rows.map(row => ({ userId: row._id, count: row.count }))
}

export default {
  key: 'compiles',
  // They are counted already: a run reads the documents of 30 days
  maxAgeMs: 60 * 60 * 1000,
  parts: () => ({ summary: incremental(summary), perDay, busiestUsers }),
}
