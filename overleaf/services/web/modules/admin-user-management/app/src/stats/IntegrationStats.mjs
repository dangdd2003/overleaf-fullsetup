import Settings from '@overleaf/settings'
import {
  db,
  getCollectionInternal,
} from '../../../../../app/src/infrastructure/mongodb.mjs'
import { fromPass, readUsers, total } from './StatsPasses.mjs'
import {
  auditCounts,
  count,
  daysAgo,
  knownCounts,
  objectIdAt,
  runPipeline,
  sumIf,
} from './StatsQueries.mjs'

// Error codes that the sync modules write. The code of a provider's own error
// can be any text, so the rest is shown as "other".
const ERROR_CODES = ['reconnect_required', 'rate_limited', 'sync_failed']

async function accountCounts(credentials, linkedFilter = {}) {
  const [users, reconnect] = await Promise.all([
    count(credentials, linkedFilter),
    count(credentials, { ...linkedFilter, reconnectRequired: true }),
  ])
  return { users, reconnect }
}

async function projectCounts(collection, match, fields) {
  const [row] = await runPipeline(collection, [
    { $match: match },
    {
      $group: {
        _id: null,
        projects: { $sum: 1 },
        ...Object.fromEntries(
          Object.entries(fields).map(([key, condition]) => [
            key,
            sumIf(condition),
          ])
        ),
      },
    },
  ])
  const { _id, ...counts } = row ?? {}
  return {
    projects: 0,
    ...Object.fromEntries(Object.keys(fields).map(key => [key, 0])),
    ...counts,
  }
}

const git = provider => async () => {
  const [credentials, states] = await Promise.all([
    getCollectionInternal(`${provider}SyncUserCredentials`),
    getCollectionInternal(`${provider}SyncProjectStates`),
  ])
  const [accounts, projects] = await Promise.all([
    accountCounts(credentials),
    // Git keeps no time of the last good sync, only the state of each project
    projectCounts(states, {}, {
      syncing: { $eq: ['$syncState', 'syncing'] },
      conflicts: { $eq: ['$syncState', 'conflict'] },
      failing: { $eq: ['$syncState', 'error'] },
    }),
  ])
  return { ...accounts, ...projects }
}

const cloud = (credentialsName, linksName) => async () => {
  const [credentials, links] = await Promise.all([
    getCollectionInternal(credentialsName),
    getCollectionInternal(linksName),
  ])
  const [accounts, projects] = await Promise.all([
    accountCounts(credentials),
    projectCounts(links, {}, {
      syncing: { $gt: ['$expires', new Date()] },
      synced: { $gte: ['$lastSyncedAt', daysAgo(1)] },
      conflicts: {
        $gt: [{ $size: { $ifNull: ['$conflicts', []] } }, 0],
      },
      failing: { $eq: [{ $type: '$lastError.code' }, 'string'] },
    }),
  ])
  return { ...accounts, ...projects }
}

async function googleDrive() {
  const [users, projects] = await Promise.all([
    count(db.googleDriveUserCredentials, {
      encryptedAccessToken: { $type: 'string' },
    }),
    projectCounts(
      db.googleDriveProjectStates,
      {
        driveFolderId: { $type: 'string' },
        projectId: { $exists: true },
        unlinked: { $ne: true },
      },
      {
        syncing: {
          $and: [
            { $eq: ['$isSyncing', true] },
            { $gt: ['$lockExpiresAt', new Date()] },
          ],
        },
        synced: { $gte: ['$lastSyncedAt', daysAgo(1)] },
        conflicts: {
          $gt: [{ $size: { $ifNull: ['$conflicts', []] } }, 0],
        },
        failing: {
          $or: [
            { $eq: ['$syncStatus', 'error'] },
            { $eq: ['$syncSuspended', true] },
          ],
        },
      }
    ),
  ])
  return { users, ...projects }
}

const reference = provider =>
  fromPass(readUsers, async ({ rows }) => {
    const [row] = await runPipeline(db.librarySyncStates, [
      { $match: { provider } },
      {
        $group: {
          _id: null,
          synced: sumIf({ $gte: ['$lastSyncedAt', daysAgo(1)] }),
          reconnect: sumIf({ $eq: ['$error', 'relink'] }),
          failing: sumIf({
            $in: ['$error', ['library_full', 'provider_error']],
          }),
        },
      },
    ])
    const { synced = 0, reconnect = 0, failing = 0 } = row ?? {}
    return { users: total(rows, provider), synced, reconnect, failing }
  })

