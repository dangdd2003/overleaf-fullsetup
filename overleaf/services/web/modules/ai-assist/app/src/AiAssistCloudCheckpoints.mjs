import crypto from 'node:crypto'
import logger from '@overleaf/logger'
import { withAiAssistFileLock } from './AiAssistFileLock.mjs'
import {
  checkpoints,
  files,
  folderOf,
  folders,
  inParallel,
  lower,
  pack,
  registerFolder,
  removeFolders,
  totalBytes,
  unpack,
} from './AiAssistCloudData.mjs'

// The storage of AiAssistCheckpointStore.mjs in S3 and MongoDB. A checkpoint is
// a document of `aiAssistCheckpoints`; the texts of its files are in S3:
//   checkpoints/<projectId>-<userId>/<chatId>/<userMessageId>/<sha256>
// In the document an entry has `textKey`, `<userMessageId>/<sha256>`, in place
// of its `originalContent`. So only the first change of a file in a turn sends
// something to S3; what follows changes the document alone.

const folderPath = (projectId, userId, chatId) =>
  `checkpoints/${folderOf(projectId, userId)}/${chatId}`

const idOf = (projectId, userId, chatId, userMessageId) =>
  `${folderOf(projectId, userId)}/${chatId}/${userMessageId}`

const chatQuery = (projectId, userId, chatId) => ({
  projectId: lower(projectId),
  userId: lower(userId),
  chatId,
})

/** The files with `change` done to each entry, and to each of its `others`. */
function mapEntries(entries, change) {
  return Object.fromEntries(
    Object.entries(entries).map(([path, entry]) => [
      path,
      {
        ...change(entry),
        ...(entry.others && { others: entry.others.map(change) }),
      },
    ])
  )
}

function textKeysOf(entries) {
  const keys = new Set()
  mapEntries(entries, entry => {
    if (entry.textKey) keys.add(entry.textKey)
    return entry
  })
  return keys
}

function checkpointOf(doc) {
  const { _id, bytes, textBytes, data, ...checkpoint } = doc
  return { ...checkpoint, ...JSON.parse(data) }
}

/** The document of a checkpoint. `data` is JSON: file paths are no field names. */
function docOf(checkpoint, textBytes) {
  const { files: entries, written, folders: made, ...fields } = checkpoint
  const data = JSON.stringify({
    files: entries,
    ...(written && { written }),
    ...(made && { folders: made }),
  })
  const { projectId, userId, chatId, userMessageId } = checkpoint
  return {
    ...fields,
    ...chatQuery(projectId, userId, chatId),
    _id: idOf(projectId, userId, chatId, userMessageId),
    data,
    textBytes,
    bytes: textBytes + Buffer.byteLength(data),
  }
}

