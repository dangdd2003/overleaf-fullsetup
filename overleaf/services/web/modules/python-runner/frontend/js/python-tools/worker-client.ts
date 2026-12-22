type Request = {
  message: object
  resolve: (answer: any) => void
  reject: (error: Error) => void
}

const LOAD_TIMEOUT = 30_000

/**
 * Asks a worker one question at a time. While it is busy, only the newest
 * question of each kind waits: older ones are about code that has changed
 * since, and resolve to null.
 */
export class WorkerClient<Answers extends Record<string, unknown>> {
  private worker: Worker | null = null
  private setup: object | null = null
  private lastId = 0
  private current: Request | null = null
  private waiting = new Map<keyof Answers, Request>()

  constructor(private createWorker: () => Worker) {}

  private start() {
    const worker = this.createWorker()
    this.worker = worker
    const timeout = window.setTimeout(
      () => fail('worker load timeout'),
      LOAD_TIMEOUT
    )
    const fail = (message: string) => {
      if (this.worker !== worker) return
      window.clearTimeout(timeout)
      worker.terminate()
      this.worker = null
      const error = new Error(message)
      this.current?.reject(error)
      this.current = null
      this.waiting.forEach(({ reject }) => reject(error))
      this.waiting.clear()
    }
    worker.addEventListener('error', event =>
      fail(event.message || 'worker error')
    )
    worker.addEventListener('message', ({ data }) => {
      if (this.worker !== worker) return
      if (data.failed) return fail(data.failed)
      window.clearTimeout(timeout)
      if (!this.current || data.id !== this.lastId) return
      const { resolve, reject } = this.current
      if (data.error === undefined) resolve(data.answer)
      else reject(new Error(data.error))
      this.next()
    })
    // A replacement Jedi worker needs the last project snapshot too.
    if (this.setup) worker.postMessage(this.setup)
    return worker
  }

  send(message: object) {
    this.setup = message
    if (this.worker) this.worker.postMessage(message)
    else this.start()
  }

  ask<Kind extends keyof Answers>(kind: Kind, params: object) {
    return new Promise<Answers[Kind] | null>((resolve, reject) => {
      if (!this.worker) this.start()
      this.waiting.get(kind)?.resolve(null)
      this.waiting.set(kind, {
        message: { ...params, kind },
        resolve,
        reject,
      })
      if (!this.current) this.next()
    })
  }

  private next() {
    const [entry] = this.waiting
    this.current = entry?.[1] ?? null
    if (entry) {
      this.waiting.delete(entry[0])
      this.worker!.postMessage({ ...entry[1].message, id: ++this.lastId })
    }
  }
}
