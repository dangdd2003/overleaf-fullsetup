import crypto from 'node:crypto'
import LRU from 'lru-cache'
import logger from '@overleaf/logger'
import { withAiAssistFileLock } from './AiAssistFileLock.mjs'
import {
  chats,
  files,
  folderOf,
  inParallel,
  lower,
  pack,
  registerFolder,
  removeFolders,
  totalBytes,
  unpack,
} from './AiAssistCloudData.mjs'

// The storage of AiAssistChatHistoryStore.mjs in S3 and MongoDB. A chat is a
// document of `aiAssistChats` with all but its transcript, which is in S3:
//   chats/<projectId>-<userId>/<chatId>/<object>.json.gz
// Every save writes a new object, points the document at it and then removes
// the old one. So the document never names an object that is not there, a
// reader never sees half a save, and an object never changes.

const ATTEMPTS = 3

/** The document was changed, or its object removed, since it was read. */
class ChangedMeanwhileError extends Error {}

/**
 * Transcripts this process saved or read last, as stored. A run saves and
 * reads the same chat over and over, mostly in one process. They cannot be
 * out of date: objects never change, and the document names the current one.
 */
const recent = new LRU({
  maxSize: 32 * 1024 * 1024,
  sizeCalculation: content => content.length,
  fetchMethod: async path => {
    const content = await files.read(path)
    if (!content) throw new ChangedMeanwhileError('chat transcript not found')
    return content
  },
})

const idOf = (projectId, userId, chatId) =>
  `${folderOf(projectId, userId)}/${chatId}`
const pathOf = (id, object) => `chats/${id}/${object}.json.gz`

function withChatLock(id, task) {
  return withAiAssistFileLock(`chats/${id}`, task)
}

/** Tries again when the chat was changed in the middle of `task`. */
async function retryChanged(task) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await task()
    } catch (err) {
      if (!(err instanceof ChangedMeanwhileError) || attempt === ATTEMPTS) {
        throw err
      }
    }
  }
}

function chatOf(doc) {
  const { _id, object, bytes, messageCount, ...chat } = doc
  return chat
}

function summaryOf(doc) {
  return {
    id: doc.id,
    title: doc.title,
    titleGenerated: doc.titleGenerated,
    mode: doc.mode,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
    messageCount: doc.messageCount,
    totalSteps: doc.stats.totalSteps,
    durationMs: doc.stats.durationMs,
  }
}

/** Nothing waits for this: a file left behind goes with its chat. */
function removeLater(path) {
  files
    .remove(path)
    .catch(err =>
      logger.warn({ err, path }, '[AiAssist] old chat file not removed')
    )
}

/** One chat, read and then written while its lock is held. */
class StoredChat {
  constructor(projectId, userId, chatId) {
    this.projectId = lower(projectId)
    this.userId = lower(userId)
    this.id = idOf(projectId, userId, chatId)
    this.doc = null
    this.text = null
  }

  /** The chat without its transcript: no S3 request. */
  async readHead() {
    this.doc = await chats.findOne({ _id: this.id })
    return this.doc && chatOf(this.doc)
  }

  async read() {
    const chat = await this.readHead()
    if (!chat) return null
    this.text = await unpack(
      await recent.fetch(pathOf(this.id, this.doc.object))
    )
    return { ...chat, transcript: JSON.parse(this.text) }
  }

  /** A failure is not taken for a new chat: the save would lose the old one. */
  readForSave() {
    return this.read()
  }

  /** A chat that came from readHead keeps the transcript that it has. */
  async write({ transcript, ...chat }, checkQuota = null) {
    const doc = {
      ...chat,
      _id: this.id,
      projectId: this.projectId,
      userId: this.userId,
      messageCount: transcript?.length ?? this.doc.messageCount,
      object: this.doc?.object,
      bytes: this.doc?.bytes,
    }
    const text = transcript ? JSON.stringify(transcript) : this.text
    if (text === this.text) {
      await this.commit(doc)
      return summaryOf(doc)
    }

    doc.object = crypto.randomBytes(12).toString('hex')
    doc.bytes = Buffer.byteLength(text)
    const before = this.doc?.bytes ?? 0
    if (checkQuota && doc.bytes > before) {
      const used = await totalBytes(chats, { userId: this.userId })
      checkQuota(before, doc.bytes, used - before)
    }
    if (!this.doc) await registerFolder('chats', this.projectId, this.userId)
    const path = pathOf(this.id, doc.object)
    const content = await pack(text)
    await files.write(path, content)
    try {
      await this.commit(doc)
    } catch (err) {
      // After any other error the document may name the new object
      if (err instanceof ChangedMeanwhileError) removeLater(path)
      throw err
    }
    recent.set(path, content)
    if (this.doc) {
      const oldPath = pathOf(this.id, this.doc.object)
      recent.delete(oldPath)
      removeLater(oldPath)
    }
    return summaryOf(doc)
  }

  /** Replaces only what was read, also if the lock was lost since. */
  async commit(doc) {
    if (this.doc) {
      const { matchedCount } = await chats.replaceOne(
        { _id: this.id, object: this.doc.object },
        doc
      )
      if (matchedCount === 1) return
    } else {
      try {
        await chats.insertOne(doc)
        return
      } catch (err) {
        if (err.code !== 11000) throw err
      }
    }
    throw new ChangedMeanwhileError('chat changed while it was saved')
  }
}

export default {
  update(projectId, userId, chatId, task) {
    return withChatLock(idOf(projectId, userId, chatId), () =>
      retryChanged(() => task(new StoredChat(projectId, userId, chatId)))
    )
  },

  read(projectId, userId, chatId) {
    return retryChanged(() => new StoredChat(projectId, userId, chatId).read())
  },

  async has(projectId, userId, chatId) {
    const id = idOf(projectId, userId, chatId)
    return Boolean(await chats.findOne({ _id: id }))
  },

  async page(projectId, userId, after, size) {
    const docs = await chats
      .find({
        projectId: lower(projectId),
        userId: lower(userId),
        ...(after && {
          $or: [
            { updatedAt: { $lt: after.updatedAt } },
            { updatedAt: after.updatedAt, id: { $lt: after.id } },
          ],
        }),
      })
      .sort({ updatedAt: -1, id: -1 })
      .limit(size + 1)
      .toArray()
    return {
      chats: docs.slice(0, size).map(summaryOf),
      more: docs.length > size,
    }
  },

  async remove(projectId, userId, chatId) {
    const id = idOf(projectId, userId, chatId)
    await withChatLock(id, async () => {
      await chats.deleteOne({ _id: id })
      await files.removeAll(`chats/${id}/`)
    })
  },

  async removeUser(userId) {
    await removeOwned({ userId: lower(userId) })
  },

  async removeProject(projectId) {
    await removeOwned({ projectId: lower(projectId) })
  },

  async excess(userId, keep, max) {
    const docs = await chats
      .find({
        userId: lower(userId),
        _id: { $ne: idOf(keep.projectId, userId, keep.chatId) },
      })
      .sort({ updatedAt: -1 })
      .skip(max - 1)
      .toArray()
    return docs.map(({ projectId, id }) => ({ projectId, chatId: id }))
  },
}

async function removeOwned(owner) {
  // A save that is going on finishes first
  const docs = await chats.find(owner).toArray()
  await inParallel(docs, ({ _id }) =>
    withChatLock(_id, () => chats.deleteOne({ _id }))
  )
  await removeFolders('chats', chats, owner)
}
