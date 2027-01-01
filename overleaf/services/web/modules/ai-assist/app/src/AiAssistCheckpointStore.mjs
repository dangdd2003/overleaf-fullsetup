import { normalizeProjectPath } from './AiAssistProjectPath.mjs'
import fs from 'node:fs/promises'
import Path from 'node:path'
import crypto from 'node:crypto'
import Settings from '@overleaf/settings'
import './ModuleSettings.mjs'
import { withAiAssistFileLock } from './AiAssistFileLock.mjs'

export function computeLineDiff(original, current) {
  if (original === current) return { insertions: 0, deletions: 0 }
  const linesA = original === '' ? [] : original.split('\n')
  const linesB = current === '' ? [] : current.split('\n')
  const m = linesA.length
  const n = linesB.length
  if (m === 0) return { insertions: n, deletions: 0 }
  if (n === 0) return { insertions: 0, deletions: m }

  // Fast path for simple append/prepend
  if (n > m && current.startsWith(original)) {
    return { insertions: n - m, deletions: 0 }
  }

  // Bounded LCS table to prevent large memory spikes
  if (m * n > 4_000_000) {
    // For very large files, compute line difference based on frequency/counts
    const setA = new Set(linesA)
    const setB = new Set(linesB)
    let ins = 0
    let del = 0
    for (const line of linesB) {
      if (!setA.has(line)) ins++
    }
    for (const line of linesA) {
      if (!setB.has(line)) del++
    }
    return { insertions: ins, deletions: del }
  }

  // Two rolling rows of the LCS table: only the last row is needed
  let prev = new Uint32Array(n + 1)
  let curr = new Uint32Array(n + 1)
  for (let i = 0; i < m; i++) {
    for (let j = 0; j < n; j++) {
      if (linesA[i] === linesB[j]) {
        curr[j + 1] = prev[j] + 1
      } else {
        curr[j + 1] = Math.max(curr[j], prev[j + 1])
      }
    }
    ;[prev, curr] = [curr, prev]
  }
  const lcs = prev[n]
  return {
    insertions: n - lcs,
    deletions: m - lcs,
  }
}

const textDigest = text =>
  crypto.createHash('sha256').update(text).digest('hex')

export const OBJECT_ID = /^[0-9a-f]{24}$/i
const CHAT_ID = /^[A-Za-z0-9_-]{1,64}$/
const RESERVED_PROTO_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

export function isValidChatId(chatId) {
  return (
    typeof chatId === 'string' &&
    CHAT_ID.test(chatId) &&
    !RESERVED_PROTO_KEYS.has(chatId)
  )
}

export function isValidUserMessageId(id) {
  return (
    typeof id === 'string' &&
    id.length > 0 &&
    id.length <= 128 &&
    /^[A-Za-z0-9_.-]+$/.test(id) &&
    !id.includes('..')
  )
}

export function baseDir() {
  return (
    Settings.aiAssist?.checkpointsDir ||
    (Settings.aiAssist?.chatHistoryDir
      ? Path.join(Settings.aiAssist.chatHistoryDir, 'checkpoints')
      : '/var/lib/overleaf/data/ai-assist/checkpoints')
  )
}

function validIds(projectId, userId, chatId) {
  return (
    OBJECT_ID.test(String(projectId)) &&
    OBJECT_ID.test(String(userId)) &&
    isValidChatId(chatId)
  )
}

function checkIds(projectId, userId, chatId, userMessageId) {
  if (!isValidUserMessageId(userMessageId)) {
    throw new Error('invalid user message id')
  }
  if (!OBJECT_ID.test(String(projectId)) || !OBJECT_ID.test(String(userId))) {
    throw new Error('invalid project or user id')
  }
  if (!isValidChatId(chatId)) throw new Error('invalid chat id')
}

function dirFor(projectId, userId, chatId) {
  return Path.join(baseDir(), `${projectId}-${userId}`, chatId)
}

function fileFor(projectId, userId, chatId, userMessageId) {
  return Path.join(dirFor(projectId, userId, chatId), `${userMessageId}.json`)
}

// Checkpoints of a chat are kept at most this many (the oldest are pruned),
// so a long chat cannot grow its snapshot directory without limit. Rewinding
// the recent turns never needs the pruned ones.
export const MAX_CHECKPOINTS_PER_CHAT = 100