export default {
  update(projectId, userId, chatId, userMessageId, change) {
    const _id = idOf(projectId, userId, chatId, userMessageId)
    return withAiAssistFileLock(`checkpoints/${_id}`, async () => {
      const doc = await checkpoints.findOne({ _id })
      const existing = doc && checkpointOf(doc)
      const stored = existing ? textKeysOf(existing.files) : new Set()
      const checkpoint = change(existing)
      if (!checkpoint) return null

      const texts = new Map()
      const entries = mapEntries(checkpoint.files, entry => {
        if (!entry.originalContent) return entry
        const { originalContent, ...rest } = entry
        const digest = crypto
          .createHash('sha256')
          .update(originalContent)
          .digest('hex')
        const textKey = `${userMessageId}/${digest}`
        if (!stored.has(textKey)) texts.set(textKey, originalContent)
        return { ...rest, textKey }
      })
      if (!doc) await registerFolder('checkpoints', projectId, userId)
      let textBytes = doc?.textBytes ?? 0
      await inParallel(texts, async ([textKey, text]) => {
        textBytes += Buffer.byteLength(text)
        await files.write(
          `${folderPath(projectId, userId, chatId)}/${textKey}`,
          await pack(text)
        )
      })
      await checkpoints.replaceOne(
        { _id },
        docOf({ ...checkpoint, files: entries }, textBytes),
        { upsert: true }
      )
      return checkpoint
    })
  },

  async *readEach(projectId, userId, chatId, userMessageIds) {
    const ids = userMessageIds.map(id => idOf(projectId, userId, chatId, id))
    const docs = await checkpoints.find({ _id: { $in: ids } }).toArray()
    const byId = new Map(docs.map(doc => [doc._id, doc]))
    for (const id of ids) {
      if (byId.has(id)) yield checkpointOf(byId.get(id))
    }
  },

  async withTexts(projectId, userId, chatId, entries) {
    const texts = new Map()
    await inParallel(textKeysOf(entries), async textKey => {
      const path = `${folderPath(projectId, userId, chatId)}/${textKey}`
      const content = await files.read(path)
      // Never taken for an empty file: a rewind would write that
      if (!content) throw new Error('checkpoint text not found')
      texts.set(textKey, await unpack(content))
    })
    return mapEntries(entries, ({ textKey, ...entry }) =>
      textKey ? { ...entry, originalContent: texts.get(textKey) } : entry
    )
  },

  count(projectId, userId, chatId) {
    return checkpoints.countDocuments(chatQuery(projectId, userId, chatId))
  },

  async index(projectId, userId, chatId) {
    return await checkpoints
      .find(chatQuery(projectId, userId, chatId))
      .sort({ createdAt: 1 })
      .project({ _id: 0, userMessageId: 1, createdAt: 1 })
      .toArray()
  },

  async remove(projectId, userId, chatId, userMessageId) {
    await checkpoints.deleteOne({
      _id: idOf(projectId, userId, chatId, userMessageId),
    })
    // The next change of the agent does not wait for this: files left behind
    // go with their chat
    files
      .removeAll(`${folderPath(projectId, userId, chatId)}/${userMessageId}/`)
      .catch(err =>
        logger.warn({ err, chatId }, '[AiAssist] old checkpoint not removed')
      )
  },

  async removeChat(projectId, userId, chatId) {
    await checkpoints.deleteMany(chatQuery(projectId, userId, chatId))
    await files.removeAll(`${folderPath(projectId, userId, chatId)}/`)
  },

  async removeUser(userId) {
    await removeFolders('checkpoints', checkpoints, { userId: lower(userId) })
  },

  async removeProject(projectId) {
    await removeFolders('checkpoints', checkpoints, {
      projectId: lower(projectId),
    })
  },

  bytesOf(projectId, userId, chatId, userMessageIds) {
    return totalBytes(checkpoints, {
      _id: {
        $in: userMessageIds.map(id => idOf(projectId, userId, chatId, id)),
      },
    })
  },

  bytesOfUser(userId) {
    return totalBytes(checkpoints, { userId: lower(userId) })
  },

  async copy(projectId, userId, fromChatId, toChatId, userMessageIds) {
    const from = folderPath(projectId, userId, fromChatId)
    const to = folderPath(projectId, userId, toChatId)
    const docs = await checkpoints
      .find({
        _id: {
          $in: userMessageIds.map(id =>
            idOf(projectId, userId, fromChatId, id)
          ),
        },
      })
      .toArray()
    if (docs.length === 0) return []
    const textKeys = docs.flatMap(doc => [
      ...textKeysOf(checkpointOf(doc).files),
    ])
    await registerFolder('checkpoints', projectId, userId)
    await inParallel(textKeys, textKey =>
      files.copy(`${from}/${textKey}`, `${to}/${textKey}`)
    )
    await inParallel(docs, doc => {
      const _id = idOf(projectId, userId, toChatId, doc.userMessageId)
      return checkpoints.replaceOne(
        { _id },
        { ...doc, _id, chatId: toChatId },
        { upsert: true }
      )
    })
    const copied = new Set(docs.map(doc => doc.userMessageId))
    return userMessageIds.filter(id => copied.has(id))
  },

  /** Kept with the note of the folder, so they go with the checkpoints. */
  async readNewIds(projectId, userId) {
    const folder = await folders.findOne({
      _id: `checkpoints/${folderOf(projectId, userId)}`,
    })
    return folder?.newIds ?? {}
  },

  async saveNewIds(projectId, userId, newIds) {
    const fields = Object.entries(newIds).map(([oldId, newId]) => [
      `newIds.${oldId}`,
      String(newId),
    ])
    await registerFolder(
      'checkpoints',
      projectId,
      userId,
      Object.fromEntries(fields)
    )
  },
}
