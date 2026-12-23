import Settings from '@overleaf/settings'
import {
  db,
  getCollectionInternal,
} from '../../../../../app/src/infrastructure/mongodb.mjs'
import { FEATURE_KEYS } from '../AdminUserFeatures.mjs'
import { fromPass, readUsers, total } from './StatsPasses.mjs'
import {
  READ_OPTIONS,
  count,
  dayOf,
  daysAgo,
  daysBefore,
  fillDays,
  firstOpenDay,
  incremental,
  runPipeline,
  sumIf,
} from './StatsQueries.mjs'

const SCOPES = ['git_bridge', 'mcp']

async function tokens() {
  const collection = await getCollectionInternal('personalAccessTokens')
  const now = new Date()
  const [row] = await runPipeline(collection, [
    {
      $project: {
        user_id: 1,
        lastUsedAt: 1,
        scopes: { $ifNull: ['$scopes', ['git_bridge']] },
        active: {
          $or: [
            { $lte: ['$expiresAt', null] },
            { $gt: ['$expiresAt', now] },
          ],
        },
      },
    },
    {
      $group: {
        _id: null,
        active: sumIf('$active'),
        expired: sumIf({ $not: ['$active'] }),
        neverUsed: sumIf({ $lte: ['$lastUsedAt', null] }),
        usedWeek: sumIf({ $gte: ['$lastUsedAt', daysAgo(7)] }),
        usedMonth: sumIf({ $gte: ['$lastUsedAt', daysAgo(30)] }),
        ...Object.fromEntries(
          SCOPES.map(scope => [
            scope,
            sumIf({ $and: ['$active', { $in: [scope, '$scopes'] }] }),
          ])
        ),
        users: { $addToSet: '$user_id' },
      },
    },
    { $set: { users: { $size: '$users' } } },
  ])
  const { _id, ...totals } = row ?? {
    active: 0,
    expired: 0,
    neverUsed: 0,
    usedWeek: 0,
    usedMonth: 0,
    git_bridge: 0,
    mcp: 0,
    users: 0,
  }
  return totals
}

// Apps connected through OAuth. Disconnecting deletes the grant, and an idle
// one is dropped after 90 days, so only live connections are there to count.
async function mcp() {
  const now = new Date()
  const lastUse = { $ifNull: ['$lastUsedAt', '$createdAt'] }
  const [[facets], clients] = await Promise.all([
    runPipeline(db.oauthAccessTokens, [
      {
        $match: {
          client_id: { $type: 'string' },
          $or: [
            { refreshTokenExpiresAt: null },
            { refreshTokenExpiresAt: { $gt: now } },
          ],
        },
      },
      { $project: { user_id: 1, client_id: 1, lastUse } },
      {
        $facet: {
          totals: [
            {
              $group: {
                _id: null,
                connections: { $sum: 1 },
                usedWeek: sumIf({ $gte: ['$lastUse', daysAgo(7)] }),
                usedMonth: sumIf({ $gte: ['$lastUse', daysAgo(30)] }),
              },
            },
          ],
          users: [{ $group: { _id: '$user_id' } }, { $count: 'n' }],
          apps: [{ $sortByCount: '$client_id' }, { $limit: 50 }],
        },
      },
    ]),
    db.oauthApplications.estimatedDocumentCount(),
  ])
  const names = new Map(
    (
      await db.oauthApplications
        .find(
          { id: { $in: facets.apps.map(row => row._id) } },
          { ...READ_OPTIONS, projection: { id: 1, name: 1 } }
        )
        .toArray()
    ).map(app => [app.id, app.name])
  )
  // Each registration of the same app has its own id
  const apps = new Map()
  for (const row of facets.apps) {
    const name = names.get(row._id) ?? null
    apps.set(name, (apps.get(name) ?? 0) + row.count)
  }
  const { connections = 0, usedWeek = 0, usedMonth = 0 } =
    facets.totals[0] ?? {}
  return {
    connections,
    usedWeek,
    usedMonth,
    users: facets.users[0]?.n ?? 0,
    clients,
    apps: [...apps].map(([key, n]) => ({ key, count: n })),
  }
}

// Projects sent here by the "Open in" button of other websites
async function openInImports() {
  const [row] = await runPipeline(db.userAuditLogEntries, [
    {
      $match: {
        timestamp: { $gte: daysAgo(30) },
        operation: 'open-in-overleaf-import',
      },
    },
    {
      $group: {
        _id: null,
        imports: { $sum: 1 },
        files: { $sum: '$info.importFiles' },
        bytes: { $sum: '$info.importBytes' },
      },
    },
  ])
  const { imports = 0, files = 0, bytes = 0 } = row ?? {}
  return { imports, files, bytes }
}

async function adminActions({ previous } = {}) {
  const since = firstOpenDay(previous)
  const rows = await runPipeline(db.userAuditLogEntries, [
    {
      $match: { timestamp: { $gte: since }, operation: /^admin-/ },
    },
    { $group: { _id: dayOf('$timestamp'), count: { $sum: 1 } } },
  ])
  const days = fillDays(
    [
      ...daysBefore(previous?.value.days, since, ['count']),
      ...rows.map(row => ({ day: row._id, count: row.count })),
    ],
    ['count']
  )
  return { total: days.reduce((total, row) => total + row.count, 0), days }
}

// Not how often a feature is used, but for how many users an admin set it
function overrides({ rows }) {
  return FEATURE_KEYS.map(key => ({
    key,
    on: total(rows, `${key}_on`),
    off: total(rows, `${key}_off`),
  }))
    .filter(row => row.on + row.off > 0)
    .sort((a, b) => b.on + b.off - (a.on + a.off))
}

async function dictionaries() {
  return {
    users: await count(db.spellingPreferences, {
      'learnedWords.0': { $exists: true },
    }),
  }
}

export default {
  key: 'features',
  parts: () => ({
    ...(Settings.enableGitBridge || Settings.enableMcp ? { tokens } : {}),
    ...(Settings.enableMcp ? { mcp } : {}),
    ...(Settings.enableOpenInOverleaf ? { openInImports } : {}),
    overrides: fromPass(readUsers, overrides),
    adminActions: incremental(adminActions),
    dictionaries,
  }),
}