/**
 * Bytes of checkpoints a user keeps across all their projects before a fork
 * copies no more: every fork would otherwise double what its chat takes.
 */
export const MAX_CHECKPOINT_BYTES_PER_USER = 512 * 1024 * 1024

async function writeCheckpoint(file, checkpoint) {
  const content = JSON.stringify(checkpoint, null, 2)
  // A user's deletion may remove the directory between the mkdir and the
  // write; the write is then tried once more, into a fresh directory.
  for (let attempt = 0; ; attempt++) {
    await fs.mkdir(Path.dirname(file), { recursive: true })
    const tmp = `${file}.${crypto.randomBytes(6).toString('hex')}.tmp`
    try {
      await fs.writeFile(tmp, content)
      await fs.rename(tmp, file)
      return
    } catch (err) {
      await fs.rm(tmp, { force: true }).catch(() => {})
      if (err.code !== 'ENOENT' || attempt > 0) throw err
    }
  }
}

async function readCheckpoint(file) {
  try {
    const checkpoint = JSON.parse(await fs.readFile(file, 'utf8'))
    checkpoint.files = normalizeCheckpointFiles(checkpoint.files)
    return checkpoint
  } catch (err) {
    if (err.code === 'ENOENT') return null
    throw err
  }
}

// The ids of files that a rewind made anew, by their old ids. Every chat of the
// user in the project then still knows which files its entries are about.
const newIdsFile = (projectId, userId) =>
  Path.join(baseDir(), `${projectId}-${userId}`, 'new-ids.json')

async function readNewIds(projectId, userId) {
  try {
    return JSON.parse(await fs.readFile(newIdsFile(projectId, userId), 'utf8'))
  } catch (err) {
    if (err.code === 'ENOENT') return {}
    throw err
  }
}

export async function saveNewIds(projectId, userId, newIds) {
  await storage.saveNewIds(projectId, userId, newIds)
}

/**
 * Adds what a file was before a change. The first time that a path or an id is
 * seen wins, so a file that moved keeps the one entry with its first path.
 * - `kind` ('doc' or 'file') is set once a file was moved or deleted: only then
 *   does rewind also give it its path back.
 * - `replacedBy` has the ids of the files the agent made at a path whose first
 *   file had moved away. Rewind deletes them.
 * - `others` are files of someone else that came to the path later, each with its
 *   text before the agent changed it.
 * - `isPlanned` is a file that create_file was about to make. It counts for
 *   nothing until the entry with its id comes: what is at the path then may be
 *   a file of someone else.
 * - `textKey` is there in place of `originalContent` when the text is in S3 and
 *   was not read. It ends with the text's digest.
 * Gives true when the file was not in the entries yet.
 */
function addEntry(files, key, info) {
  const id = info.docId
  const isIdOf = entry =>
    entry.docId === id ||
    Boolean(entry.replacedBy?.includes(id)) ||
    Boolean(entry.others?.some(other => other.docId === id))
  const known = id && Object.values(files).find(isIdOf)
  const entry = known || (Object.hasOwn(files, key) ? files[key] : null)
  if (!entry || (entry.isPlanned && !known)) {
    files[key] = { ...info }
    return true
  }
  let isAdded = false
  if (id && !known) {
    if (entry.isNew && !entry.docId) entry.docId = id
    else if (info.isNew) entry.replacedBy = [...(entry.replacedBy ?? []), id]
    else if (entry.docId) {
      const { originalContent, textKey, kind } = info
      entry.others = [
        ...(entry.others ?? []),
        {
          docId: id,
          originalContent,
          ...(textKey && { textKey }),
          ...(kind && { kind }),
        },
      ]
      isAdded = true
    }
  }
  if (info.kind) {
    const file = [entry, ...(entry.others ?? [])].find(
      ({ docId }) => docId === id
    )
    if (file) file.kind ??= info.kind
  }
  if (info.replacedBy) {
    entry.replacedBy = [
      ...new Set([...(entry.replacedBy ?? []), ...info.replacedBy]),
    ]
  }
  for (const other of info.others ?? []) addEntry(files, key, other)
  return isAdded
}

