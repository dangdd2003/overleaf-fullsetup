import { ObjectId, getCollectionInternal } from './lib/mongodb.mjs'
import { accountFor } from './lib/googleDriveLinks.mjs'

// Dropbox links are checked through a cloud account record, which the shared
// file-sync engine creates only when an account is linked. Links made before
// that have no record, so their remote changes would never be checked. This
// creates the records and makes each active link due, so its first sync reads
// it in full: the state it keeps is compared, nothing is deleted.
const tags = ['server-ce', 'server-pro', 'saas']

const migrate = async () => {
  const now = new Date()
  const links = await getCollectionInternal('dropboxProjectLinks')
  const credentials = await getCollectionInternal('dropboxSyncUserCredentials')
  const accounts = await getCollectionInternal('cloudSyncAccounts')

  const users = await links.distinct('userId', { unlinked: { $ne: true } })
  let attached = 0
  for (const userId of users) {
    const creds = await credentials.findOne({
      user_id: new ObjectId(String(userId)),
    })
    // Without a linked account there is no identity to check, so the links wait for a relink
    if (!creds?.dropboxAccountId || creds.reconnectRequired) continue
    const { _id, ...account } = accountFor({
      provider: 'dropbox',
      userId,
      identity: creds.dropboxAccountId,
      now,
    })
    await accounts.updateOne(
      { _id },
      { $setOnInsert: account },
      { upsert: true }
    )
    attached++
  }

  const { modifiedCount } = await links.updateMany(
    { unlinked: { $ne: true }, due: { $exists: false } },
    { $set: { due: now } }
  )
  console.log(
    `Dropbox links: ${attached} accounts attached, ${modifiedCount} links due for their first sync`
  )
}

// The records are only read by the sync, so there is nothing to undo.
const rollback = async () => {}

export default {
  tags,
  migrate,
  rollback,
}
