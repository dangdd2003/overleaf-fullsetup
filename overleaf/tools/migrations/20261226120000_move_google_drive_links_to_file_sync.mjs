import { getCollectionInternal } from './lib/mongodb.mjs'
import {
  accountFor,
  convertDriveProjectState,
} from './lib/googleDriveLinks.mjs'

// Google Drive links move from the old Drive engine (googleDriveProjectStates)
// to the shared file-sync links (googleDriveProjectLinks). Each link keeps its
// owner, its Google account, its Drive folder and the per-document state the
// last sync recorded. Links whose state is not safe to convert are migrated
// without that state, so the first sync merges them and deletes nothing. The
// old collections are not removed here.
const tags = ['server-ce', 'server-pro', 'saas']

const LINKS = 'googleDriveProjectLinks'
const ACCOUNTS = 'cloudSyncAccounts'

const migrate = async () => {
  const now = new Date()
  const states = await getCollectionInternal('googleDriveProjectStates')
  const credentials = await getCollectionInternal('googleDriveUserCredentials')
  const projects = await getCollectionInternal('projects')
  const links = await getCollectionInternal(LINKS)
  const accounts = await getCollectionInternal(ACCOUNTS)

  const credentialsByUser = new Map()
  const accountsDone = new Set()
  // The file-sync indexes are unique per Google account, so two links of one
  // account cannot share a folder id, or a folder name, when they are created
  const folderIds = new Set()
  const folderNames = new Set()
  const counts = { migrated: 0, withoutBase: 0, folderKeyShared: 0 }
  const skipped = {}

  for await (const state of states.find({})) {
    const userId = String(state.userId)
    if (!credentialsByUser.has(userId)) {
      credentialsByUser.set(
        userId,
        await credentials.findOne({ user_id: state.userId })
      )
    }
    const project = await projects.findOne(
      { _id: state.projectId },
      { projection: { owner_ref: 1, name: 1 } }
    )
    const converted = convertDriveProjectState({
      state,
      project,
      credentials: credentialsByUser.get(userId),
      now,
    })
    if (converted.skip) {
      skipped[converted.skip] = (skipped[converted.skip] ?? 0) + 1
      continue
    }

    const { _id, ...fields } = converted.link
    const idKey = `${fields.identity}\n${fields.folderId}`
    const nameKey = `${fields.identity}\n${fields.folderKeys[0]}`
    if (folderIds.has(idKey)) {
      // The Drive folder is already linked by another project of this account
      skipped.already_linked = (skipped.already_linked ?? 0) + 1
      continue
    }
    // Only the name is shared with another project: link by folder id alone
    const sharedName = folderNames.has(nameKey)
    const toWrite = { ...fields }
    if (sharedName) {
      delete toWrite.folderKeys
      counts.folderKeyShared++
    }
    try {
      await links.updateOne(
        { _id },
        { $setOnInsert: toWrite },
        { upsert: true }
      )
    } catch (err) {
      if (err.code !== 11000) throw err
      skipped.already_linked = (skipped.already_linked ?? 0) + 1
      continue
    }
    folderIds.add(idKey)
    if (!sharedName) folderNames.add(nameKey)
    counts.migrated++
    if (converted.withoutBase) counts.withoutBase++

    if (!accountsDone.has(userId)) {
      const { _id: accountId, ...account } = accountFor({
        provider: 'google-drive',
        userId,
        identity: fields.identity,
        now,
      })
      await accounts.updateOne(
        { _id: accountId },
        { $setOnInsert: account },
        { upsert: true }
      )
      accountsDone.add(userId)
    }
  }

  console.log(
    `Google Drive links: ${counts.migrated} migrated, ${counts.withoutBase} with files left to compare, ` +
      `${counts.folderKeyShared} linked by folder id only, skipped ${JSON.stringify(skipped)}`
  )
}

// The old collections are left as they are and the links are kept: the old
// engine no longer runs, so there is nothing to restore.
const rollback = async () => {}

export default {
  tags,
  migrate,
  rollback,
}