export async function saveCheckpoint(
  projectId,
  userId,
  chatId,
  userMessageId,
  data = {}
) {
  checkIds(projectId, userId, chatId, userMessageId)
  let isNew = false
  const added = []
  const checkpoint = await storage.update(projectId, userId, chatId, userMessageId, existing => {
    isNew = !existing
    const now = Date.now()
    const existingFiles = existing?.files || {}
    const incomingFiles = data?.files ? data.files : data
    const mergedFiles = Object.assign(Object.create(null), existingFiles)

    if (incomingFiles && typeof incomingFiles === 'object') {
      for (const [filePath, fileInfo] of Object.entries(incomingFiles)) {
        const key = normalizeProjectPath(filePath)
        if (key) {
          const docId = fileInfo?.docId ? String(fileInfo.docId) : null
          const isAdded = addEntry(mergedFiles, key, {
            originalContent: fileInfo?.originalContent ?? '',
            docId,
            isNew: Boolean(fileInfo?.isNew),
            ...(fileInfo?.isPlanned && { isPlanned: true }),
            ...(fileInfo?.kind && { kind: fileInfo.kind }),
            ...(fileInfo?.kind === 'file' && {
              hash: fileInfo.hash,
              linkedFileData: fileInfo.linkedFileData ?? null,
            }),
          })
          if (isAdded) added.push({ path: key, docId })
        }
      }
    }

    return {
      version: 1,
      projectId: String(projectId),
      userId: String(userId),
      chatId,
      userMessageId,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      files: mergedFiles,
      ...(existing?.written && { written: existing.written }),
      ...(existing?.folders && { folders: existing.folders }),
    }
  })
  if (isNew) {
    await pruneChatCheckpoints(projectId, userId, chatId, userMessageId).catch(
      () => {}
    )
  }
  return { ...checkpoint, added }
}

/** Digest of the text that a document had before the change, if it existed. */
function originalDigest(files, docId) {
  for (const entry of Object.values(files)) {
    const item =
      entry.docId === docId && !entry.isNew
        ? entry
        : entry.others?.find(other => other.docId === docId)
    if (!item) continue
    if (item.textKey) return item.textKey.split('/').pop()
    return typeof item.originalContent === 'string'
      ? textDigest(item.originalContent)
      : undefined
  }
}

/**
 * Records what the agent's writes left in the documents, so a rewind can tell
 * whether someone has written in them since. `before` is the text right before
 * a write (null for a new file): when it is not what the agent knew, someone
 * else's text is in the document, as it is when `concurrent` is set.
 * `isTracked`: the write was saved as tracked changes.
 * `folders` are the ids of the folders that the write made.
 */
export async function recordWrites(
  projectId,
  userId,
  chatId,
  userMessageId,
  { writes = [], folders = [] }
) {
  checkIds(projectId, userId, chatId, userMessageId)
  await storage.update(projectId, userId, chatId, userMessageId, checkpoint => {
    if (!checkpoint) return null
    for (const { docId, before, after, concurrent, isTracked } of writes) {
      checkpoint.written ??= {}
      const prior = checkpoint.written[docId]
      const first = before === null ? null : textDigest(before)
      const isKnown =
        before === null ||
        first === prior?.last ||
        first === originalDigest(checkpoint.files, docId)
      checkpoint.written[docId] = {
        first: prior ? prior.first : first,
        last: textDigest(after),
        userEdited: Boolean(prior?.userEdited || concurrent || !isKnown),
        ...((prior?.isTracked || isTracked) && { isTracked: true }),
      }
    }
    if (folders.length > 0) {
      checkpoint.folders = [
        ...new Set([...(checkpoint.folders ?? []), ...folders]),
      ]
    }
    return checkpoint
  })
}

/**
 * Why a document that holds `text` must not be changed by a rewind, or null.
 * `original` is what the rewind would give it, null for a file to be deleted.
 * `written` is the record of the merged checkpoint.
 */
export function reasonToKeep(written, docId, text, original) {
  if (text === original) return null
  const record = written?.[docId]
  // Older checkpoints have no record: the text is never overwritten unchecked
  if (!record || record.unverified) return 'unverified'
  if (record.userEdited || !record.digests.includes(textDigest(text))) {
    return 'edited'
  }
  return null
}

/** Takes entries out again whose files were not changed after all. */
export async function dropEntries(
  projectId,
  userId,
  chatId,
  userMessageId,
  dropped
) {
  checkIds(projectId, userId, chatId, userMessageId)
  await storage.update(projectId, userId, chatId, userMessageId, checkpoint => {
    if (!checkpoint) return null
    for (const { path, docId } of dropped) {
      const entry = checkpoint.files[path]
      if (entry?.others?.some(other => other.docId === docId)) {
        entry.others = entry.others.filter(other => other.docId !== docId)
      } else {
        delete checkpoint.files[path]
      }
    }
    return checkpoint
  })
}

