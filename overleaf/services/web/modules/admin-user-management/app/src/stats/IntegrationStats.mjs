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
const ERROR_CODES = ['reconnect_required', 'rate_limited', 'folder_missing', 'sync_failed']

// The cloud providers that are on, with the id their jobs carry and their links
function enabledCloud() {
  return [
    ['dropbox', Settings.enableDropboxSync, 'dropboxProjectLinks'],
    ['nextcloud', Settings.enableNextcloudSync, 'nextcloudProjectLinks'],
    ['google-drive', Settings.enableGoogleDriveSync, 'googleDriveProjectLinks'],
  ].filter(([, enabled]) => enabled)
}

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
    // A tombstone of an unlinked project is not a link
    projectCounts(links, { unlinked: { $ne: true } }, {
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
  const rows = await Promise.all(
    enabledCloud().map(async ([, , name]) =>
      runPipeline(await getCollectionInternal(name), [
        { $match: { 'lastError.code': { $type: 'string' } } },
        { $sortByCount: '$lastError.code' },
      ])
    )
  )
  return knownCounts(rows.flat(), ERROR_CODES)
}

// Queued, running and finished jobs of the cloud providers, and the projects
// whose changes wait to be sent (links that are due)
async function cloudJobs() {
  const providers = enabledCloud()
  const [jobs, due] = await Promise.all([
    getCollectionInternal('cloudSyncJobs'),
    Promise.all(
      providers.map(async ([, , name]) =>
        count(await getCollectionInternal(name), {
          unlinked: { $ne: true },
          due: { $lte: new Date() },
        })
      )
    ),
  ])
  const rows = await runPipeline(jobs, [
    { $match: { provider: { $in: providers.map(([id]) => id) } } },
    { $sortByCount: '$status' },
  ])
  const byStatus = Object.fromEntries(rows.map(row => [row._id, row.count]))
  return {
    outbound: due.reduce((sum, n) => sum + n, 0),
    queued: byStatus.queued ?? 0,
    running: byStatus.running ?? 0,
    completed: byStatus.completed ?? 0,
    failed: byStatus.failed ?? 0,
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
      ...(Settings.enableGoogleDriveSync
        ? {
            googleDrive: cloud('googleDriveUserCredentials', 'googleDriveProjectLinks'),
          }
        : {}),
      ...(Settings.enableNextcloudSync
        ? { nextcloud: cloud('nextcloudCredentials', 'nextcloudProjectLinks') }
        : {}),
      ...(Settings.enableReferences
        ? { zotero: reference('zotero'), mendeley: reference('mendeley') }
        : {}),
      ...(anyGit ? { gitActivity } : {}),
      ...(enabledCloud().length
        ? { driveJobs: cloudJobs, cloudErrors }
        : {}),
    }
  },
}
