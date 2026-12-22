/**
 * Shares one running call between everyone who asks for the same thing. It is
 * only cancelled when all of them have left.
 */
export class InFlight {
  constructor() {
    this.calls = new Map()
  }

  /**
   * @template T
   * @param {string} key
   * @param {AbortSignal | undefined} signal - of this caller
   * @param {(signal: AbortSignal) => Promise<T>} start
   * @returns {Promise<T>}
   */
  run(key, signal, start) {
    let call = this.calls.get(key)
    if (!call) {
      const controller = new AbortController()
      call = { controller, callers: 0, result: start(controller.signal) }
      this.calls.set(key, call)
      const done = () => this.#forget(key, call)
      call.result.then(done, done)
    }
    call.callers++
    return new Promise((resolve, reject) => {
      const leave = () => {
        if (--call.callers === 0) {
          this.#forget(key, call)
          call.controller.abort()
        }
        reject(signal.reason)
      }
      if (signal?.aborted) return leave()
      signal?.addEventListener('abort', leave, { once: true })
      call.result
        .finally(() => signal?.removeEventListener('abort', leave))
        .then(resolve, reject)
    })
  }

  #forget(key, call) {
    if (this.calls.get(key) === call) this.calls.delete(key)
  }
}