/** Removes a chat's oldest checkpoints past MAX_CHECKPOINTS_PER_CHAT, never `keepId`. */
async function pruneChatCheckpoints(projectId, userId, chatId, keepId) {
  // Counted first: they are read only when there are too many
  if ((await storage.count(projectId, userId, chatId)) <= MAX_CHECKPOINTS_PER_CHAT) {
    return
  }
  const index = await storage.index(projectId, userId, chatId)
  const excess = index.length - MAX_CHECKPOINTS_PER_CHAT
  const victims = index
    .filter(item => item.userMessageId !== keepId)
    .slice(0, Math.max(0, excess))
  for (const { userMessageId } of victims) {
    await storage
      .remove(projectId, userId, chatId, userMessageId)
      .catch(() => {})
  }
}

/** The checkpoint directories whose names match `pattern` (group 1: project id, group 2: user id). */
async function checkpointDirsMatching(pattern) {
  let entries
  try {
    entries = await fs.readdir(baseDir(), { withFileTypes: true })
  } catch (err) {
    if (err.code === 'ENOENT') return []
    throw err
  }
  // Only real directories: a symlink in the data dir is never followed
  return entries
    .filter(entry => entry.isDirectory() && pattern.test(entry.name))
    .map(entry => Path.join(baseDir(), entry.name))
}

/** The checkpoint directories of a user, one per project. */
async function userCheckpointDirs(userId) {
  if (!OBJECT_ID.test(String(userId))) throw new Error('invalid user id')
  return checkpointDirsMatching(new RegExp(`^[0-9a-f]{24}-${userId}$`, 'i'))
}

async function totalBytes(files) {
  const sizes = await mapWithLimit(files, INDEX_READ_CONCURRENCY, async file => {
    const stat = await fs.lstat(file).catch(() => null)
    return stat?.isFile() ? stat.size : 0
  })
  return sizes.reduce((sum, size) => sum + size, 0)
}

async function checkpointBytesOf(userId) {
  let bytes = 0
  for (const dir of await userCheckpointDirs(userId)) {
    const names = await fs.readdir(dir, { recursive: true }).catch(() => [])
    bytes += await totalBytes(names.map(name => Path.join(dir, name)))
  }
  return bytes
}

/** Deletes every checkpoint a user has, in all their projects. Safe to repeat. */
export async function deleteUserCheckpoints(userId) {
  if (!OBJECT_ID.test(String(userId))) throw new Error('invalid user id')
  await storage.removeUser(userId)
}

/** Deletes every checkpoint of a project, of every user. Safe to repeat. */
export async function deleteProjectCheckpoints(projectId) {
  if (!OBJECT_ID.test(String(projectId))) throw new Error('invalid project id')
  await storage.removeProject(projectId)
}

export async function getCheckpoint(projectId, userId, chatId, userMessageId) {
  if (!validIds(projectId, userId, chatId)) return null
  if (!isValidUserMessageId(userMessageId)) return null
  for await (const checkpoint of storage.readEach(projectId, userId, chatId, [
    userMessageId,
  ])) {
    const files = await storage.withTexts(projectId, userId, chatId, checkpoint.files)
    return { ...checkpoint, files }
  }
  return null
}

/** Most checkpoint files read at once when a chat's index is loaded. */
const INDEX_READ_CONCURRENCY = 8

/** Runs `fn` over `items` with at most `limit` in flight; results keep their order. */
export async function mapWithLimit(items, limit, fn) {
  const results = new Array(items.length)
  let next = 0
  const worker = async () => {
    while (next < items.length) {
      const index = next++
      results[index] = await fn(items[index], index)
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, worker)
  )
  return results
}

