import { createHash } from 'node:crypto'
import { toUserIdString } from '../AiAssistCreditCycle.mjs'
import { getCollectionInternal } from '../../../../../app/src/infrastructure/mongodb.mjs'

const DAY = 24 * 60 * 60 * 1000
const majority = { writeConcern: { w: 'majority' } }
export class SearchReceiptError extends Error {
  constructor(status, message) { super(message); this.status = status }
}

// A timestamped key cannot become billable again after Mongo's TTL cleanup.
// Never take over a pending claim: a crashed worker may already have charged.
export function createSearchReplay(collection = () => getCollectionInternal('aiAssistSearchReceipts'), now = Date.now) {
  return async ({ userId: account, projectId, requestId, query, source }, search) => {
    const userId = toUserIdString(account)
    const match = typeof requestId === 'string' && /^(\d{13}):[0-9a-f-]{36}$/.exec(requestId)
    if (!match) throw new SearchReceiptError(400, 'A valid search request ID is required.')
    const started = Number(match[1]), time = now()
    if (started + DAY <= time || started > time + 300_000) throw new SearchReceiptError(409, 'Search request ID has expired or is not yet valid.')
    const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
    const _id = hash([userId, projectId, requestId])
    const fingerprint = hash([query, source ?? null])
    const db = await collection()
    try {
      await db.insertOne({ _id, userId, projectId, fingerprint, expiresAt: new Date(started + DAY) }, majority)
    } catch (err) {
      if (err.code !== 11000) throw err
      const old = await db.findOne({ _id }, { readPreference: 'primary', readConcern: { level: 'majority' } })
      if (!old || old.fingerprint !== fingerprint) throw new SearchReceiptError(409, 'Search request ID does not match this request.')
      if (!old.result) throw new SearchReceiptError(409, 'Search already started. Retry with the same request ID.')
      return old.result
    }
    let result
    try { result = await search() } catch (err) { result = { error: err.message || 'Search failed.' } }
    // Do not risk exceeding the Mongo document limit after a paid large result.
    const replay = Buffer.byteLength(JSON.stringify(result)) < 8 * 1024 * 1024
      ? result : { error: 'Search completed; result too large to replay.' }
    await db.updateOne({ _id, fingerprint }, { $set: { result: replay } }, majority)
    return result
  }
}
export const replaySearch = createSearchReplay()
