import { db } from '../../../../../app/src/infrastructure/mongodb.mjs'
import { fromPass, readUsers, total } from './StatsPasses.mjs'
import { READ_OPTIONS } from './StatsQueries.mjs'

const statuses = async ({ rows }) => ({
  all: total(rows, 'count'),
  ...Object.fromEntries(
    ['active', 'suspended', 'never_logged_in', 'inactive'].map(status => [
      status,
      total(rows, status),
    ])
  ),
  // the hint keeps the count on index keys
  deleted: await db.deletedUsers.countDocuments(
    {},
    { ...READ_OPTIONS, hint: '_id_' }
  ),
})

export const UserCountStats = {
  key: 'userCounts',
  parts: () => ({ statuses: fromPass(readUsers, statuses) }),
}
