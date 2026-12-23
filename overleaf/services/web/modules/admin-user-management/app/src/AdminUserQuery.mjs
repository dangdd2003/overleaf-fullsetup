import Settings from '@overleaf/settings'
import { db, ObjectId } from '../../../../app/src/infrastructure/mongodb.mjs'
import { UserAuditLogEntry } from '../../../../app/src/models/UserAuditLogEntry.mjs'
import { authMethodsOf } from './AdminUserSso.mjs'

export function escapeRegExp(string) {
  return string.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

const ONE_YEAR_MS = 365 * 24 * 60 * 60 * 1000
const MAX_PAGE_LIMIT = 200
const STATUS_KEYS = ['all', 'active', 'suspended', 'never_logged_in', 'inactive']
const ROLE_KEYS = ['all', 'admin', 'user']
const AUTH_KEYS = ['all', 'local', 'saml', 'ldap', 'pending']
// names and emails sort as people read them, whatever their case
const COLLATION = { locale: 'en', strength: 2 }
const USER_SORT_KEYS = {
  signUpDate: ['signUpDate'],
  lastActive: ['lastActive'],
  lastLoggedIn: ['lastLoggedIn'],
  email: ['email'],
  first_name: ['first_name'],
  last_name: ['last_name'],
  name: ['last_name', 'first_name', 'email'],
}
const DELETED_SORT_KEYS = {
  deletedAt: ['deleterData.deletedAt'],
  email: ['user.email'],
  name: ['user.last_name', 'user.first_name', 'user.email'],
}

// Only the fields the login-method check and authMethodsOf read. The secret
// hash and the external ids are stripped from each row before it is returned.
const AUTH_LIST_PROJECTION = {
  hashedPassword: 1,
  'samlIdentifiers.providerId': 1,
  'thirdPartyIdentifiers.providerId': 1,
}

export const USER_ADMIN_LIST_PROJECTION = {
  _id: 1,
  email: 1,
  'emails.email': 1,
  'emails.confirmedAt': 1,
  'emails.createdAt': 1,
  first_name: 1,
  last_name: 1,
  isAdmin: 1,
  signUpDate: 1,
  lastActive: 1,
  lastLoggedIn: 1,
  loginCount: 1,
  holdingAccount: 1,
  suspended: 1,
  role: 1,
  institution: 1,
}

export const DELETED_USER_ADMIN_LIST_PROJECTION = {
  _id: 1,
  deleterData: 1,
  'user._id': 1,
  'user.email': 1,
  'user.emails.email': 1,
  'user.emails.confirmedAt': 1,
  'user.first_name': 1,
  'user.last_name': 1,
  'user.signUpDate': 1,
  'user.lastActive': 1,
  'user.lastLoggedIn': 1,
  'user.loginCount': 1,
  'user.isAdmin': 1,
  'user.suspended': 1,
  'user.hashedPassword': 1,
  'user.samlIdentifiers.providerId': 1,
  'user.thirdPartyIdentifiers.providerId': 1,
}

export const USER_DETAIL_PROJECTION = {
  ...USER_ADMIN_LIST_PROJECTION,
  ace: 1,
  features: 1,
}

// Combine non-empty clauses with $and; a single clause is used as-is so
// plain searches keep the same query shape as before.
function combineClauses(...clauses) {
  const nonEmpty = clauses.filter(clause => Object.keys(clause).length > 0)
  if (nonEmpty.length === 0) return {}
  if (nonEmpty.length === 1) return nonEmpty[0]
  return { $and: nonEmpty }
}

function cleanSearchTerm(search) {
  return typeof search === 'string' ? search.trim().slice(0, 100) : ''
}

// Matches the "First Last" the lists show, trimmed of blank names
function fullNameMatch(prefix, term) {
  const fullName = {
    $concat: [
      { $ifNull: [`$${prefix}first_name`, ''] },
      ' ',
      { $ifNull: [`$${prefix}last_name`, ''] },
    ],
  }
  return {
    $expr: {
      $regexMatch: { input: fullName, regex: escapeRegExp(term), options: 'i' },
    },
  }
}

// Matches a prefix or fragment of the id, as typed
function idFragmentMatch(path, term) {
  return {
    $expr: {
      $regexMatch: {
        input: { $toString: `$${path}` },
        regex: escapeRegExp(term),
        options: 'i',
      },
    },
  }
}

function buildSearchMatch(search) {
  const trimmed = cleanSearchTerm(search)
  if (!trimmed) return {}
  const regex = new RegExp(escapeRegExp(trimmed), 'i')
  const $or = [
    { email: regex },
    { first_name: regex },
    { last_name: regex },
    { 'emails.email': regex },
    fullNameMatch('', trimmed),
    idFragmentMatch('_id', trimmed),
  ]
  return { $or }
}

function buildDeletedSearchMatch(search) {
  const trimmed = cleanSearchTerm(search)
  if (!trimmed) return {}
  const regex = new RegExp(escapeRegExp(trimmed), 'i')
  const $or = [
    { 'user.email': regex },
    { 'user.first_name': regex },
    { 'user.last_name': regex },
    { 'user.emails.email': regex },
    fullNameMatch('user.', trimmed),
    idFragmentMatch('deleterData.deletedUserId', trimmed),
  ]
  return { $or }
}

function buildRoleMatch(role, field = 'isAdmin') {
  if (role === 'admin') return { [field]: true }
  if (role === 'user') return { [field]: { $ne: true } }
  return {}
}

// There is no stored login method: LDAP unsets hashedPassword, SAML sets
// samlIdentifiers, OAuth/OIDC adds thirdPartyIdentifiers. An account with none
// of them that has logged in is LDAP; one that never logged in is pending.
export function buildAuthMatch(auth, prefix = '') {
  const f = name => prefix + name
  const passwordSet = { [f('hashedPassword')]: { $type: 'string', $ne: '' } }
  const hasSaml = { [f('samlIdentifiers.0')]: { $exists: true } }
  const hasThirdParty = { [f('thirdPartyIdentifiers.0')]: { $exists: true } }
  const loggedIn = { [f('loginCount')]: { $gt: 0 } }
  switch (auth) {
    case 'local':
      return passwordSet
    case 'saml':
      return hasSaml
    case 'ldap':
      return { $nor: [passwordSet, hasSaml, hasThirdParty], ...loggedIn }
    case 'pending':
      return { $nor: [passwordSet, hasSaml, hasThirdParty, loggedIn] }
    default:
      if (typeof auth === 'string' && auth.startsWith('oidc:')) {
        return { [f('thirdPartyIdentifiers.providerId')]: auth.slice(5) }
      }
      return {}
  }
}

// Status is a derived category; "active" and "inactive" split the users who
// have logged in (loginCount > 0) by whether they were seen in the last year.
export function buildStatusMatch(status, now = Date.now()) {
  const cutoff = new Date(now - ONE_YEAR_MS)
  const recent = [
    { lastActive: { $gte: cutoff } },
    { lastLoggedIn: { $gte: cutoff } },
  ]
  switch (status) {
    case 'suspended':
      return { suspended: true }
    case 'never_logged_in':
      return {
        suspended: { $ne: true },
        $or: [{ loginCount: 0 }, { loginCount: { $exists: false } }],
      }
    case 'active':
      return {
        suspended: { $ne: true },
        loginCount: { $gt: 0 },
        $or: recent,
      }
    case 'inactive':
      return {
        suspended: { $ne: true },
        loginCount: { $gt: 0 },
        $nor: recent,
      }
    default:
      return {}
  }
}

function buildUserMatch({ search, status, role, auth }) {
  return combineClauses(
    buildSearchMatch(search),
    buildStatusMatch(status),
    buildRoleMatch(role),
    buildAuthMatch(auth)
  )
}

// Providers that appear on any account, plus the configured OIDC provider
async function getAuthProviders() {
  const [ids, deletedIds] = await Promise.all([
    db.users.distinct('thirdPartyIdentifiers.providerId'),
    db.deletedUsers.distinct('user.thirdPartyIdentifiers.providerId'),
  ])
  const providerIds = [
    ...new Set([Settings.oidc?.providerId, ...ids, ...deletedIds].filter(Boolean)),
  ].sort()
  return providerIds.map(id => ({
    id,
    name: Settings.oauthProviders?.[id]?.name ?? id,
    configured: id === Settings.oidc?.providerId,
  }))
}

// The deleted-user documents matching the search, role and login filters
function buildDeletedMatch({ search, role, auth }) {
  return combineClauses(
    buildDeletedSearchMatch(search),
    buildRoleMatch(role, 'user.isAdmin'),
    buildAuthMatch(auth, 'user.')
  )
}

// One $facet per group: every option counted over the documents that match the
// other filters of the group, so a group needs one pass over the collection
async function countGroup(collection, base, options) {
  const keys = Object.keys(options)
  const [facets] = await collection
    .aggregate([
      { $match: base },
      {
        $facet: {
          all: [{ $count: 'n' }],
          // facet names cannot hold the dots a provider id may have
          ...Object.fromEntries(
            keys.map((key, i) => [
              `option${i}`,
              [{ $match: options[key] }, { $count: 'n' }],
            ])
          ),
        },
      },
    ])
    .toArray()
  const countOf = facet => facet?.[0]?.n ?? 0
  return Object.fromEntries(
    keys.map((key, i) => [key, countOf(facets[`option${i}`])])
  )
}

// Each group counts with every other filter applied, but not its own
async function countUserGroups({ search, status, role, auth }, providers) {
  const authKeys = [
    ...AUTH_KEYS,
    ...providers.map(provider => `oidc:${provider.id}`),
  ]
  const statusOptions = Object.fromEntries(
    STATUS_KEYS.map(key => [key, buildStatusMatch(key)])
  )
  const roleOptions = Object.fromEntries(
    ROLE_KEYS.map(key => [key, buildRoleMatch(key)])
  )
  const authOptions = Object.fromEntries(
    authKeys.map(key => [key, buildAuthMatch(key)])
  )
  const [statusCounts, roleCounts, authCounts, deleted] = await Promise.all([
    countGroup(
      db.users,
      combineClauses(
        buildSearchMatch(search),
        buildRoleMatch(role),
        buildAuthMatch(auth)
      ),
      statusOptions
    ),
    countGroup(
      db.users,
      combineClauses(
        buildSearchMatch(search),
        buildStatusMatch(status),
        buildAuthMatch(auth)
      ),
      roleOptions
    ),
    countGroup(
      db.users,
      combineClauses(
        buildSearchMatch(search),
        buildStatusMatch(status),
        buildRoleMatch(role)
      ),
      authOptions
    ),
    db.deletedUsers.countDocuments(buildDeletedMatch({ search, role, auth })),
  ])
  return {
    status: { ...statusCounts, deleted },
    role: roleCounts,
    auth: authCounts,
  }
}

// The secondary emails a search term hits, so a row found by one can show it
function matchedSecondaryEmails(user, term) {
  if (!term) return []
  const regex = new RegExp(escapeRegExp(term), 'i')
  return (user.emails ?? [])
    .filter(({ email }) => email !== user.email && regex.test(email))
    .map(({ email, confirmedAt }) => ({
      email,
      confirmed: Boolean(confirmedAt),
    }))
}

// One status per account, in the order admins act on them
export function userStatusOf(user, now = Date.now()) {
  if (user.suspended) return 'suspended'
  if (!(user.loginCount > 0)) return 'pending'
  const lastSeen = user.lastActive || user.lastLoggedIn
  if (!lastSeen || new Date(lastSeen).getTime() < now - ONE_YEAR_MS) {
    return 'inactive'
  }
  return 'active'
}

// Each list row: login methods computed from the fields, then the fields dropped
function toUserListRow(user, term = '') {
  const row = {
    ...user,
    lastActive: user.lastActive || user.lastLoggedIn || null,
    authMethods: authMethodsOf(user),
    matchedEmails: matchedSecondaryEmails(user, term),
    status: userStatusOf(user),
  }
  delete row.hashedPassword
  delete row.samlIdentifiers
  delete row.thirdPartyIdentifiers
  return row
}

// Clamp the requested page to the last one, as after deleting the last rows
function clampPage(page, total, limit) {
  return Math.min(page, Math.max(Math.ceil(total / limit), 1))
}

// Sort keys in the order asked for; _id follows the direction so ties stay stable
function sortCriteria(keys, direction) {
  return {
    ...Object.fromEntries(keys.map(key => [key, direction])),
    _id: direction,
  }
}

function normalizeAuth(auth) {
  if (AUTH_KEYS.includes(auth)) return auth
  if (typeof auth === 'string' && auth.startsWith('oidc:') && auth.length > 5) {
    return auth
  }
  return 'all'
}

export async function getActiveUsers({
  search = '',
  page = 1,
  limit = 20,
  sortBy = 'signUpDate',
  sortOrder = 'desc',
  status = 'all',
  role = 'all',
  auth = 'all',
} = {}) {
  const safeLimit = Math.min(Math.max(parseInt(limit, 10) || 20, 1), MAX_PAGE_LIMIT)
  const safePage = Math.max(parseInt(page, 10) || 1, 1)

  const filters = {
    search,
    status: STATUS_KEYS.includes(status) ? status : 'all',
    role: ROLE_KEYS.includes(role) ? role : 'all',
    auth: normalizeAuth(auth),
  }
  const match = buildUserMatch(filters)

  const sortDir = sortOrder === 'asc' ? 1 : -1
  const sortField = Object.hasOwn(USER_SORT_KEYS, sortBy) ? sortBy : 'signUpDate'
  const criteria = sortCriteria(USER_SORT_KEYS[sortField], sortDir)

  const providers = await getAuthProviders()
  const findPage = pageNumber =>
    db.users
      .find(match, {
        projection: { ...USER_ADMIN_LIST_PROJECTION, ...AUTH_LIST_PROJECTION },
      })
      .sort(criteria)
      .collation(COLLATION)
      .skip((pageNumber - 1) * safeLimit)
      .limit(safeLimit)
      .toArray()
  let [users, counts] = await Promise.all([
    findPage(safePage),
    countUserGroups(filters, providers),
  ])
  const total = counts.status[filters.status]
  const currentPage = clampPage(safePage, total, safeLimit)
  if (currentPage !== safePage) users = await findPage(currentPage)

  return {
    users: users.map(user => toUserListRow(user, cleanSearchTerm(search))),
    total,
    page: currentPage,
    limit: safeLimit,
    totalPages: Math.ceil(total / safeLimit) || 1,
    counts,
    providers,
    // external login methods switched on in the settings, shown even with no accounts
    enabledLogins: {
      ldap: Boolean(Settings.ldap?.enable),
      saml: Boolean(Settings.saml?.enable),
    },
    pageSizes: [10, 20, 50, 100, 200],
  }
}

export async function getDeletedUsers({
  search = '',
  page = 1,
  limit = 20,
  role = 'all',
  auth = 'all',
  sortBy = 'deletedAt',
  sortOrder = 'desc',
} = {}) {
  const safeLimit = Math.min(Math.max(parseInt(limit, 10) || 20, 1), MAX_PAGE_LIMIT)
  const safePage = Math.max(parseInt(page, 10) || 1, 1)
  const term = cleanSearchTerm(search)

  const filters = {
    search: term,
    role: ROLE_KEYS.includes(role) ? role : 'all',
    auth: normalizeAuth(auth),
  }
  const match = buildDeletedMatch(filters)
  const sortDir = sortOrder === 'asc' ? 1 : -1
  const sortField = Object.hasOwn(DELETED_SORT_KEYS, sortBy)
    ? sortBy
    : 'deletedAt'
  const criteria = sortCriteria(DELETED_SORT_KEYS[sortField], sortDir)

  const [activeTotal, providers] = await Promise.all([
    db.users.countDocuments(buildUserMatch({ ...filters, status: 'all' })),
    getAuthProviders(),
  ])
  // The archive is small: both groups in one pass. As above, each one counts
  // with the other filter applied, but not its own.
  const roleMatch = key => buildRoleMatch(key, 'user.isAdmin')
  const authMatch = key => buildAuthMatch(key, 'user.')
  const authKeys = [...AUTH_KEYS, ...providers.map(p => `oidc:${p.id}`)]
  const optionCounts = await countGroup(
    db.deletedUsers,
    buildDeletedSearchMatch(term),
    Object.fromEntries([
      ...ROLE_KEYS.map(key => [
        `role ${key}`,
        combineClauses(roleMatch(key), authMatch(filters.auth)),
      ]),
      ...authKeys.map(key => [
        `auth ${key}`,
        combineClauses(authMatch(key), roleMatch(filters.role)),
      ]),
    ])
  )
  const countsOf = (group, keys) =>
    Object.fromEntries(keys.map(key => [key, optionCounts[`${group} ${key}`]]))
  const counts = {
    role: countsOf('role', ROLE_KEYS),
    auth: countsOf('auth', authKeys),
  }
  const total = counts.role[filters.role]
  const currentPage = clampPage(safePage, total, safeLimit)
  const deletedUsers = await db.deletedUsers
    .aggregate([
      { $match: match },
      { $sort: criteria },
      { $skip: (currentPage - 1) * safeLimit },
      { $limit: safeLimit },
      { $project: DELETED_USER_ADMIN_LIST_PROJECTION },
    ], { collation: COLLATION })
    .toArray()

  return {
    counts: { status: { all: activeTotal, deleted: total }, ...counts },
    providers,
    enabledLogins: { ldap: Boolean(Settings.ldap?.enable), saml: Boolean(Settings.saml?.enable) },
    deletedUsers: deletedUsers.map(doc =>
      doc.user ? { ...doc, user: toUserListRow(doc.user, term) } : doc
    ),
    total,
    page: currentPage,
    limit: safeLimit,
    totalPages: Math.ceil(total / safeLimit) || 1,
    pageSizes: [10, 20, 50, 100, 200],
  }
}

export async function getUserById(userId) {
  if (!ObjectId.isValid(userId)) return null
  const user = await db.users.findOne(
    { _id: new ObjectId(userId) },
    { projection: USER_DETAIL_PROJECTION }
  )
  if (!user) return null
  return {
    ...user,
    lastActive: user.lastActive || user.lastLoggedIn || null,
  }
}

// Entries per operation for one user; ignores any operation filter
export async function getUserAuditLogCounts(userId, searchMatch = {}) {
  const rows = await UserAuditLogEntry.aggregate([
    { $match: { userId: new ObjectId(userId), ...searchMatch } },
    { $group: { _id: '$operation', count: { $sum: 1 } } },
    { $sort: { count: -1, _id: 1 } },
  ]).exec()
  return {
    all: rows.reduce((sum, row) => sum + row.count, 0),
    operations: rows.map(row => ({ operation: row._id, count: row.count })),
  }
}
