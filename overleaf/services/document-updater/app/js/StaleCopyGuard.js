const { createHash } = require('node:crypto')
const logger = require('@overleaf/logger')
const Errors = require('./Errors')
const HistoryConversions = require('./HistoryConversions')
const Metrics = require('./Metrics')
const PersistenceManager = require('./PersistenceManager')
const RedisManager = require('./RedisManager')

// Redis can be put back from an old backup, or fail over to a replica that lags
// behind. A doc in it is then older than the one in mongo. Saves are refused
// while its version is lower, but each edit raises the version, and the first
// save that is no longer refused replaces the newer text.
//
// So the version of a doc that is already in redis is compared with the stored
// one, once per connection to redis: its data cannot go back while it is up.

// Storage that does not answer must not hold up each step of an update, which
// has a lock that expires
const RETRY_DELAY_MS = 5000

/** @type {Map<string, {version: number, isChecked: boolean, retryAt: number, saves?: Set<string>}>} */
let docs = new Map()
RedisManager.rclient.on('ready', () => {
  docs = new Map()
})

const saveKey = (version, lines) =>
  createHash('sha1')
    .update(JSON.stringify([version, lines]))
    .digest('hex')

/** Whether the stored doc is a save of the one in redis whose reply was lost. */
function isOwnSave(doc, { version, lines }) {
  if (!doc.saves?.size) return false
  const text = Array.isArray(lines)
    ? lines
    : HistoryConversions.fromHistoryOT(lines).lines
  return doc.saves.has(saveKey(version, text))
}

/**
 * Whether the doc in redis is older than the stored one. `version` is its
 * version in redis. The first one seen counts, as edits have raised it since.
 *
 * When storage does not answer, the doc is used as it is and checked later.
 */
async function isStale(projectId, docId, version) {
  const known = docs
  let doc = known.get(docId)
  if (!doc) {
    doc = { version, isChecked: false, retryAt: 0, saves: new Set() }
    known.set(docId, doc)
  }
  if (doc.isChecked || Date.now() < doc.retryAt) return false

  let stored
  try {
    stored = await PersistenceManager.promises.getDoc(projectId, docId, {
      peek: true,
    })
  } catch (err) {
    if (err instanceof Errors.NotFoundError) {
      // There is no stored text to lose
      doc.isChecked = true
    } else {
      logger.warn({ err, projectId, docId }, 'could not check the stored doc')
      doc.retryAt = Date.now() + RETRY_DELAY_MS
    }
    return false
  }
  if (stored.version > doc.version && !isOwnSave(doc, stored)) {
    Metrics.inc('stale-doc-in-redis')
    logger.error(
      { projectId, docId, version, storedVersion: stored.version },
      'doc in redis is older than the stored doc'
    )
    return true
  }
  doc.isChecked = true
  return false
}

/** Notes a save that is about to be sent, as its reply can get lost. */
function noteSave(docId, version, lines) {
  docs.get(docId)?.saves?.add(saveKey(version, lines))
}

/** Notes that the doc in redis is the stored one, after a load or a save. */
function markChecked(docId) {
  docs.set(docId, { version: 0, isChecked: true, retryAt: 0 })
}

/** Forgets a doc that is no longer in redis. */
function forget(docId) {
  docs.delete(docId)
}

module.exports = { isStale, noteSave, markChecked, forget }
