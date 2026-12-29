import { describe, it, expect, vi, beforeEach } from 'vitest'
import {
  ensureCanModifyAdmin,
  ensureCanDeleteUser,
  ensureCanSuspendUser,
  ensureOtherAdminAvailable,
  isObjectIdString,
  isSameUser,
  countActiveAdmins,
  BadRequestError,
  ForbiddenError,
} from '../../../app/src/AdminUserGuards.mjs'
import { db } from '../../../../../app/src/infrastructure/mongodb.mjs'

vi.mock('../../../../../app/src/infrastructure/mongodb.mjs', () => ({
  db: {
    users: {
      countDocuments: vi.fn(),
      findOne: vi.fn(),
    },
  },
}))

describe('AdminUserGuards', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  describe('ensureCanModifyAdmin', () => {
    it('throws BadRequestError if an admin tries to remove their own admin status', async () => {
      await expect(
        ensureCanModifyAdmin('user-1', 'user-1', false)
      ).to.be.rejectedWith(BadRequestError, 'cannot_demote_self')
    })

    it('allows an admin to keep their own admin status', async () => {
      await expect(
        ensureCanModifyAdmin('user-1', 'user-1', true)
      ).to.be.fulfilled
    })

    it('throws ForbiddenError if demoting the last active administrator', async () => {
      db.users.countDocuments.mockResolvedValue(1)

      await expect(
        ensureCanModifyAdmin('admin-1', 'admin-2', false)
      ).to.be.rejectedWith(ForbiddenError, 'cannot_modify_last_admin')

      expect(db.users.countDocuments).toHaveBeenCalledWith({
        isAdmin: true,
        suspended: { $ne: true },
        loginCount: { $gt: 0 },
      })
    })

    it('allows demoting an administrator when multiple active admins exist', async () => {
      db.users.countDocuments.mockResolvedValue(2)

      await expect(
        ensureCanModifyAdmin('admin-1', 'admin-2', false)
      ).to.be.fulfilled
    })

    it('allows promoting any user to administrator without checking count', async () => {
      await expect(
        ensureCanModifyAdmin('admin-1', 'user-2', true)
      ).to.be.fulfilled
      expect(db.users.countDocuments).not.toHaveBeenCalled()
    })

    it('allows setting isAdmin=false on a non-admin or suspended admin even when only one active admin exists', async () => {
      db.users.countDocuments.mockResolvedValue(1)

      db.users.findOne.mockResolvedValueOnce({ isAdmin: false, suspended: false })
      await expect(
        ensureCanModifyAdmin('admin-1', 'user-2', false)
      ).to.be.fulfilled

      db.users.findOne.mockResolvedValueOnce({ isAdmin: true, suspended: true })
      await expect(
        ensureCanModifyAdmin('admin-1', 'admin-suspended', false)
      ).to.be.fulfilled
      expect(db.users.countDocuments).not.toHaveBeenCalled()
    })

    it('still blocks demoting an active admin when only one active admin exists', async () => {
      db.users.findOne.mockResolvedValue({ isAdmin: true, suspended: false, loginCount: 4 })
      db.users.countDocuments.mockResolvedValue(1)

      await expect(
        ensureCanModifyAdmin('admin-1', 'admin-2', false)
      ).to.be.rejectedWith(ForbiddenError, 'cannot_modify_last_admin')
    })
  })

  describe('ensureCanDeleteUser', () => {
    it('throws BadRequestError if an admin tries to delete their own account', async () => {
      const selfUser = { _id: 'admin-1', isAdmin: true }
      await expect(
        ensureCanDeleteUser('admin-1', selfUser)
      ).to.be.rejectedWith(BadRequestError, 'cannot_delete_self')
    })

    it('throws ForbiddenError if deleting the last active administrator', async () => {
      db.users.countDocuments.mockResolvedValue(1)
      const targetAdmin = { _id: 'admin-2', isAdmin: true, loginCount: 4 }

      await expect(
        ensureCanDeleteUser('admin-1', targetAdmin)
      ).to.be.rejectedWith(ForbiddenError, 'cannot_modify_last_admin')
    })

    it('allows deleting a suspended administrator even when only one active admin exists', async () => {
      db.users.countDocuments.mockResolvedValue(1)
      const suspendedAdmin = { _id: 'admin-2', isAdmin: true, suspended: true }

      await expect(
        ensureCanDeleteUser('admin-1', suspendedAdmin)
      ).resolves.not.toThrow()
      expect(db.users.countDocuments).not.toHaveBeenCalled()
    })

    it('allows deleting an administrator when multiple active admins exist', async () => {
      db.users.countDocuments.mockResolvedValue(2)
      const targetAdmin = { _id: 'admin-2', isAdmin: true, loginCount: 4 }

      await expect(
        ensureCanDeleteUser('admin-1', targetAdmin)
      ).to.be.fulfilled
    })

    it('allows deleting a regular non-admin user without querying admin count', async () => {
      const regularUser = { _id: 'user-2', isAdmin: false }

      await expect(
        ensureCanDeleteUser('admin-1', regularUser)
      ).resolves.not.toThrow()
      expect(db.users.countDocuments).not.toHaveBeenCalled()
    })
  })
})

