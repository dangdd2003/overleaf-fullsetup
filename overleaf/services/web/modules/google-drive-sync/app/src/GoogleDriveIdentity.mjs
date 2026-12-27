import { db, ObjectId } from '../../../../app/src/infrastructure/mongodb.mjs'

function findCredentials(userId) {
  const id =
    typeof userId === 'string' && ObjectId.isValid(userId)
      ? new ObjectId(userId)
      : userId
  return db.googleDriveUserCredentials.findOne({ user_id: id })
}

/** The linked Google account id, or null when the account needs a reconnect. */
export async function isLinkedIdentity(userId) {
  const doc = await findCredentials(userId)
  return doc && !doc.reconnectRequired ? doc.googleUserId : null
}

/** Also true while the account needs a reconnect. */
export async function hasLinkedAccount(userId) {
  return Boolean(await findCredentials(userId))
}
