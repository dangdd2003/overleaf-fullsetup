import Path from 'node:path'
import Settings from '@overleaf/settings'
import {
  db,
  ObjectId,
} from '../../../../../app/src/infrastructure/mongodb.mjs'
import {
  COMPILERS,
  FILE_ORIGINS,
  countBy,
  fromPass,
  readProjects,
  total,
} from './StatsPasses.mjs'
import {
  TOP_LIMIT,
  auditCounts,
  count,
  dayOf,
  daysAgo,
  daysBefore,
  fillDays,
  firstOpenDay,
  incremental,
  knownCounts,
  objectIdAt,
  onlyLiveProjects,
  runPipeline,
  seriesStart,
  sumIf,
} from './StatsQueries.mjs'

const DELETE_REASONS = ['user', 'account-deletion', 'script']
// Projects that never came to be: created, then dropped by a failed import
const FAILED_IMPORTS = [
  'zip-import-failure',
  'clone-failure',
  'github-import-failure',
]

function imageLabel(imageName) {
  if (!imageName) return null
  const name = Path.basename(imageName)
  const image = Settings.allowedImageNames?.find(
    allowed => Path.basename(allowed.imageName) === name
  )
  return image?.imageDesc ?? name
}

const PROJECT_SUMS = [
  'editedDay',
  'editedWeek',
  'editedMonth',
  'openedDay',
  'openedWeek',
  'openedMonth',
  'neverOpened',
  'archived',
  'archivedByOwner',
  'trashed',
  'trashedByOwner',
  'inactive',
  'linkSharing',
  'editors',
  'viewers',
  'reviewers',
  'accessRequests',
  'trackChanges',
]

const most = (rows, column) =>
  rows.reduce((max, row) => Math.max(max, row[column]), 0)

function overview({ rows }) {
  const projects = total(rows, 'count')
  const sums = Object.fromEntries(
    PROJECT_SUMS.map(key => [key, total(rows, key)])
  )
  const people = countBy(rows, 'people').sort((a, b) =>
    a._id < b._id ? -1 : 1
  )
  const languages = Settings.languages ?? []
  return {
    total: projects,
    ...(projects > 0
      ? {
          ...sums,
          shared: total(
            rows.filter(row => row._id.people !== '0'),
            'count'
          ),
          averagePeople:
            (sums.editors + sums.viewers + sums.reviewers) / projects,
          mostPeople: most(rows, 'mostPeople'),
        }
      : {}),
    people: people.map(row => ({ key: row._id, count: row.count })),
    compilers: knownCounts(
      countBy(rows, 'compiler'),
      COMPILERS,
      Settings.defaultLatexCompiler ?? 'pdflatex'
    ),
    images: countBy(rows, 'image').map(row => ({
      key: imageLabel(row._id),
      count: row.count,
    })),
    languages: knownCounts(
      countBy(rows, 'language').map(row =>
        row._id === '' ? { ...row, _id: 'off' } : row
      ),
      ['off', ...languages.map(language => language.code)],
      'en'
    ).map(row => ({
      ...row,
      name: languages.find(language => language.code === row.key)?.name,
    })),
  }
}

// What happened on a day that is over stays as it was counted
const FIXED_COLUMNS = ['created', 'downloads', 'exports']

async function perDay({ previous } = {}) {
  const since = firstOpenDay(previous)
  const from = objectIdAt(since)
  const [created, createdThenDeleted, deleted, audit] = await Promise.all([
    runPipeline(db.projects, [
      { $match: { _id: { $gte: from } } },
      { $group: { _id: dayOf({ $toDate: '$_id' }), count: { $sum: 1 } } },
    ]),
    runPipeline(db.deletedProjects, [
      {
        $match: {
          'deleterData.deletedProjectId': { $gte: from },
          'deleterData.deletedReason': { $nin: FAILED_IMPORTS },
        },
      },
      {
        $group: {
          _id: dayOf({ $toDate: '$deleterData.deletedProjectId' }),
          count: { $sum: 1 },
        },
      },
    ]),
    runPipeline(db.deletedProjects, [
      {
        // All days: a restored project no longer counts as deleted. The index
        // on deletedAt leaves purged projects out, but a record is made when
        // its project is deleted, so the date in its _id narrows the read down.
        $match: {
          _id: { $gte: objectIdAt(seriesStart()) },
          'deleterData.deletedAt': { $gte: seriesStart() },
          'deleterData.deletedReason': { $nin: FAILED_IMPORTS },
        },
      },
      { $group: { _id: dayOf('$deleterData.deletedAt'), count: { $sum: 1 } } },
    ]),
    auditCounts(
      db.projectAuditLogEntries,
      [
        'project-downloaded',
        'project-exported-docx',
        'project-exported-markdown',
        'project-exported-html',
        'project-exported-html5',
        'project-exported-epub',
      ],
      since
    ),
  ])
  const column = (rows, key) =>
    rows.map(row => ({ day: row._id, [key]: row.count }))
  return fillDays(
    [
      ...daysBefore(previous?.value, since, FIXED_COLUMNS),
      ...column(created, 'created'),
      ...column(createdThenDeleted, 'created'),
      ...column(deleted, 'deleted'),
      ...audit.map(row => ({
        day: row.day,
        [row.operation === 'project-downloaded' ? 'downloads' : 'exports']:
          row.count,
      })),
    ],
    [...FIXED_COLUMNS, 'deleted']
  )
}

