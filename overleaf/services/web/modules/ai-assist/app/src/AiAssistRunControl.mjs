import RedisWrapper from '../../../../app/src/infrastructure/RedisWrapper.mjs'

const CHANNEL = 'ai-assist:run:control'
const CLOSED_KEY = 'ai-assist:requests:closed'

export class AiAssistRunControl {
  constructor({ clientFactory = () => RedisWrapper.client('ai-assist') } = {}) {
    this.clientFactory = clientFactory
    this._sub = null
    this._pub = null
    this._requests = new AbortController()
  }

  get client() {
    return (this._pub ??= this.clientFactory())
  }

  async requestsClosed() {
    return (await this.client.get(CLOSED_KEY)) === '1'
  }

  async setRequestsClosed(closed) {
    if (!closed) return this.client.del(CLOSED_KEY)
    // Keep a concurrent reopen from landing between the gate and the broadcast.
    await this.client
      .multi()
      .set(CLOSED_KEY, '1')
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
    await this._sub.subscribe(CHANNEL)
    return () => {
      try {
        this._sub.unsubscribe(CHANNEL)
        this._sub.removeListener('message', handler)
      } catch {}
    }
  }
}

export default new AiAssistRunControl()
