import { getCollectionInternal } from './lib/mongodb.mjs'

// Accounts store the compile timeout they were created with. The default was
// 180 seconds and is now -1 (unlimited), so accounts that still have the old
// default get the new one. A limit that an admin set is kept, and nothing
// changes on a site that sets its own default with COMPILE_TIMEOUT.
const tags = ['server-ce', 'server-pro']

const OLD_DEFAULT = 180

const migrate = async () => {
  if (process.env.COMPILE_TIMEOUT) return
  const users = await getCollectionInternal('users')
  const { modifiedCount } = await users.updateMany(
    {
      'features.compileTimeout': OLD_DEFAULT,
      featuresOverrides: {
        $not: { $elemMatch: { 'features.compileTimeout': { $exists: true } } },
      },
    },
    { $set: { 'features.compileTimeout': -1 } }
  )
  console.log(`Compile timeout: ${modifiedCount} accounts are now unlimited`)
}

// Older versions also accept -1, so there is nothing to undo.
const rollback = async () => {}

export default {
  tags,
  migrate,
  rollback,
}
