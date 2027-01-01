import fs from 'node:fs/promises'
import Path from 'node:path'
import crypto from 'node:crypto'
import Settings from '@overleaf/settings'
import './ModuleSettings.mjs'
import { normalizeMode } from './AiAssistModePolicy.mjs'
import {
  OBJECT_ID,
  deleteChatCheckpoints,
  isValidChatId,
  mapWithLimit,
} from './AiAssistCheckpointStore.mjs'
import { withAiAssistFileLock } from './AiAssistFileLock.mjs'
import logger from '@overleaf/logger'

// One JSON file per conversation, grouped like clsi's compiles/output dirs:
//   <chatHistoryDir>/<projectId>-<userId>/<chatId>.json
// The default dir lives under /var/lib/overleaf/data so a backup of the
// data volume carries the chat history with it. With Settings.aiConversationFiles the
// chats are in S3 and MongoDB instead (AiAssistCloudChats.mjs); `storage` below
// is the only part that differs.

export { isValidChatId }

export function baseDir() {
  return Settings.aiAssist?.chatHistoryDir || '/var/lib/overleaf/data/ai-assist'
}

function checkIds(projectId, userId, chatId) {
  if (!isValidChatId(chatId)) throw new Error('invalid chat id')
  checkOwner(projectId, userId)
}

function checkOwner(projectId, userId) {
  if (!OBJECT_ID.test(String(projectId)) || !OBJECT_ID.test(String(userId))) {
    throw new Error('invalid project or user id')
  }
}

function dirFor(projectId, userId) {
  checkOwner(projectId, userId)
  return Path.join(baseDir(), `${projectId}-${userId}`)
}

function fileFor(projectId, userId, chatId) {
  checkIds(projectId, userId, chatId)
  return Path.join(dirFor(projectId, userId), `${chatId}.json`)
}

// The part of a text that a title is made from. The patterns below take time
// that grows with the square of the length.
const MAX_TITLE_SOURCE_CHARS = 1000

