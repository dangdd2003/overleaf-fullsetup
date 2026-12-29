import mongodb from 'mongodb-legacy'
import { randomUUID } from 'node:crypto'
import * as mongo from '../../../../app/src/infrastructure/mongodb.mjs'
import { authMethodsOf, lockedOnLogin } from './AdminUserSso.mjs'

const { db } = mongo
const ObjectId = Object.keys(mongo).includes('ObjectId')
  ? mongo.ObjectId
  : mongodb.ObjectId
const OBJECT_ID_RE = /^[0-9a-f]{24}$/i

// Strict: ObjectId.isValid also accepts any 12-character string
export function isObjectIdString(value) {
  return typeof value === 'string' && OBJECT_ID_RE.test(value)
}

// MongoDB matches an id in any letter case, so the own-account checks must too
export function isSameUser(userId, otherUserId) {
  return String(userId).toLowerCase() === String(otherUserId).toLowerCase()
}

export class BadRequestError extends Error {
  constructor(message) {
    super(message)
    this.name = 'BadRequestError'
    this.statusCode = 400
  }
}

export class ForbiddenError extends Error {
  constructor(message) {
    super(message)
    this.name = 'ForbiddenError'
    this.statusCode = 403
  }
}

export class NotFoundError extends Error {
  constructor(message) {
    super(message)
    this.name = 'NotFoundError'
    this.statusCode = 404
  }
}

export class ConflictError extends Error {
  constructor(message) {
    super(message)
    this.name = 'ConflictError'
    this.statusCode = 409
  }
}

// Reserve this account before checking how many admins will remain. A slow
// transfer must not block unrelated changes or alter the role in the archive.
export async function withAdminChangeLock(userId, task) {
  const locks = await mongo.getCollectionInternal('adminUserManagementLocks')
  const lock = { _id: new ObjectId(String(userId)), owner: randomUUID() }
  const options = { writeConcern: { w: 'majority' } }
  try {
    await locks.insertOne({ ...lock, startedAt: new Date() }, options)
  } catch (err) {
    if (err?.code === 11000) throw new ConflictError('admin_change_in_progress')
    throw err
  }
  try {
    return await task(locks)
  } finally {
    await locks.deleteOne(lock, options)
  }
}

// A removal in another process may not have reached the user document yet.
// Do not count that account (or our own target) as a remaining administrator,
// nor one who never logged in: that account may not be able to.
export async function ensureOtherAdminAvailable(user, locks) {
  if (!isActiveAdmin(user)) return
  const reserved = await locks.distinct('_id')
  const remaining = await db.users.countDocuments({
    _id: { $nin: [...reserved, user._id] },
    isAdmin: true,
    suspended: { $ne: true },
    loginCount: { $gt: 0 },
  })
  if (!Number.isInteger(remaining) || remaining < 1) {
    throw new ForbiddenError('cannot_modify_last_admin')
  }
}

export async function restoreActiveAdmin(userId) {
  await db.users.updateOne(
    { _id: userId, isAdmin: false },
    { $set: { isAdmin: true } }
  )
}

export async function ensureCanModifyAdmin(callerUserId, targetUserId, newIsAdmin) {
  if (isSameUser(callerUserId, targetUserId) && !newIsAdmin) {
    throw new BadRequestError('cannot_demote_self')
  }

  if (!newIsAdmin) {
    let targetIsActiveAdmin = true
    if (typeof db.users?.findOne === 'function') {
      const targetQuery =
        OBJECT_ID_RE.test(String(targetUserId)) && ObjectId
          ? { _id: new ObjectId(String(targetUserId)) }
          : { _id: targetUserId }
      const targetUser = await db.users.findOne(targetQuery, {
        projection: { isAdmin: 1, suspended: 1, loginCount: 1 },
      })
      if (targetUser) targetIsActiveAdmin = isActiveAdmin(targetUser)
    }
    if (targetIsActiveAdmin) {
      const activeAdminCount = await countActiveAdmins()
      if (!Number.isInteger(activeAdminCount) || activeAdminCount <= 1) {
        throw new ForbiddenError('cannot_modify_last_admin')
      }
    }
  }
}

export async function countActiveAdmins() {
  return db.users.countDocuments({
    isAdmin: true,
    suspended: { $ne: true },
    loginCount: { $gt: 0 },
  })
}

// The same rule as countActiveAdmins, for one loaded user
function isActiveAdmin(user) {
  return Boolean(user.isAdmin && !user.suspended && user.loginCount > 0)
}

async function ensureNotLastActiveAdmin(targetUser) {
  if (isActiveAdmin(targetUser)) {
    const activeAdminCount = await countActiveAdmins()
    if (!Number.isInteger(activeAdminCount) || activeAdminCount <= 1) {
      throw new ForbiddenError('cannot_modify_last_admin')
    }
  }
}

export async function ensureCanDeleteUser(callerUserId, targetUser) {
  if (!targetUser) {
    throw new NotFoundError('user_not_found')
  }

  if (isSameUser(callerUserId, targetUser._id)) {
    throw new BadRequestError('cannot_delete_self')
  }

  await ensureNotLastActiveAdmin(targetUser)
}

export async function ensureCanSuspendUser(callerUserId, targetUser) {
  if (!targetUser) {
    throw new NotFoundError('user_not_found')
  }

  if (isSameUser(callerUserId, targetUser._id)) {
    throw new BadRequestError('cannot_change_own_account')
  }

  await ensureNotLastActiveAdmin(targetUser)
}

// The fields that decide the login methods and the SSO locks, with the
// user's admin-panel feature override, for the account page
const LOGIN_STATE_PROJECTION = {
  first_name: 1,
  last_name: 1,
  loginCount: 1,
  hashedPassword: 1,
  samlIdentifiers: 1,
  thirdPartyIdentifiers: 1,
  lastLoginIp: 1,
  featuresOverrides: 1,
}

export async function loadAccountAuth(userId) {
  const user = await db.users.findOne(
    { _id: new ObjectId(String(userId)) },
    { projection: LOGIN_STATE_PROJECTION }
  )
  return { user, locked: lockedOnLogin(authMethodsOf(user ?? {})) }
}

// The SSO lock check for one account and field ('details' or 'isAdmin')
export async function ensureNotSsoLocked(userId, field) {
  const { locked } = await loadAccountAuth(userId)
  if (locked[field]) {
    throw new BadRequestError('sso_locked')
  }
}