describe('an admin who never logged in, next to one active admin', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    db.users.countDocuments = vi.fn().mockResolvedValue(1)
  })

  it.each([0, undefined])('can be demoted, suspended and deleted (loginCount %s)', async loginCount => {
    const target = { _id: 'admin-2', isAdmin: true, loginCount }
    db.users.findOne.mockResolvedValue(target)
    await expect(ensureCanModifyAdmin('admin-1', 'admin-2', false)).to.be.fulfilled
    await expect(ensureCanSuspendUser('admin-1', target)).to.be.fulfilled
    await expect(ensureCanDeleteUser('admin-1', target)).to.be.fulfilled
  })

  it('leaves the last admin who did log in protected', async () => {
    const target = { _id: 'admin-2', isAdmin: true, loginCount: 1 }
    db.users.findOne.mockResolvedValue(target)
    for (const attempt of [
      ensureCanModifyAdmin('admin-1', 'admin-2', false),
      ensureCanSuspendUser('admin-1', target),
      ensureCanDeleteUser('admin-1', target),
    ]) {
      await expect(attempt).to.be.rejectedWith(ForbiddenError, 'cannot_modify_last_admin')
    }
  })
})

describe('own account in another letter case', () => {
  const own = '65abcdef65abcdef65abcdef'

  it('is the same user', () => {
    expect(isSameUser(own, own.toUpperCase())).toBe(true)
    expect(isSameUser(own, '65abcdef65abcdef65abcde0')).toBe(false)
  })

  it('cannot be demoted, suspended or deleted', async () => {
    const other = own.toUpperCase()
    await expect(ensureCanModifyAdmin(own, other, false)).to.be.rejectedWith(BadRequestError, 'cannot_demote_self')
    await expect(ensureCanSuspendUser(own, { _id: other })).to.be.rejectedWith(BadRequestError, 'cannot_change_own_account')
    await expect(ensureCanDeleteUser(own, { _id: other })).to.be.rejectedWith(BadRequestError, 'cannot_delete_self')
  })
})

describe('ensureOtherAdminAvailable', () => {
  it('does not count an admin who never logged in', async () => {
    db.users.countDocuments = vi.fn().mockResolvedValue(0)
    await expect(
      ensureOtherAdminAvailable({ _id: 'a', isAdmin: true, loginCount: 1 }, { distinct: async () => ['b'] })
    ).to.be.rejectedWith(ForbiddenError, 'cannot_modify_last_admin')
    expect(db.users.countDocuments).toHaveBeenCalledWith({
      _id: { $nin: ['b', 'a'] },
      isAdmin: true,
      suspended: { $ne: true },
      loginCount: { $gt: 0 },
    })
  })

  it('lets an admin who never logged in go, as that leaves as many as before', async () => {
    db.users.countDocuments = vi.fn().mockResolvedValue(0)
    await expect(
      ensureOtherAdminAvailable({ _id: 'a', isAdmin: true }, { distinct: async () => [] })
    ).to.be.fulfilled
  })
})

describe('isObjectIdString', () => {
  it('accepts exactly 24 hex characters', () => {
    expect(isObjectIdString('507f1f77bcf86cd799439011')).toBe(true)
    expect(isObjectIdString('507F1F77BCF86CD799439011')).toBe(true)
  })

  it('rejects 12-character strings, non-hex and non-strings', () => {
    expect(isObjectIdString('abcdefabcdef')).toBe(false)
    expect(isObjectIdString('507f1f77bcf86cd79943901x')).toBe(false)
    expect(isObjectIdString('507f1f77bcf86cd7994390111')).toBe(false)
    expect(isObjectIdString(undefined)).toBe(false)
    expect(isObjectIdString(['507f1f77bcf86cd799439011'])).toBe(false)
  })
})

describe('countActiveAdmins', () => {
  it('counts unsuspended admins who have logged in', async () => {
    db.users.countDocuments = vi.fn().mockResolvedValue(3)
    expect(await countActiveAdmins()).toBe(3)
    expect(db.users.countDocuments).toHaveBeenCalledWith({
      isAdmin: true,
      suspended: { $ne: true },
      loginCount: { $gt: 0 },
    })
  })
})
