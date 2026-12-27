import { db } from './lib/mongodb.mjs'

const tags = ['server-ce', 'server-pro', 'saas']

const OLD_KEY = 'fastCompile'
const NEW_KEY = 'currentPageCompile'

const rename = async (from, to) => {
  // The switch that a site admin set for an account. A deleted account keeps it,
  // because the admin can restore the account. $rename does not work inside
  // arrays, so set the new key and unset the old one for each value.
  for (const [collection, overrides] of [
    [db.users, 'featuresOverrides'],
    [db.deletedUsers, 'user.featuresOverrides'],
  ]) {
    for (const value of [true, false]) {
      await collection.updateMany(
        { [overrides]: { $elemMatch: { [`features.${from}`]: value } } },
        {
          $set: { [`${overrides}.$[override].features.${to}`]: value },
          $unset: { [`${overrides}.$[override].features.${from}`]: '' },
        },
        { arrayFilters: [{ [`override.features.${from}`]: value }] }
      )
    }
  }

  // The audit log of the account, which names the switches by their keys
  await db.userAuditLogEntries.updateMany(
    {
      operation: 'admin-update-features',
      [`info.${from}`]: { $exists: true },
    },
    { $rename: { [`info.${from}`]: `info.${to}` } }
  )
}

const migrate = async () => {
  await rename(OLD_KEY, NEW_KEY)
}

const rollback = async () => {
  await rename(NEW_KEY, OLD_KEY)
}

export default {
  tags,
  migrate,
  rollback,
}