async function deleted() {
  const [restorable, all, reasons] = await Promise.all([
    count(db.deletedProjects, {
      project: { $type: 'object' },
      'deleterData.deletedAt': { $type: 'date' },
    }),
    db.deletedProjects.estimatedDocumentCount(),
    runPipeline(db.deletedProjects, [
      { $sortByCount: '$deleterData.deletedReason' },
    ]),
  ])
  return {
    restorable,
    purged: Math.max(0, all - restorable),
    reasons: knownCounts(reasons, [...DELETE_REASONS, ...FAILED_IMPORTS]),
  }
}

// The hint keeps the query on index keys: a plain scan would read all texts
async function docs() {
  const [facets] = await runPipeline(
    db.docs,
    [
      {
        $group: {
          _id: '$project_id',
          live: sumIf({ $ne: ['$deleted', true] }),
          deleted: sumIf({ $eq: ['$deleted', true] }),
        },
      },
      ...onlyLiveProjects('_id'),
      {
        $group: {
          _id: null,
          live: { $sum: '$live' },
          deleted: { $sum: '$deleted' },
          average: { $avg: '$live' },
          most: { $max: '$live' },
        },
      },
    ],
    { hint: 'project_id_deleted_deletedAt_1' }
  )
  const { live = 0, deleted = 0, average = 0, most = 0 } = facets ?? {}
  return { live, deleted, average, most }
}

function files({ rows }) {
  const all = total(rows, 'files')
  const origins = FILE_ORIGINS.map(origin => ({
    _id: origin,
    count: total(rows, `files_${origin}`),
  }))
  origins.push({ _id: 'other', count: all - total(origins, 'count') })
  return {
    total: all,
    average: all / Math.max(1, total(rows, 'count')),
    most: most(rows, 'mostFiles'),
    origins: knownCounts(
      origins.filter(row => row.count > 0),
      FILE_ORIGINS
    ),
  }
}

async function exportFormats() {
  const operations = {
    'project-downloaded': 'zip',
    'project-exported-docx': 'docx',
    'project-exported-markdown': 'markdown',
    'project-exported-html': 'html',
    'project-exported-html5': 'html5',
    'project-exported-epub': 'epub',
  }
  const rows = await auditCounts(
    db.projectAuditLogEntries,
    Object.keys(operations),
    daysAgo(30)
  )
  const totals = Object.fromEntries(
    Object.values(operations).map(format => [format, 0])
  )
  for (const row of rows) totals[operations[row.operation]] += row.count
  return Object.entries(totals).map(([key, n]) => ({ key, count: n }))
}

async function tags() {
  const [total, [row]] = await Promise.all([
    db.tags.estimatedDocumentCount(),
    runPipeline(db.tags, [{ $group: { _id: '$user_id' } }, { $count: 'n' }]),
  ])
  return { total, users: row?.n ?? 0 }
}

async function historyFailures() {
  return {
    total: await count(db.projectHistoryFailures, { error: { $exists: true } }),
  }
}

async function topOwners() {
  const rows = await runPipeline(db.projects, [
    // a range on the indexed field lets the query read index keys only
    { $match: { owner_ref: { $gte: new ObjectId('0'.repeat(24)) } } },
    { $sortByCount: '$owner_ref' },
    { $limit: TOP_LIMIT },
  ])
  return rows.map(row => ({ userId: String(row._id), count: row.count }))
}

export default {
  key: 'projects',
  parts: () => ({
    overview: fromPass(readProjects, overview),
    perDay: incremental(perDay),
    exportFormats,
    deleted,
    docs,
    files: fromPass(readProjects, files),
    tags,
    historyFailures,
    topOwners,
  }),
}