/** The chat's checkpoints, oldest first, from their files. */
async function readCheckpointIndex(projectId, userId, chatId) {
  const dir = dirFor(projectId, userId, chatId)
  let entries
  try {
    entries = await fs.readdir(dir, { withFileTypes: true })
  } catch (err) {
    if (err.code === 'ENOENT') return []
    throw err
  }

  const jsonFiles = entries
    .filter(e => e.isFile() && e.name.endsWith('.json'))
    .map(e => e.name)

  // A bounded number at a time: a chat with many checkpoints must not open
  // every file at once
  const loaded = await mapWithLimit(jsonFiles, INDEX_READ_CONCURRENCY, async name => {
    const userMessageId = name.slice(0, -5)
    try {
      const data = await readCheckpoint(Path.join(dir, name))
      return {
        userMessageId,
        createdAt: data?.createdAt ?? 0,
      }
    } catch {
      return { userMessageId, createdAt: 0 }
    }
  })

  loaded.sort((a, b) => a.createdAt - b.createdAt)
  return loaded
}

/** The checkpoints as files of this module's directory. */
const localFiles = {
  /**
   * Gives `change` the checkpoint, or null, and stores what it returns, all
   * with the checkpoint's lock held. Nothing is stored when it returns null.
   */
  update(projectId, userId, chatId, userMessageId, change) {
    const file = fileFor(projectId, userId, chatId, userMessageId)
    return withAiAssistFileLock(file, async () => {
      const checkpoint = change(await readCheckpoint(file))
      if (checkpoint) await writeCheckpoint(file, checkpoint)
      return checkpoint
    })
  },

  /** Those of `userMessageIds` that exist, in that order, maybe without texts. */
  async *readEach(projectId, userId, chatId, userMessageIds) {
    for (const id of userMessageIds) {
      const checkpoint = await readCheckpoint(
        fileFor(projectId, userId, chatId, id)
      )
      if (checkpoint) yield checkpoint
    }
  },

  /** The entries of readEach with their texts. */
  async withTexts(projectId, userId, chatId, files) {
    return files
  },

  async count(projectId, userId, chatId) {
    try {
      const names = await fs.readdir(dirFor(projectId, userId, chatId))
      return names.filter(name => name.endsWith('.json')).length
    } catch (err) {
      if (err.code === 'ENOENT') return 0
      throw err
    }
  },

  index: readCheckpointIndex,

  async remove(projectId, userId, chatId, userMessageId) {
    await fs.rm(fileFor(projectId, userId, chatId, userMessageId), {
      force: true,
    })
  },

  async removeChat(projectId, userId, chatId) {
    await fs.rm(dirFor(projectId, userId, chatId), { recursive: true, force: true })
  },

  async removeUser(userId) {
    for (const dir of await userCheckpointDirs(userId)) {
      await fs.rm(dir, { recursive: true, force: true })
    }
  },

  async removeProject(projectId) {
    const pattern = new RegExp(`^${projectId}-[0-9a-f]{24}$`, 'i')
    for (const dir of await checkpointDirsMatching(pattern)) {
      await fs.rm(dir, { recursive: true, force: true })
    }
  },

  bytesOf(projectId, userId, chatId, userMessageIds) {
    return totalBytes(
      userMessageIds.map(id => fileFor(projectId, userId, chatId, id))
    )
  },

  bytesOfUser: checkpointBytesOf,

  /** Copies checkpoints to another chat and gives the ids of those that exist. */
  async copy(projectId, userId, fromChatId, toChatId, userMessageIds) {
    const copied = []
    for (const id of userMessageIds) {
      const checkpoint = await readCheckpoint(
        fileFor(projectId, userId, fromChatId, id)
      )
      if (!checkpoint) continue
      const file = fileFor(projectId, userId, toChatId, id)
      await withAiAssistFileLock(file, () =>
        writeCheckpoint(file, { ...checkpoint, chatId: toChatId })
      )
      copied.push(id)
    }
    return copied
  },

  readNewIds,

  async saveNewIds(projectId, userId, newIds) {
    const file = newIdsFile(projectId, userId)
    await withAiAssistFileLock(file, async () =>
      writeCheckpoint(file, {
        ...(await readNewIds(projectId, userId)),
        ...newIds,
      })
    )
  },
}

/** Where the checkpoints are kept. Both have the interface of localFiles. */
const storage = Settings.aiConversationFiles
  ? (await import('./AiAssistCloudCheckpoints.mjs')).default
  : localFiles

const REWIND_MAX_MESSAGES = 500

// Older checkpoints may contain backslashes, leading slashes or ./ segments.
// Preserve the first snapshot when multiple spellings name the same file.
function normalizeCheckpointFiles(files) {
  const normalized = {}
  for (const [filePath, info] of Object.entries(files || {})) {
    const key = normalizeProjectPath(filePath)
    if (key && !Object.hasOwn(normalized, key)) normalized[key] = info
  }
  return normalized
}

