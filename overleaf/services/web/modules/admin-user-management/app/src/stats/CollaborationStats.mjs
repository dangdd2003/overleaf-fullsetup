import { db } from '../../../../../app/src/infrastructure/mongodb.mjs'
import {
  TOP_LIMIT,
  auditCounts,
  count,
  daysAgo,
  daysBefore,
  dayOf,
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

const NOTIFICATIONS = [
  'notification_project_invite',
  'notification_project_comment',
]

const INVITE_OPERATIONS = {
  'send-invite': 'invitesSent',
  'resend-invite': 'invitesSent',
  'accept-invite': 'invitesAccepted',
  'join-via-token': 'joinedByLink',
  'accept-via-link-sharing': 'joinedByLink',
  'remove-collaborator': 'left',
  'leave-project': 'left',
}

// Comments and project chat share a collection; a room with a thread id is a
// comment thread. The hint keeps the query on index keys, away from the texts.
async function messages() {
  const since = seriesStart()
  const isComment = { $gt: [{ $first: '$room.thread_id' }, null] }
  const [facets] = await runPipeline(
    db.messages,
    [
      {
        $group: {
          _id: {
            room: '$room_id',
            // older messages only count towards the totals
            day: {
              $cond: [
                { $gte: ['$timestamp', since.getTime()] },
                dayOf({ $toDate: '$timestamp' }),
                null,
              ],
            },
          },
          count: { $sum: 1 },
        },
      },
      {
        $group: {
          _id: '$_id.room',
          total: { $sum: '$count' },
          days: { $push: { day: '$_id.day', count: '$count' } },
        },
      },
      {
        $lookup: {
          from: 'rooms',
          localField: '_id',
          foreignField: '_id',
          pipeline: [{ $project: { thread_id: 1 } }],
          as: 'room',
        },
      },
      { $match: { room: { $ne: [] } } },
      {
        $facet: {
          totals: [
            {
              $group: {
                _id: isComment,
                total: { $sum: '$total' },
                rooms: { $sum: 1 },
              },
            },
          ],
          days: [
            { $unwind: '$days' },
            {
              $group: {
                _id: { day: '$days.day', comment: isComment },
                count: { $sum: '$days.count' },
              },
            },
          ],
        },
      },
    ],
    { hint: 'room_id_1_timestamp_-1' }
  )
  const of = comment => facets.totals.find(row => row._id === comment)
  return {
    chat: of(false)?.total ?? 0,
    chatProjects: of(false)?.rooms ?? 0,
    comments: of(true)?.total ?? 0,
    days: fillDays(
      facets.days.map(({ _id, count }) => ({
        day: _id.day,
        [_id.comment ? 'comments' : 'chat']: count,
      })),
      ['chat', 'comments']
    ),
  }
}

async function threads() {
  const [row] = await runPipeline(db.rooms, [
    { $match: { thread_id: { $exists: true } } },
    {
      $group: {
        _id: '$project_id',
        total: { $sum: 1 },
        resolved: sumIf({ $gt: ['$resolved', null] }),
      },
    },
    ...onlyLiveProjects('_id'),
    {
      $group: {
        _id: null,
        projects: { $sum: 1 },
        total: { $sum: '$total' },
        resolved: { $sum: '$resolved' },
      },
    },
  ])
  const { projects = 0, total = 0, resolved = 0 } = row ?? {}
  return { projects, total, resolved, open: total - resolved }
}

async function sharing({ previous } = {}) {
  const columns = ['invitesSent', 'invitesAccepted', 'joinedByLink', 'left']
  const since = firstOpenDay(previous)
  const rows = await auditCounts(
    db.projectAuditLogEntries,
    Object.keys(INVITE_OPERATIONS),
    since
  )
  return fillDays(
    [
      ...daysBefore(previous?.value, since, columns),
      ...rows.map(row => ({
        day: row.day,
        [INVITE_OPERATIONS[row.operation]]: row.count,
      })),
    ],
    columns
  )
}

async function pendingInvites() {
  return {
    total: await count(db.projectInvites, {
      reusable: { $ne: true },
      expires: { $gt: new Date() },
    }),
  }
}

async function busiestUsers() {
  const rows = await runPipeline(db.messages, [
    {
      $match: {
        // no index starts with timestamp; the _id has the date as well
        _id: { $gte: objectIdAt(daysAgo(30)) },
        timestamp: { $gte: daysAgo(30).getTime() },
      },
    },
    { $sortByCount: '$user_id' },
    { $limit: TOP_LIMIT },
  ])
  return rows.map(row => ({ userId: String(row._id), count: row.count }))
}

async function notifications() {
  const rows = await runPipeline(db.notifications, [
    { $match: { templateKey: { $exists: true } } },
    { $sortByCount: '$templateKey' },
  ])
  return {
    unread: rows.reduce((total, row) => total + row.count, 0),
    types: knownCounts(rows, NOTIFICATIONS),
  }
}

async function labels() {
  const [total, contacts, [row]] = await Promise.all([
    db.projectHistoryLabels.estimatedDocumentCount(),
    db.contacts.estimatedDocumentCount(),
    runPipeline(db.projectHistoryLabels, [
      { $group: { _id: '$project_id' } },
      { $count: 'n' },
    ]),
  ])
  return { total, projects: row?.n ?? 0, contacts }
}

export default {
  key: 'collaboration',
  parts: () => ({
    messages,
    threads,
    sharing: incremental(sharing),
    pendingInvites,
    busiestUsers,
    notifications,
    labels,
  }),
}