export function sanitizeChatTitle(raw) {
  if (typeof raw !== 'string') return ''
  // 1. Take first non-empty line
  const lines = raw
    .trim()
    .slice(0, MAX_TITLE_SOURCE_CHARS)
    .split(/\r?\n/)
    .map(l => l.trim())
    .filter(Boolean)
  if (lines.length === 0) return ''
  let title = lines[0]

  // 2. Strip surrounding quotation marks, backticks, and markdown markers first
  title = title.replace(/^["'`“”‘’*#_`]+|["'`“”‘’*#_`]+$/g, '').trim()

  // 3. Strip common AI prefix labels like "Title:", "Chat title:", "Topic:", "Name:"
  title = title
    .replace(/^(?:chat\s+)?(?:title|topic|summary|name)\s*:\s*/i, '')
    .trim()

  // 4. Strip surrounding quotes or markdown again if they were inside the label
  title = title.replace(/^["'`“”‘’*#_`]+|["'`“”‘’*#_`]+$/g, '').trim()

  // 5. Strip trailing punctuation
  title = title.replace(/[.,:;!?]+$/, '').trim()

  // 6. Replace multiple whitespace with a single space
  title = title.replace(/\s+/g, ' ')

  // 7. Max length clamp (60 chars)
  if (title.length > 60) {
    const trimmed = title.slice(0, 60).trim()
    const lastSpace = trimmed.lastIndexOf(' ')
    title = lastSpace > 20 ? trimmed.slice(0, lastSpace) : trimmed
  }

  return title
}

function toTitleCase(str) {
  return str.replace(
    /[\p{L}\p{N}_]\S*/gu,
    // A file name stays as it is
    txt =>
      /[\p{L}\p{N}]\.[\p{L}\p{N}]/u.test(txt)
        ? txt
        : txt.charAt(0).toUpperCase() + txt.slice(1).toLowerCase()
  )
}

// Words that a shortened title must not end on
const DANGLING_WORDS =
  /(?:\s+(?:an?|the|its?|this|that|these|those|my|your|our|their|and|or|but|of|in|on|at|to|for|from|with|without|by|as|into|is|are))+$/i

export function reorganizePromptToTitle(rawText) {
  if (typeof rawText !== 'string' || !rawText.trim()) return 'New chat'
  const text = rawText
    .trim()
    .slice(0, MAX_TITLE_SOURCE_CHARS)
    .split(/\r?\n/)[0]
    .replace(/\s+/g, ' ')
    .trim()

  // 1. "Edit <file> to <action>..." -> "<Action> in <file>"
  const editMatch = text.match(/^Edit\s+([^\s,]+)\s+to\s+([^,.;]+)/i)
  if (editMatch) {
    const file = editMatch[1]
    const action = editMatch[2]
      .replace(/\b(and fix grammar|with minimal.*)\b/gi, '')
      .trim()
    return sanitizeChatTitle(`${toTitleCase(action)} in ${file}`)
  }

  // 2. "Scan (this project|...) for <target>..." -> "Scan for <Target>"
  const scanMatch = text.match(/^Scan(?:\s+this\s+project)?\s+for\s+([^,.;]+)/i)
  if (scanMatch) {
    const target = scanMatch[1]
      .replace(
        /\b(that lack.*|statements, claims, or assertions)\b/gi,
        'Unsupported Statements'
      )
      .trim()
    return sanitizeChatTitle(`Scan for ${toTitleCase(target)}`)
  }

  // 3. "Inspect (the )?compile log and (resolve|fix) (the )?(.*)" -> "Resolve Compile Errors"
  const inspectCompileMatch = text.match(
    /^Inspect\s+(?:the\s+)?compile\s+log\s+and\s+(?:resolve|fix)/i
  )
  if (inspectCompileMatch) {
    return 'Resolve Compile Errors'
  }

  // 4. "Inspect (the )?build warnings and (resolve|fix) (.*)" -> "Resolve Build Warnings"
  const inspectWarnMatch = text.match(/^Inspect\s+(?:the\s+)?build\s+warnings/i)
  if (inspectWarnMatch) {
    return 'Resolve Build Warnings'
  }

  // 5. "Draft (and append )?(a )?(concise )?(\d+-word )?([^\s,]+)(?:.*?)of\s+([^\s,]+)" -> "Draft <Section> in <File>"
  const draftMatch = text.match(
    /^Draft(?:\s+and\s+append)?(?:\s+a)?(?:\s+concise)?(?:\s+\d+-word)?\s+([^\s,]+)(?:.*?)(?:in\s+the\s+[^\s,]+\s+environment\s+of|of|in|to)\s+([^\s,]+)/i
  )
  if (draftMatch) {
    const section = draftMatch[1]
    const file = draftMatch[2]
    return sanitizeChatTitle(`Draft ${toTitleCase(section)} in ${file}`)
  }

  // 6. "Read <file> and draw (.*) as a TikZ figure..." -> "Draw TikZ Figure for <file>"
  const tikzMatch = text.match(/^Read\s+([^\s,]+)\s+and\s+draw/i)
  if (tikzMatch) {
    return sanitizeChatTitle(`Draw TikZ Figure for ${tikzMatch[1]}`)
  }

  // 7. General prompt: strip filler words, drop mid-phrase punctuation so a
  // shortened title never ends on a dangling comma, then take a clean title.
  const cleaned = text
    .replace(/^(?:please\s+)?(?:can\s+you\s+)?(?:help\s+me\s+)?(?:to\s+)?/i, '')
    .replace(
      /^(?:could\s+you\s+)?(?:i\s+want\s+to\s+)?(?:i\s+need\s+to\s+)?/i,
      ''
    )
    .replace(
      /\b(highlighting how you can help.*|with minimal.*|preserving all.*)\b/gi,
      ''
    )
    .replace(/[,:;]/g, '')
    .trim()

  const whole = toTitleCase(cleaned)
  const title = sanitizeChatTitle(whole)
  return title.length < whole.length ? title.replace(DANGLING_WORDS, '') : title
}

export function fallbackTitleFor(transcript) {
  const firstUser = Array.isArray(transcript)
    ? transcript.find(
        entry =>
          entry?.role === 'user' &&
          typeof entry?.text === 'string' &&
          entry.text.trim()
      )
    : null
  if (!firstUser) return 'New chat'
  return reorganizePromptToTitle(firstUser.text)
}

/** A tool result the panel cut down to keep its local copy small. */
function isShrunkResult(result) {
  return Boolean(result && typeof result === 'object' && result._shrunk)
}

// Bounds on a stored compact entry (see AiAssistCompaction.mjs): the summary
// and the ledger as JSON. An entry past them is refused, never cut.
const COMPACT_SUMMARY_MAX_CHARS = 60_000
const COMPACT_LEDGER_MAX_CHARS = 200_000
export const COMPACT_INSTRUCTIONS_MAX_CHARS = 2000
// The edited-region excerpts the engine budgets by window (<=6% of it)
const COMPACT_EXCERPTS_MAX_CHARS = 250_000

/**
 * The reason a compact entry cannot be stored, or null when it can. Only the
 * fields the rebuilt conversation reads are checked; the rest is kept as sent.
 */
export function compactEntryProblem(entry) {
  if (typeof entry?.id !== 'string' || !entry.id) {
    return 'A compacted conversation needs an id.'
  }
  if (entry.trigger !== 'manual' && entry.trigger !== 'auto') {
    return 'A compacted conversation has an unknown trigger.'
  }
  if (typeof entry.summary !== 'string') {
    return 'A compacted conversation needs a summary.'
  }
  if (entry.summary.length > COMPACT_SUMMARY_MAX_CHARS) {
    return 'The compacted summary is too long.'
  }
  if (
    !entry.ledger ||
    typeof entry.ledger !== 'object' ||
    Array.isArray(entry.ledger)
  ) {
    return 'A compacted conversation needs a ledger.'
  }
  if (JSON.stringify(entry.ledger).length > COMPACT_LEDGER_MAX_CHARS) {
    return 'The compacted ledger is too long.'
  }
  if (
    entry.excerpts !== undefined &&
    (typeof entry.excerpts !== 'string' ||
      entry.excerpts.length > COMPACT_EXCERPTS_MAX_CHARS)
  ) {
    return 'The compacted excerpts are too long.'
  }
  if (entry.tailFromId !== undefined && typeof entry.tailFromId !== 'string') {
    return 'The kept tail of a compacted conversation is not an entry id.'
  }
  if (
    entry.instructions !== undefined &&
    (typeof entry.instructions !== 'string' ||
      entry.instructions.length > COMPACT_INSTRUCTIONS_MAX_CHARS)
  ) {
    return 'The compact instructions are too long.'
  }
  return null
}

/** The first problem with the compact entries of a transcript, or null. */
export function compactEntriesProblem(transcript) {
  if (!Array.isArray(transcript)) return null
  for (const entry of transcript) {
    if (entry?.role !== 'compact') continue
    const problem = compactEntryProblem(entry)
    if (problem) return problem
  }
  return null
}

// Not a failed reply: a compaction with nothing to do, a Stop that did not land
const UNSTORED_FAILURES = new Set(['compactNothing', 'stopFailed'])

/**
 * Why a run failed, as kept on a chat's last turn: codes and numbers only,
 * never the provider's words. Null when there is nothing well-formed to keep.
 */
export function safeFailure(raw) {
  if (!raw || typeof raw !== 'object') return null
  const {
    code,
    status,
    modelRole,
    fallbackFrom,
    fastSupportsRequest,
    limit,
  } = raw
  if (typeof code !== 'string' || !/^[A-Za-z][A-Za-z0-9_]{0,40}$/.test(code)) {
    return null
  }
  if (UNSTORED_FAILURES.has(code)) return null
  return {
    code,
    ...(Number.isInteger(status) && status >= 100 && status <= 599
      ? { status }
      : {}),
    ...(modelRole === 'fast' || modelRole === 'advanced' ? { modelRole } : {}),
    ...(fallbackFrom === 'advanced' ? { fallbackFrom } : {}),
    ...(typeof fastSupportsRequest === 'boolean'
      ? { fastSupportsRequest }
      : {}),
    ...(Number.isFinite(limit) ? { limit } : {}),
  }
}

function withSafeFailures(transcript) {
  return transcript.map(entry => {
    if (!entry || typeof entry !== 'object' || !('failure' in entry)) {
      return entry
    }
    const { failure: raw, ...rest } = entry
    const failure = safeFailure(raw)
    return failure ? { ...rest, failure } : rest
  })
}

export function countSteps(transcript) {
  if (!Array.isArray(transcript)) return 0
  let steps = 0
  for (const entry of transcript) {
    if (!entry) continue
    if (entry.role === 'user') {
      steps++
    } else if (entry.role === 'assistant') {
      const calls = Array.isArray(entry.toolCalls) ? entry.toolCalls.length : 0
      steps += Math.max(1, calls)
    }
  }
  return steps
}

export function totalDuration(transcript) {
  if (!Array.isArray(transcript)) return 0
  let total = 0
  for (const entry of transcript) {
    if (entry?.role === 'assistant' && typeof entry.durationMs === 'number') {
      total += entry.durationMs
    }
  }
  return total
}

function entriesMatch(a, b) {
  if (!a || !b) return false
  if (a.id && b.id && a.id === b.id) return true
  if (a.role !== b.role) return false
  if (a.role === 'compact') {
    // A compacted span is one unit: the same summary and time, or not the same
    return a.summary === b.summary && a.createdAt === b.createdAt
  }
  if (a.role === 'user') {
    return a.text === b.text
  }
  if (a.role === 'assistant') {
    if (
      Array.isArray(a.toolCalls) &&
      Array.isArray(b.toolCalls) &&
      a.toolCalls.length > 0 &&
      b.toolCalls.length > 0
    ) {
      if (a.toolCalls[0]?.id && b.toolCalls[0]?.id) {
        return a.toolCalls[0].id === b.toolCalls[0].id
      }
    }
    return Boolean(a.text && b.text && a.text === b.text)
  }
  return false
}

/**
 * Fills in what the panel's copy of a chat has lost from the chat's history
 * on disk, which keeps it whole, as Claude Code's session log does.
 *
 * Ensures:
 * 1. Shrunk tool call results are restored to full results by call ID.
 * 2. Dropped turns from the top of the transcript are restored and prepended.
 * 3. Never truncates or loses existing turns.
 */
export function hydrateTranscript(transcript, stored) {
  if (!Array.isArray(transcript) || transcript.length === 0) {
    return Array.isArray(stored) ? stored : []
  }
  if (!Array.isArray(stored) || stored.length === 0) {
    return transcript
  }

  // 1. Collect all whole tool call results from stored transcript
  const whole = new Map()
  for (const entry of stored) {
    if (entry?.role !== 'assistant') continue
    if (Array.isArray(entry.toolCalls)) {
      for (const call of entry.toolCalls) {
        if (call?.id && 'result' in call && !isShrunkResult(call.result)) {
          whole.set(call.id, call)
        }
      }
    }
    if (Array.isArray(entry.blocks)) {
      for (const block of entry.blocks) {
        if (
          block?.type === 'tool_call' &&
          block.call?.id &&
          'result' in block.call &&
          !isShrunkResult(block.call.result)
        ) {
          whole.set(block.call.id, block.call)
        }
      }
    }
  }

  const restore = call => {
    if (!call || !isShrunkResult(call.result) || !whole.has(call.id)) {
      return call
    }
    const { result, isError } = whole.get(call.id)
    return { ...call, result, isError, _shrunk: undefined }
  }

  let hydrated = transcript.map(entry => {
    if (entry?.role !== 'assistant') return entry
    return {
      ...entry,
      ...(Array.isArray(entry.toolCalls)
        ? { toolCalls: entry.toolCalls.map(restore) }
        : {}),
      ...(Array.isArray(entry.blocks)
        ? {
            blocks: entry.blocks.map(block =>
              block?.type === 'tool_call' && block.call
                ? { ...block, call: restore(block.call) }
                : block
            ),
          }
        : {}),
    }
  })

  // 2. Detect missing prefix from stored history
  const linesUpAt = at => {
    const overlap = Math.min(stored.length - at, hydrated.length)
    if (overlap <= 0) return false
    for (let i = 0; i < overlap; i++) {
      if (!entriesMatch(hydrated[i], stored[at + i])) {
        return false
      }
    }
    return true
  }

  // Check if hydrated starts at an offset within stored
  let matchedAt = -1
  // Bound work against pathological inputs: if the product of lengths is large,
  // skip prefix search and rely only on tail-suffix check
  if (stored.length * hydrated.length <= 2e7) {
    for (let at = 1; at < stored.length; at++) {
      if (entriesMatch(hydrated[0], stored[at]) && linesUpAt(at)) {
        matchedAt = at
        break
      }
    }
  }

  if (matchedAt > 0) {
    hydrated = [...stored.slice(0, matchedAt), ...hydrated]
  } else if (stored.length > hydrated.length) {
    // Check if hydrated is a strict tail suffix of stored
    const tailOffset = stored.length - hydrated.length
    if (linesUpAt(tailOffset)) {
      hydrated = [...stored.slice(0, tailOffset), ...hydrated]
    }
  }

  return hydrated
}

/**
 * The transcript without an entry repeated right after itself: the same id,
 * role and text. A chat reopened while its run was going could store its
 * question twice, and every later run would send it twice.
 */
export function dropRepeatedEntries(transcript) {
  if (!Array.isArray(transcript)) return []
  return transcript.filter((entry, index) => {
    const previous = transcript[index - 1]
    return !(
      previous &&
      entry?.id &&
      entry.id === previous.id &&
      entry.role === previous.role &&
      entry.text === previous.text
    )
  })
}

// Every write to a chat's file reads it, merges and renames over it. Two of
// them interleaving (the panel's save, the run's own save, a generated title)
// Mutations of a project's chats (and its index file) queue per directory, here
// and across web processes, so the index never misses an update.
function withDirLock(dir, task) {
  return withAiAssistFileLock(dir, task)
}

const INDEX_FILE = '_index.json'

/**
 * The most chats a user keeps across all their projects. Past it, the least
 * recently updated are removed when a new chat is saved.
 */
export const MAX_CHATS_PER_USER = 200

/** The lightweight entry a chat keeps in its project's index, and listChats returns. */
function summaryOf(chat) {
  const transcript = Array.isArray(chat.transcript) ? chat.transcript : []
  return {
    id: chat.id,
    title: chat.title,
    titleGenerated: Boolean(chat.titleGenerated),
    mode: normalizeMode(chat.mode),
    createdAt: chat.createdAt,
    updatedAt: chat.updatedAt,
    messageCount: transcript.length,
    totalSteps: chat.stats?.totalSteps ?? countSteps(transcript),
    durationMs: chat.stats?.durationMs ?? totalDuration(transcript),
  }
}

/** Write-then-rename so a crash or a concurrent reader never sees a truncated file. */
async function writeFileAtomic(file, content) {
  const dir = Path.dirname(file)
  await fs.mkdir(dir, { recursive: true })
  invalidateDirIndex(baseDir())
  const tmp = `${file}.${crypto.randomBytes(6).toString('hex')}.tmp`
  try {
    await fs.writeFile(tmp, content)
    await fs.rename(tmp, file)
  } catch (err) {
    await fs.rm(tmp, { force: true }).catch(() => {})
    throw err
  }
}

async function writeJsonAtomic(file, data) {
  await writeFileAtomic(file, JSON.stringify(data, null, 2))
}

/** Writes a chat file (its serialized content) and keeps the user's stored-bytes count in step. */
async function writeChat(file, content, userId, projectId, chatId) {
  await writeFileAtomic(file, content)
  recordChatBytes(userId, projectId, chatId, Buffer.byteLength(content))
}

/**
 * Bytes of chat files a user keeps across all their projects. A save that
 * would take the user past it is refused, so one user cannot fill the disk.
 */
export const MAX_CHAT_BYTES_PER_USER = 512 * 1024 * 1024
/**
 * How long a user's byte count is trusted before the files are counted again.
 * Other web processes write the same files, so their saves reach this count
 * only through a rescan.
 */
const USAGE_TTL_MS = 5 * 60 * 1000

export class ChatQuotaError extends Error {
  constructor() {
    super('chat history quota exceeded')
    this.code = 'QUOTA_EXCEEDED'
  }
}

/** baseDir + userId → { bytes, sizes: Map<'projectId/chatId', bytes>, scannedAt } */
const MAX_USAGE_USERS = 1000
const usageByUser = new Map()
/** Scans in progress, so concurrent saves share one count to reserve from. */
const usageScans = new Map()
/** In-flight write reservations so a TTL rescan cannot zero out concurrent writes. */
const inFlightSizesByUser = new Map()

function rememberUsage(cacheKey, usage) {
  if (usageByUser.has(cacheKey)) usageByUser.delete(cacheKey)
  while (usageByUser.size >= MAX_USAGE_USERS) {
    usageByUser.delete(usageByUser.keys().next().value)
  }
  usageByUser.set(cacheKey, usage)
}

function usageKey(projectId, chatId) {
  return `${projectId}/${chatId}`
}

/** The count belongs to one data directory: a changed setting never reads another's. */
function userUsageKey(userId) {
  return `${baseDir()}|${String(userId)}`
}

function setInFlightBytes(userId, projectId, chatId, size) {
  const cacheKey = userUsageKey(userId)
  const key = usageKey(projectId, chatId)
  if (size === null) {
    const map = inFlightSizesByUser.get(cacheKey)
    if (map) {
      map.delete(key)
      if (map.size === 0) inFlightSizesByUser.delete(cacheKey)
    }
    return
  }
  let map = inFlightSizesByUser.get(cacheKey)
  if (!map) {
    map = new Map()
    inFlightSizesByUser.set(cacheKey, map)
  }
  map.set(key, size)
}

function recordChatBytes(userId, projectId, chatId, size) {
  const cacheKey = userUsageKey(userId)
  const usage = usageByUser.get(cacheKey)
  if (!usage) return
  const key = usageKey(projectId, chatId)
  usage.bytes += size - (usage.sizes.get(key) ?? 0)
  usage.sizes.set(key, size)
}

/** The user's stored bytes: counted from the files once, then kept up to date by the writes. */
async function usageOf(userId) {
  const cacheKey = userUsageKey(userId)
  const cached = usageByUser.get(cacheKey)
  if (cached && Date.now() - cached.scannedAt < USAGE_TTL_MS) {
    rememberUsage(cacheKey, cached)
    return cached
  }
  let scan = usageScans.get(cacheKey)
  if (!scan) {
    scan = scanUsage(userId, cacheKey).finally(() => usageScans.delete(cacheKey))
    usageScans.set(cacheKey, scan)
  }
  return await scan
}

async function scanUsage(userId, cacheKey) {
  const sizes = new Map()
  let bytes = 0
  for (const { dir, projectId } of await userChatDirs(userId)) {
    for (const name of await chatFileNames(dir)) {
      const stat = await fs.lstat(Path.join(dir, name)).catch(() => null)
      if (!stat?.isFile()) continue
      sizes.set(usageKey(projectId, name.slice(0, -'.json'.length)), stat.size)
      bytes += stat.size
    }
  }
  const inFlight = inFlightSizesByUser.get(cacheKey)
  if (inFlight) {
    for (const [k, pendingSize] of inFlight) {
      const prev = sizes.get(k) ?? 0
      if (pendingSize > prev) {
        bytes += pendingSize - prev
        sizes.set(k, pendingSize)
      }
    }
  }
  const usage = { bytes, sizes, scannedAt: Date.now() }
  rememberUsage(cacheKey, usage)
  return usage
}

/** Drops the counted bytes of a user's chats (all of them, or one project's). */
function forgetUsage(userId, projectId = null) {
  const cacheKey = userUsageKey(userId)
  const usage = usageByUser.get(cacheKey)
  if (!usage) return
  if (!projectId) {
    usageByUser.delete(cacheKey)
    return
  }
  for (const [key, size] of usage.sizes) {
    if (key.startsWith(`${projectId}/`)) {
      usage.bytes -= size
      usage.sizes.delete(key)
    }
  }
}

async function readChat(file) {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'))
  } catch (err) {
    if (err.code === 'ENOENT') return null
    throw err
  }
}

/** The chat files of a directory (not its index), by name. */
async function chatFileNames(dir) {
  try {
    const names = await fs.readdir(dir)
    return names.filter(name => name.endsWith('.json') && name !== INDEX_FILE)
  } catch (err) {
    if (err.code === 'ENOENT') return []
    throw err
  }
}

/** The index as stored, or null when it is missing or unreadable. */
async function readIndexFile(dir) {
  try {
    const index = JSON.parse(
      await fs.readFile(Path.join(dir, INDEX_FILE), 'utf8')
    )
    return index && typeof index.chats === 'object' && index.chats ? index : null
  } catch {
    return null
  }
}

// Chat files read at once when the index is rebuilt
const INDEX_READ_CONCURRENCY = 8

/** Builds the index from the chat files: the only time a transcript is read. */
async function rebuildIndex(dir) {
  // A few at a time: a project with many chats must not open them all at once
  const names = await chatFileNames(dir)
  const chats = Object.create(null)
  const loaded = await mapWithLimit(names, INDEX_READ_CONCURRENCY, name =>
    readChat(Path.join(dir, name)).catch(() => null)
  )
  for (const chat of loaded) {
    if (chat?.id && isValidChatId(chat.id)) chats[chat.id] = summaryOf(chat)
  }
  return { version: 1, chats }
}

/**
 * The index of a project directory. Read without a lock when it exists; when
 * it is missing it is rebuilt under the directory's lock and kept.
 */
async function indexFor(dir) {
  const existing = await readIndexFile(dir)
  if (existing) return existing
  return withDirLock(dir, async () => {
    const again = await readIndexFile(dir)
    if (again) return again
    const rebuilt = await rebuildIndex(dir)
    if (Object.keys(rebuilt.chats).length > 0) {
      await writeJsonAtomic(Path.join(dir, INDEX_FILE), rebuilt)
    }
    return rebuilt
  })
}

/** Sets (or, with a null summary, removes) one chat's entry. Call under the directory's lock. */
async function setIndexEntry(dir, id, summary) {
  const existing = await readIndexFile(dir)
  if (!summary && !existing) {
    const names = await chatFileNames(dir)
    if (names.length === 0) return
  }
  const index = existing ?? (await rebuildIndex(dir))
  const chats = Object.assign(Object.create(null), index.chats || {})
  if (summary) chats[id] = summary
  else delete chats[id]
  if (!summary && Object.keys(chats).length === 0) {
    await fs.rm(Path.join(dir, INDEX_FILE), { force: true }).catch(() => {})
    return
  }
  await writeJsonAtomic(Path.join(dir, INDEX_FILE), { ...index, chats })
}

function newestFirst(a, b) {
  const byTime = (b.updatedAt || 0) - (a.updatedAt || 0)
  if (byTime !== 0) return byTime
  return a.id < b.id ? 1 : a.id > b.id ? -1 : 0
}

/** A page cursor names the last chat returned: `updatedAt|id`. */
const CURSOR = /^(\d{1,16})\|([A-Za-z0-9_-]{1,64})$/

export function isValidChatCursor(cursor) {
  return typeof cursor === 'string' && CURSOR.test(cursor)
}

/**
 * One page of a project's chats, newest first, from the index: no transcript
 * is read. `nextCursor` is null when this page is the last.
 */
async function listChatPage(
  projectId,
  userId,
  { cursor = null, limit = MAX_CHATS_PER_USER } = {}
) {
  checkOwner(projectId, userId)
  const match = cursor ? CURSOR.exec(cursor) : null
  const after = match && { updatedAt: Number(match[1]), id: match[2] }
  const size = Math.max(1, Math.min(Number(limit) || MAX_CHATS_PER_USER, MAX_CHATS_PER_USER))
  const { chats, more } = await storage.page(projectId, userId, after, size)
  const last = chats[chats.length - 1]
  return {
    chats,
    nextCursor:
      more && last ? `${last.updatedAt || 0}|${last.id}` : null,
  }
}

const MAX_DIR_INDEX_ROOTS = 8
const dirIndexCache = new Map()
const CHAT_DIR_PATTERN = /^([0-9a-f]{24})-([0-9a-f]{24})$/i

function invalidateDirIndex(root) {
  dirIndexCache.delete(root)
}

/**
 * In-memory index of `<projectId>-<userId>` subdirectories under `root`, keyed
 * by `(mtimeNs, ctimeNs)`. Avoids O(U × P) `readdir` scans on every chat save
 * and quota check while keeping the flat on-disk layout intact.
 * Symlinks are skipped, never followed out of the data dir.
 */
async function getDirIndex(root) {
  let stat
  try {
    stat = await fs.stat(root, { bigint: true })
  } catch (err) {
    if (err.code === 'ENOENT') {
      dirIndexCache.delete(root)
      return { byUser: new Map(), byProject: new Map() }
    }
    throw err
  }
  const cached = dirIndexCache.get(root)
  if (
    cached &&
    cached.mtimeNs === stat.mtimeNs &&
    cached.ctimeNs === stat.ctimeNs
  ) {
    return cached
  }
  let entries
  try {
    entries = await fs.readdir(root, { withFileTypes: true })
  } catch (err) {
    if (err.code === 'ENOENT') return { byUser: new Map(), byProject: new Map() }
    throw err
  }
  const byUser = new Map()
  const byProject = new Map()
  for (const entry of entries) {
    const match = CHAT_DIR_PATTERN.exec(entry.name)
    if (!match || !entry.isDirectory()) continue
    const record = {
      dir: Path.join(root, entry.name),
      projectId: match[1],
      userId: match[2],
    }
    const uKey = match[2].toLowerCase()
    const pKey = match[1].toLowerCase()
    let uList = byUser.get(uKey)
    if (!uList) byUser.set(uKey, (uList = []))
    uList.push(record)
    let pList = byProject.get(pKey)
    if (!pList) byProject.set(pKey, (pList = []))
    pList.push(record)
  }
  while (dirIndexCache.size >= MAX_DIR_INDEX_ROOTS) {
    dirIndexCache.delete(dirIndexCache.keys().next().value)
  }
  const built = { mtimeNs: stat.mtimeNs, ctimeNs: stat.ctimeNs, byUser, byProject }
  dirIndexCache.set(root, built)
  return built
}

/** Every chat of the user, not only the one project's: for the per-user cap. */
async function userChatDirs(userId) {
  if (!OBJECT_ID.test(String(userId))) return []
  const index = await getDirIndex(baseDir())
  return index.byUser.get(String(userId).toLowerCase()) || []
}

/**
 * Removes whole chat directories, each under its lock so a save landing on it
 * finishes first. Removing an absent directory is not an error.
 */
async function removeChatDirs(dirs) {
  for (const { dir } of dirs) {
    await withDirLock(dir, () => fs.rm(dir, { recursive: true, force: true }))
  }
  if (dirs.length > 0) invalidateDirIndex(baseDir())
}

/** Deletes every chat a user has, in all their projects. Safe to repeat. */
export async function deleteUserChats(userId) {
  if (!OBJECT_ID.test(String(userId))) throw new Error('invalid user id')
  await storage.removeUser(userId)
}

/** Deletes every chat of a project, of every user. Safe to repeat. */
export async function deleteProjectChats(projectId) {
  if (!OBJECT_ID.test(String(projectId))) throw new Error('invalid project id')
  await storage.removeProject(projectId)
}

/** One chat file, read and then written while its directory's lock is held. */
class StoredChatFile {
  constructor(projectId, userId, chatId) {
    this.projectId = projectId
    this.userId = userId
    this.chatId = chatId
    this.dir = dirFor(projectId, userId)
    this.file = fileFor(projectId, userId, chatId)
  }

  read() {
    return readChat(this.file)
  }

  /** An unreadable file counts as none, so the save replaces it. */
  readForSave() {
    return readChat(this.file).catch(() => null)
  }

  readHead() {
    return this.readForSave()
  }

  async write(chat, checkQuota = null) {
    const { userId, chatId } = this
    const projectId = String(this.projectId)
    const content = JSON.stringify(chat, null, 2)
    if (checkQuota) {
      const usage = await usageOf(userId)
      const before = usage.sizes.get(usageKey(projectId, chatId)) ?? 0
      const after = Buffer.byteLength(content)
      checkQuota(before, after, usage.bytes - before)
      // Reserved before the write, with no await since the check, so a
      // concurrent save of another chat by this user counts these bytes
      setInFlightBytes(userId, projectId, chatId, after)
      recordChatBytes(userId, projectId, chatId, after)
      try {
        await writeChat(this.file, content, userId, projectId, chatId)
      } catch (err) {
        recordChatBytes(userId, projectId, chatId, before)
        throw err
      } finally {
        setInFlightBytes(userId, projectId, chatId, null)
      }
    } else {
      await writeChat(this.file, content, userId, projectId, chatId)
    }
    const summary = summaryOf(chat)
    await setIndexEntry(this.dir, chatId, summary)
    return summary
  }
}

/** The chats as files of this module's directory. */
const localFiles = {
  /**
   * Runs `task` with the stored chat, whose lock is held. It may run again when
   * the chat changed in between. The stored chat has:
   * - `read()`, `readForSave()`: the chat, null when there is none
   * - `readHead()`: the same, but it may come without its transcript
   * - `write(chat, checkQuota)`: saves it and gives its summary. `checkQuota`
   *   throws; it gets the chat's bytes before and after, and the user's others.
   */
  update(projectId, userId, chatId, task) {
    return withDirLock(dirFor(projectId, userId), () =>
      task(new StoredChatFile(projectId, userId, chatId))
    )
  },

  read(projectId, userId, chatId) {
    return readChat(fileFor(projectId, userId, chatId))
  },

  async has(projectId, userId, chatId) {
    const file = fileFor(projectId, userId, chatId)
    return Boolean(await readChat(file).catch(() => null))
  },

  /** `size` chats, newest first, from the one after `after`, `{ updatedAt, id }`. */
  async page(projectId, userId, after, size) {
    const index = await indexFor(dirFor(projectId, userId))
    const sorted = Object.values(index.chats).sort(newestFirst)
    let start = 0
    if (after) {
      // Everything sorting after the cursor's chat
      start = sorted.findIndex(
        chat =>
          (chat.updatedAt || 0) < after.updatedAt ||
          ((chat.updatedAt || 0) === after.updatedAt && chat.id < after.id)
      )
      if (start === -1) start = sorted.length
    }
    return {
      chats: sorted.slice(start, start + size),
      more: start + size < sorted.length,
    }
  },

  async remove(projectId, userId, chatId) {
    const file = fileFor(projectId, userId, chatId)
    const dir = dirFor(projectId, userId)
    await withDirLock(dir, async () => {
      await fs.rm(file, { force: true })
      await setIndexEntry(dir, chatId, null)
      const usage = usageByUser.get(userUsageKey(userId))
      const key = usageKey(String(projectId), chatId)
      if (usage) {
        usage.bytes -= usage.sizes.get(key) ?? 0
        usage.sizes.delete(key)
      }
    })
  },

  async removeUser(userId) {
    await removeChatDirs([...(await userChatDirs(userId))])
    forgetUsage(userId)
  },

  async removeProject(projectId) {
    const index = await getDirIndex(baseDir())
    const dirs = [...(index.byProject.get(String(projectId).toLowerCase()) || [])]
    await removeChatDirs(dirs)
    for (const { userId } of dirs) forgetUsage(userId, projectId)
  },

  /** The user's least recently updated chats past `max`, never `keep`. */
  async excess(userId, keep, max) {
    const entries = []
    for (const { dir, projectId } of await userChatDirs(userId)) {
      const index = await indexFor(dir)
      for (const chat of Object.values(index.chats)) {
        entries.push({ projectId, chatId: chat.id, updatedAt: chat.updatedAt || 0 })
      }
    }
    const excess = entries.length - max
    if (excess <= 0) return []
    return entries
      .filter(
        entry =>
          !(entry.projectId === keep.projectId && entry.chatId === keep.chatId)
      )
      .sort((a, b) => a.updatedAt - b.updatedAt)
      .slice(0, excess)
  },
}

/** Where the chats are kept. Both have the interface that localFiles describes. */
const storage = Settings.aiConversationFiles
  ? (await import('./AiAssistCloudChats.mjs')).default
  : localFiles

/**
 * Keeps the user to MAX_CHATS_PER_USER chats: the least recently updated are
 * removed (with their checkpoints). Runs after the save that made the excess,
 * outside its lock, since it touches other projects' directories too.
 */
async function enforceChatCap(userId, keep) {
  for (const victim of await storage.excess(userId, keep, MAX_CHATS_PER_USER)) {
    await deleteChat(victim.projectId, userId, victim.chatId).catch(err =>
      logger.warn({ err }, '[AiAssist] could not evict an old chat')
    )
  }
}

async function getChat(projectId, userId, chatId) {
  checkIds(projectId, userId, chatId)
  const chat = await storage.read(projectId, userId, chatId)
  if (!chat) return null
  const transcript = withSafeFailures(dropRepeatedEntries(chat.transcript))
  return {
    version: chat.version || 2,
    ...chat,
    titleGenerated: Boolean(chat.titleGenerated),
    mode: normalizeMode(chat.mode),
    stats: chat.stats || {
      totalSteps: countSteps(transcript),
      durationMs: totalDuration(transcript),
    },
    transcript,
  }
}

async function saveChat(
  projectId,
  userId,
  chatId,
  newTranscript,
  mode = 'manual',
  title = null,
  titleGenerated = undefined,
  stats = null
) {
  checkIds(projectId, userId, chatId)
  const { output, created } = await storage.update(projectId, userId, chatId, async stored => {
    const existing = await stored.readForSave()
    const now = Date.now()

    const incoming =
      typeof newTranscript === 'function'
        ? newTranscript(existing?.transcript ?? [])
        : newTranscript

    let finalTitle
    let isGenerated = Boolean(existing?.titleGenerated)
    if (typeof titleGenerated === 'boolean') {
      isGenerated = titleGenerated
    }

    if (typeof title === 'string' && title.trim()) {
      finalTitle = sanitizeChatTitle(title)
    } else if (
      existing?.title &&
      existing.title !== 'New chat' &&
      existing.title !== 'Untitled chat'
    ) {
      finalTitle = existing.title
    } else {
      finalTitle = fallbackTitleFor(incoming)
    }

    const transcript = withSafeFailures(
      dropRepeatedEntries(
        hydrateTranscript(incoming, dropRepeatedEntries(existing?.transcript))
      )
    )

    // The counts come from the transcript being written, last, so the
    // client's stats cannot override them
    const finalStats = {
      ...(existing?.stats || {}),
      ...(stats || {}),
      totalSteps: countSteps(transcript),
      durationMs: totalDuration(transcript),
    }

    const chat = {
      version: 2,
      id: chatId,
      projectId: String(projectId),
      userId: String(userId),
      title: finalTitle,
      titleGenerated: isGenerated,
      mode: normalizeMode(mode || existing?.mode),
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      stats: finalStats,
      transcript,
    }
    // Refused only when the save grows the user's storage past the quota;
    // a save that shrinks a chat is always let through
    const quota = Settings.aiAssist?.maxChatBytesPerUser ?? MAX_CHAT_BYTES_PER_USER
    await stored.write(chat, (before, after, others) => {
      if (after > before && others + after > quota) throw new ChatQuotaError()
    })
    const { transcript: _omit, ...rest } = chat
    return {
      output: {
        ...rest,
        messageCount: transcript.length,
        totalSteps: finalStats.totalSteps,
        durationMs: finalStats.durationMs,
      },
      created: !existing,
    }
  })
  if (created) {
    await enforceChatCap(userId, { projectId: String(projectId), chatId }).catch(
      err => logger.warn({ err }, '[AiAssist] chat cap not enforced')
    )
  }
  return output
}

/**
 * Records on a saved chat that its run failed, so a chat no page was following
 * says so when opened. Kept on the last turn; a chat never saved is left alone.
 */
async function markChatFailed(projectId, userId, chatId, error) {
  const failure = safeFailure(error)
  if (!failure) return
  checkIds(projectId, userId, chatId)
  if (!(await storage.has(projectId, userId, chatId))) return
  await saveChat(
    projectId,
    userId,
    chatId,
    stored =>
      stored.map((entry, index) =>
        index === stored.length - 1 ? { ...entry, failure } : entry
      ),
    null
  )
}

/**
 * Sets the title of a chat that exists. Resolves null for one that does not:
 * a title arriving for a chat never saved, or deleted meanwhile, must not
 * leave an empty chat behind in the history.
 */
async function saveChatTitle(
  projectId,
  userId,
  chatId,
  title,
  isGenerated = true
) {
  const cleanTitle = sanitizeChatTitle(title) || 'New chat'
  checkIds(projectId, userId, chatId)
  return storage.update(projectId, userId, chatId, async stored => {
    const existing = await stored.readHead()
    if (!existing) return null
    existing.title = cleanTitle
    existing.titleGenerated =
      Boolean(isGenerated) || Boolean(existing.titleGenerated)
    existing.updatedAt = Date.now()
    const { messageCount, totalSteps, durationMs } = await stored.write(existing)
    const { transcript: _omit, ...summary } = existing
    return { ...summary, messageCount, totalSteps, durationMs }
  })
}

export async function truncateChat(
  projectId,
  userId,
  chatId,
  userMessageId,
  { inclusive = true } = {}
) {
  checkIds(projectId, userId, chatId)
  return storage.update(projectId, userId, chatId, async stored => {
    const chat = await stored.read()
    if (!chat || !Array.isArray(chat.transcript)) return null

    const index = chat.transcript.findIndex(entry => entry?.id === userMessageId)
    if (index === -1) {
      return null
    }

    const endIndex = inclusive ? index + 1 : index
    chat.transcript = chat.transcript.slice(0, endIndex)
    const now = Date.now()
    chat.updatedAt = now
    chat.stats = {
      ...(chat.stats || {}),
      totalSteps: countSteps(chat.transcript),
      durationMs: totalDuration(chat.transcript),
    }

    await stored.write(chat)
    return {
      version: chat.version || 2,
      ...chat,
      titleGenerated: Boolean(chat.titleGenerated),
      mode: normalizeMode(chat.mode),
    }
  })
}

async function deleteChat(projectId, userId, chatId) {
  checkIds(projectId, userId, chatId)
  await storage.remove(projectId, userId, chatId)
  try {
    await deleteChatCheckpoints(projectId, userId, chatId)
  } catch {
    // cleanup shouldn't fail chat deletion
  }
}

async function listChats(projectId, userId) {
  return (await listChatPage(projectId, userId)).chats
}

export default {
  listChats,
  deleteUserChats,
  deleteProjectChats,
  listChatPage,
  getChat,
  saveChat,
  markChatFailed,
  saveChatTitle,
  truncateChat,
  deleteChat,
  sanitizeChatTitle,
  reorganizePromptToTitle,
  fallbackTitleFor,
  hydrateTranscript,
  dropRepeatedEntries,
}