// Ordered user message ids from M onward. An explicit transcript order from
// the client wins; otherwise use checkpoint creation times.
async function rewindMessageIds(projectId, userId, chatId, userMessageId, ids) {
  if (Array.isArray(ids) && ids.length > 0) {
    const valid = ids.filter(isValidUserMessageId)
    const ordered = valid[0] === userMessageId ? valid : [userMessageId, ...valid]
    return [...new Set(ordered)].slice(0, REWIND_MAX_MESSAGES)
  }

  const index = await storage.index(projectId, userId, chatId)
  const own = index.find(item => item.userMessageId === userMessageId)
  if (!own) return [userMessageId]
  return index
    .filter(
      item =>
        item.userMessageId === userMessageId || item.createdAt >= own.createdAt
    )
    .map(item => item.userMessageId)
    .slice(0, REWIND_MAX_MESSAGES)
}

// Project state right before M's turn: merges the checkpoints of M and every
// later user message. First-seen wins per file (see addEntry), since a file's
// originalContent in a later checkpoint is its state after M only if M did not
// touch it.
export async function getRewindCheckpoint(
  projectId,
  userId,
  chatId,
  userMessageId,
  { userMessageIds } = {}
) {
  if (!validIds(projectId, userId, chatId)) return null
  if (!isValidUserMessageId(userMessageId)) return null

  const ids = await rewindMessageIds(
    projectId,
    userId,
    chatId,
    userMessageId,
    userMessageIds
  )

  const newIds = await storage.readNewIds(projectId, userId)
  const latest = docId => {
    while (Object.hasOwn(newIds, docId)) docId = newIds[docId]
    return docId
  }
  const files = {}
  const written = {}
  const folders = new Set()
  const recordOf = docId =>
    (written[latest(docId)] ??= { digests: [], userEdited: false })
  for await (const checkpoint of storage.readEach(projectId, userId, chatId, ids)) {
    for (const folder of checkpoint?.folders ?? []) folders.add(folder)
    // A document that was changed with no record of the result cannot be checked
    for (const info of Object.values(checkpoint?.files || {})) {
      const changed = [
        ...(info.isNew ? [] : [info]),
        ...(info.others ?? []),
      ].filter(({ docId, kind }) => docId && kind !== 'file')
      for (const { docId } of changed) {
        if (!checkpoint.written?.[docId]) recordOf(docId).unverified = true
      }
    }
    for (const [docId, { first, last, userEdited, isTracked }] of Object.entries(
      checkpoint?.written ?? {}
    )) {
      const record = recordOf(docId)
      // Written between two turns: the agent never left the document like this
      if (first && record.digests.length && !record.digests.includes(first)) {
        record.userEdited = true
      }
      record.userEdited ||= userEdited
      if (isTracked) record.isTracked = true
      record.digests.push(...(first ? [first] : []), last)
    }
    for (const [filePath, fileInfo] of Object.entries(checkpoint?.files || {})) {
      const key = normalizeProjectPath(filePath)
      if (!key || fileInfo.isPlanned) continue
      addEntry(files, key, {
        ...fileInfo,
        docId: latest(fileInfo.docId),
        ...(fileInfo.replacedBy && {
          replacedBy: fileInfo.replacedBy.map(latest),
        }),
        ...(fileInfo.others && {
          others: fileInfo.others.map(other => ({
            ...other,
            docId: latest(other.docId),
          })),
        }),
      })
    }
  }

  if (Object.keys(files).length === 0) return null
  return {
    userMessageId,
    files: await storage.withTexts(projectId, userId, chatId, files),
    written,
    folders: [...folders],
  }
}

function extractFileContent(val) {
  if (val === null || val === undefined) return null
  if (typeof val === 'string') return val
  if (Array.isArray(val?.lines)) return val.lines.join('\n')
  if (typeof val?.content === 'string') return val.content
  return String(val)
}