// Why projects of the cloud providers do not sync right now
async function cloudErrors() {
  const names = [
    ...(Settings.enableDropboxSync ? ['dropboxProjectLinks'] : []),
    ...(Settings.enableNextcloudSync ? ['nextcloudProjectLinks'] : []),
  ]
  const rows = await Promise.all(
    names.map(async name =>
      runPipeline(await getCollectionInternal(name), [
        { $match: { 'lastError.code': { $type: 'string' } } },
        { $sortByCount: '$lastError.code' },
      ])
    )
  )
  return knownCounts(rows.flat(), ERROR_CODES)
}

async function driveJobs() {
  const byStatus = async collection => {
    const rows = await runPipeline(collection, [{ $sortByCount: '$status' }])
    return Object.fromEntries(rows.map(row => [row._id, row.count]))
  }
  const [bulk, imports, outbound] = await Promise.all([
    byStatus(db.googleDriveBulkSyncJobs),
    byStatus(db.googleDriveImportJobs),
    count(db.googleDriveProjectStates, { outboundDirtyAt: { $type: 'date' } }),
  ])
  const sum = status => (bulk[status] ?? 0) + (imports[status] ?? 0)
  return {
    outbound,
    queued: sum('queued'),
    running: sum('running'),
    completed: sum('completed'),
    failed: sum('failed'),
  }
}

async function gitActivity() {
  const [audit, failedImports] = await Promise.all([
    auditCounts(
      db.userAuditLogEntries,
      ['link', 'unlink'].flatMap(action =>
        ['github', 'gitlab', 'gitea'].map(provider => `${action}-${provider}`)
      ),
      daysAgo(30)
    ),
    count(db.deletedProjects, {
      // no index covers purged projects by date; see ProjectStats
      _id: { $gte: objectIdAt(daysAgo(30)) },
      'deleterData.deletedAt': { $gte: daysAgo(30) },
      'deleterData.deletedReason': 'github-import-failure',
    }),
  ])
  const sum = action =>
    audit
      .filter(row => row.operation.startsWith(`${action}-`))
      .reduce((total, row) => total + row.count, 0)
  return { linked: sum('link'), unlinked: sum('unlink'), failedImports }
}

async function gitBridge() {
  const tokens = await getCollectionInternal('personalAccessTokens')
  const [row] = await runPipeline(tokens, [
    {
      $match: {
        scopes: 'git_bridge',
        $or: [{ expiresAt: null }, { expiresAt: { $gt: new Date() } }],
      },
    },
    { $group: { _id: '$user_id' } },
    { $count: 'n' },
  ])
  return { users: row?.n ?? 0 }
}

export default {
  key: 'integrations',
  parts: () => {
    const anyGit =
      Settings.enableGithubSync ||
      Settings.enableGitlabSync ||
      Settings.enableGiteaSync
    return {
      ...(Settings.enableGithubSync ? { github: git('github') } : {}),
      ...(Settings.enableGitlabSync ? { gitlab: git('gitlab') } : {}),
      ...(Settings.enableGiteaSync ? { gitea: git('gitea') } : {}),
      ...(Settings.enableGitBridge ? { gitBridge } : {}),
      ...(Settings.enableDropboxSync
        ? {
            dropbox: cloud('dropboxSyncUserCredentials', 'dropboxProjectLinks'),
          }
        : {}),
      ...(Settings.enableGoogleDriveSync ? { googleDrive } : {}),
      ...(Settings.enableNextcloudSync
        ? { nextcloud: cloud('nextcloudCredentials', 'nextcloudProjectLinks') }
        : {}),
      ...(Settings.enableReferences
        ? { zotero: reference('zotero'), mendeley: reference('mendeley') }
        : {}),
      ...(anyGit ? { gitActivity } : {}),
      ...(Settings.enableGoogleDriveSync ? { driveJobs } : {}),
      ...(Settings.enableDropboxSync || Settings.enableNextcloudSync
        ? { cloudErrors }
        : {}),
    }
  },
}
