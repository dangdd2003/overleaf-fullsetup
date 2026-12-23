import Settings from '@overleaf/settings'
import { db } from '../../../../../app/src/infrastructure/mongodb.mjs'
import UserSessionsRedis from '../../../../../app/src/Features/User/UserSessionsRedis.mjs'
import { countBy, fromPass, readUsers, total } from './StatsPasses.mjs'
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
  runPipeline,
  seriesStart,
} from './StatsQueries.mjs'

const KEYBINDINGS = ['none', 'default', 'vim', 'emacs']

const ACCOUNTS = [
  'activeDay',
  'activeWeek',
  'activeMonth',
  'neverOpenedProject',
  'admins',
  'unconfirmedEmail',
  'waitingForCode',
  'secondaryEmails',
  'betaProgram',
  'adminOverrides',
  'failedSignInDay',
]

function accounts({ rows }) {
  return {
    ...Object.fromEntries(ACCOUNTS.map(key => [key, total(rows, key)])),
    signInMethods: [
      'local',
      'saml',
      'ldap',
      // the GitHub accounts linked for Git sync are not a way to sign in
      ...(Settings.oidc?.providerId ? ['oidc'] : []),
      'pending',
    ]
      .map(key => ({
        key,
        count: total(rows, key),
        // what the user list filters by
        auth: key === 'oidc' ? `oidc:${Settings.oidc.providerId}` : key,
      }))
      .filter(row => row.count > 0),
  }
}

function preferences({ rows }) {
  // '' is how the editor stores "off", and the dark theme
  const named = (counts, emptyKey) =>
    counts.map(row => (row._id === '' ? { ...row, _id: emptyKey } : row))
  const languages = Settings.languages ?? []
  return {
    languages: knownCounts(
      named(countBy(rows, 'language'), 'off'),
      ['off', ...languages.map(language => language.code)],
      'en'
    ).map(row => ({
      ...row,
      name: languages.find(language => language.code === row.key)?.name,
    })),
    themes: knownCounts(
      named(countBy(rows, 'theme'), 'dark').map(row =>
        row._id === 'light-' ? { ...row, _id: 'light' } : row
      ),
      ['dark', 'light', 'system', 'default'],
      'default'
    ),
    keybindings: knownCounts(countBy(rows, 'keybinding'), KEYBINDINGS, 'none'),
    pdfViewers: knownCounts(
      countBy(rows, 'pdfViewer'),
      ['pdfjs', 'native'],
      'pdfjs'
    ),
  }
}

// What happened on a day that is over stays as it was counted
const FIXED_COLUMNS = [
  'created',
  'signIns',
  'people',
  'failedSignIns',
  'passwordResets',
]

async function perDay({ previous } = {}) {
  const since = firstOpenDay(previous)
  // No index serves the dates of deletedUsers, but a record is made when its
  // account is deleted, so the date in its _id narrows the read down
  const recorded = date => ({ _id: { $gte: objectIdAt(date) } })
  const perDayOf = (collection, field, from, filter = {}) =>
    runPipeline(collection, [
      { $match: { ...filter, [field]: { $gte: from } } },
      { $group: { _id: dayOf(`$${field}`), count: { $sum: 1 } } },
    ])
  const [created, createdThenDeleted, deleted, people, audit] =
    await Promise.all([
      perDayOf(db.users, 'signUpDate', since),
      perDayOf(
        db.deletedUsers,
        'deleterData.deletedUserSignUpDate',
        since,
        recorded(since)
      ),
      // all days: a restored account no longer counts as deleted
      perDayOf(
        db.deletedUsers,
        'deleterData.deletedAt',
        seriesStart(),
        recorded(seriesStart())
      ),
      runPipeline(db.userAuditLogEntries, [
        { $match: { timestamp: { $gte: since }, operation: 'login' } },
        { $group: { _id: { day: dayOf('$timestamp'), user: '$userId' } } },
        { $group: { _id: '$_id.day', count: { $sum: 1 } } },
      ]),
      auditCounts(
        db.userAuditLogEntries,
        ['login', 'failed-password-match', 'reset-password'],
        since
      ),
    ])
  const column = (rows, key) =>
    rows.map(row => ({ day: row._id, [key]: row.count }))
  const auditColumns = {
    login: 'signIns',
    'failed-password-match': 'failedSignIns',
    'reset-password': 'passwordResets',
  }
  return fillDays(
    [
      ...daysBefore(previous?.value, since, FIXED_COLUMNS),
      ...column(created, 'created'),
      ...column(createdThenDeleted, 'created'),
      ...column(deleted, 'deleted'),
      ...column(people, 'people'),
      ...audit.map(row => ({
        day: row.day,
        [auditColumns[row.operation]]: row.count,
      })),
    ],
    [...FIXED_COLUMNS, 'deleted']
  )
}

async function deletedAccounts() {
  return {
    restorable: await count(db.deletedUsers, {
      user: { $type: 'object' },
      'deleterData.deletedAt': { $type: 'date' },
    }),
  }
}

// Password reset and activation links; Mongo drops them after 90 days
async function passwordLinks() {
  const [row] = await runPipeline(db.tokens, [
    {
      $match: {
        _id: { $gte: objectIdAt(daysAgo(30)) }, // createdAt has no index
        createdAt: { $gte: daysAgo(30) },
        use: 'password',
      },
    },
    {
      $group: {
        _id: null,
        created: { $sum: 1 },
        used: { $sum: { $cond: [{ $gt: ['$usedAt', null] }, 1, 0] } },
      },
    },
  ])
  return { created: row?.created ?? 0, used: row?.used ?? 0 }
}

// Accounts with a session that has not expired. Only key names are read.
async function sessions({ signal } = {}) {
  const users = new Set()
  const stream = UserSessionsRedis.client().scanStream({
    match: 'UserSessions:*',
    count: 1000,
  })
  for await (const keys of stream) {
    signal?.throwIfAborted()
    for (const key of keys) users.add(key)
  }
  return { signedIn: users.size }
}

async function mostSignIns() {
  const rows = await runPipeline(db.userAuditLogEntries, [
    { $match: { timestamp: { $gte: daysAgo(30) }, operation: 'login' } },
    { $sortByCount: '$userId' },
    { $limit: TOP_LIMIT },
  ])
  return rows.map(row => ({ userId: String(row._id), count: row.count }))
}

export default {
  key: 'users',
  parts: () => ({
    accounts: fromPass(readUsers, accounts),
    perDay: incremental(perDay),
    preferences: fromPass(readUsers, preferences),
    deletedAccounts,
    passwordLinks,
    sessions,
    mostSignIns,
  }),
}
