import logger from '@overleaf/logger'
import RedisWrapper from '../../../../app/src/infrastructure/RedisWrapper.mjs'

const CHANNEL = 'ai-assist:run:control'
const CLOSED_KEY = 'ai-assist:requests:closed'
// The copy expires, so that one from an old Redis backup never overrules Mongo
const CLOSED_COPY_TTL_SECONDS = 60
const SUBSCRIBE_RETRY_MS = 5000

// Whether an admin closed AI requests is kept in Mongo. Redis has a copy, as
// every request asks for it. Imported on first use, as the import connects.
async function gateCollection() {
  const { getCollectionInternal } = await import(
    '../../../../app/src/infrastructure/mongodb.mjs'
  )
  return await getCollectionInternal('aiAssistRequestGate')
}
const mongoGate = {
  async isClosed() {
    const gate = await (await gateCollection()).findOne({ _id: 'requests' })
    return gate?.closed === true
  },
  async setClosed(closed) {
    await (
      await gateCollection()
    ).updateOne({ _id: 'requests' }, { $set: { closed } }, { upsert: true })
  },
}

export class AiAssistRunControl {
  constructor({
    clientFactory = () => RedisWrapper.client('ai-assist'),
    gate = mongoGate,
  } = {}) {
    this.clientFactory = clientFactory
    this.gate = gate
    this._sub = null
    this._pub = null
    this._requests = new AbortController()
  }

  get client() {
    return (this._pub ??= this.clientFactory())
  }

  async requestsClosed() {
    const copy = await this.client.get(CLOSED_KEY)
    if (copy != null) return copy === '1'
    const closed = await this.gate.isClosed()
    // NX: an admin may have changed it since the read
    await this.client.set(CLOSED_KEY, closed ? '1' : '0', 'EX', CLOSED_COPY_TTL_SECONDS, 'NX')
    return closed
  }

  async setRequestsClosed(closed) {
    await this.gate.setClosed(closed)
    if (!closed) return this.client.set(CLOSED_KEY, '0', 'EX', CLOSED_COPY_TTL_SECONDS)
    // Keep a concurrent reopen from landing between the gate and the broadcast.
    await this.client
      .multi()
      .set(CLOSED_KEY, '1', 'EX', CLOSED_COPY_TTL_SECONDS)
      .publish(CHANNEL, JSON.stringify({ action: 'closeRequests' }))
      .exec()
  }

  async requestSignal() {
    // Capture before the read: a concurrent close must cancel this request too.
    const { signal } = this._requests
    return (await this.requestsClosed()) || signal.aborted ? null : signal
  }

  abortRequests() {
    this._requests.abort()
    this._requests = new AbortController()
  }

  async publish(runId, command) {
    // Commands use opaque IDs, never provider credentials or configuration.
    await this.client.publish(CHANNEL, JSON.stringify({ runId, ...command }))
  }

  async start({ onCommand, onStopRequests }) {
    this._sub = this.clientFactory()
    const handler = (_channel, message) => {
      let parsed
      try {
        parsed = JSON.parse(message)
      } catch {
        return
      }
      if (parsed?.action === 'stopRequests') {
        return onStopRequests?.(parsed.requestId)
      }
      if (parsed?.action === 'closeRequests') this.abortRequests()
      else if (!parsed?.runId) return
      onCommand(parsed)
    }
    this._sub.on('message', handler)
    // With Redis down at boot this must not fail: the module would then start
    // neither its reaper nor its shutdown handlers until the next restart
    let retry = null
    let stopped = false
    const subscribe = async () => {
      try {
        await this._sub.subscribe(CHANNEL)
      } catch (err) {
        logger.warn({ err }, '[AiAssist] run control not subscribed, retrying')
        if (stopped) return
        retry = setTimeout(subscribe, SUBSCRIBE_RETRY_MS)
        retry.unref?.()
      }
    }
    await subscribe()
    return () => {
      stopped = true
      clearTimeout(retry)
      try {
        this._sub.unsubscribe(CHANNEL)
        this._sub.removeListener('message', handler)
      } catch {}
    }
  }
}

export default new AiAssistRunControl()