// Looks up current files by normalized path. The normalized index is built
// once, on the first key that misses an exact match, and keeps the first entry
// for each path.
function currentFileLookup(currentFiles) {
  if (!currentFiles || typeof currentFiles !== 'object') return () => null
  let byNormalizedPath = null
  return targetPath => {
    const norm = normalizeProjectPath(targetPath)
    if (Object.hasOwn(currentFiles, norm)) return currentFiles[norm]
    if (!byNormalizedPath) {
      byNormalizedPath = new Map()
      for (const [filePath, content] of Object.entries(currentFiles)) {
        const key = normalizeProjectPath(filePath)
        if (!byNormalizedPath.has(key)) byNormalizedPath.set(key, content)
      }
    }
    return byNormalizedPath.get(norm)
  }
}

export async function checkRewind(
  projectId,
  userId,
  chatId,
  userMessageId,
  currentFiles = {},
  { userMessageIds, checkpoint: precomputed, skippedFiles = [] } = {}
) {
  // A caller that already merged the rewind checkpoint passes it on
  const checkpoint =
    precomputed !== undefined
      ? precomputed
      : await getRewindCheckpoint(projectId, userId, chatId, userMessageId, {
          userMessageIds,
        })
  if (!checkpoint) {
    return {
      canRewind: false,
      filesChanged: [],
      insertions: 0,
      deletions: 0,
    }
  }

  const filesChanged = []
  let insertions = 0
  let deletions = 0

  const currentFileAt = currentFileLookup(currentFiles)
  const skipped = new Set(skippedFiles.map(({ path }) => path))
  for (const [filePath, fileInfo] of Object.entries(normalizeCheckpointFiles(checkpoint.files))) {
    if (skipped.has(filePath)) continue
    const originalContent = fileInfo?.originalContent ?? ''
    const isNew = Boolean(fileInfo?.isNew)
    const current = currentFileAt(filePath)
    const currentContent = extractFileContent(current)
    // A file whose path is given has moved when that is another one, and an
    // uploaded file has no text to compare
    const hasMoved = current?.path !== undefined && current.path !== filePath

    if (isNew) {
      if (currentContent !== null) {
        filesChanged.push(filePath)
        const lines = currentContent === '' ? 0 : currentContent.split('\n').length
        insertions += lines
      }
    } else {
      if (currentContent !== null) {
        if (hasMoved || originalContent !== currentContent) {
          filesChanged.push(filePath)
          const diff = computeLineDiff(originalContent, currentContent)
          insertions += diff.insertions
          deletions += diff.deletions
        }
      } else {
        filesChanged.push(filePath)
        const lines = originalContent === '' ? 0 : originalContent.split('\n').length
        deletions += lines
      }
    }
  }

  return {
    canRewind: filesChanged.length > 0,
    filesChanged,
    insertions,
    deletions,
    skippedFiles,
  }
}

export async function deleteChatCheckpoints(projectId, userId, chatId) {
  if (!validIds(projectId, userId, chatId)) return
  await storage.removeChat(projectId, userId, chatId)
}

// Copies checkpoints of a forked chat so its code can still be rewound: all of
// them or, when they would take the user past their quota, none.
export async function copyCheckpoints(
  projectId,
  userId,
  fromChatId,
  toChatId,
  userMessageIds
) {
  if (fromChatId === toChatId) return []
  if (!isValidChatId(fromChatId) || !isValidChatId(toChatId)) return []
  if (!Array.isArray(userMessageIds)) return []

  const ids = [...new Set(userMessageIds.filter(isValidUserMessageId))].slice(
    0,
    REWIND_MAX_MESSAGES
  )
  // One fork of a user at a time, so each counts what the last one copied
  return withAiAssistFileLock(Path.join(baseDir(), `fork-${userId}`), async () => {
    const needed = await storage.bytesOf(projectId, userId, fromChatId, ids)
    const used = await storage.bytesOfUser(userId)
    if (used + needed > MAX_CHECKPOINT_BYTES_PER_USER) return []

    const copied = await storage.copy(projectId, userId, fromChatId, toChatId, ids)
    if (copied.length > 0) {
      await pruneChatCheckpoints(projectId, userId, toChatId, null).catch(() => {})
    }
    return copied
  })
}

export default {
  baseDir,
  saveCheckpoint,
  dropEntries,
  recordWrites,
  getCheckpoint,
  getRewindCheckpoint,
  checkRewind,
  deleteChatCheckpoints,
  deleteUserCheckpoints,
  deleteProjectCheckpoints,
  copyCheckpoints,
  saveNewIds,
  isValidChatId,
  isValidUserMessageId,
}
