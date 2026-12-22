import type {
  OutputLine,
  PreloadRequest,
  ProjectFile,
  PyodideWorkerRequest,
  PyodideWorkerResponse,
  RunCodeResult,
} from './pyodide-worker-messages'
import { OUTPUT_LIMITS } from './pyodide-worker-output-limits'

type RunOptions = {
  script: string
  files: ProjectFile[]
  signal: AbortSignal
  onStarted: () => void
  onOutput: (lines: OutputLine[]) => void
}

type ActiveRun = RunOptions & {
  resolve: (result: RunCodeResult) => void
  reject: (error: unknown) => void
}

export class PythonCrashError extends Error {}

/**
 * Owns the Pyodide worker that all .py files share. It is replaced only when a
 * run is stopped or Python crashes. Runs one script at a time.
 */
export class PyodideWorkerClient {
  private createWorker: () => Worker
  private worker: Worker | null = null
  private activeRun: ActiveRun | null = null
  private lastPreload: PreloadRequest | null = null
  private destroyed = false

  constructor(createWorker: () => Worker) {
    this.createWorker = createWorker
  }

  /** Loads Python and the packages that `script` imports */
  preload(script: string, files: ProjectFile[]) {
    this.lastPreload = { type: 'preload', script, files }
    this.send(this.lastPreload)
  }

  /** Rejects when `signal` aborts, which ends the script at once */
  runCode(options: RunOptions) {
    const { script, files, signal } = options
    return new Promise<RunCodeResult>((resolve, reject) => {
      signal.throwIfAborted()
      const run = { ...options, resolve, reject }
      this.activeRun = run
      signal.addEventListener('abort', () => {
        if (this.activeRun !== run) return
        this.endRun()
        this.restart()
        reject(signal.reason)
      })
      this.send(
        { type: 'run-code', script, files, limits: OUTPUT_LIMITS },
        files.map(file => file.data.buffer)
      )
    })
  }

  destroy() {
    this.destroyed = true
    this.closeWorker()
  }

  private send(message: PyodideWorkerRequest, transfer: Transferable[] = []) {
    if (this.destroyed) return
    this.worker ??= this.startWorker()
    this.worker.postMessage(message, transfer)
  }

  private startWorker() {
    const worker = this.createWorker()
    worker.addEventListener('message', this.receive)
    worker.addEventListener('error', this.receiveError)
    return worker
  }

  private closeWorker() {
    this.worker?.terminate()
    this.worker = null
  }

  private restart() {
    this.closeWorker()
    if (this.lastPreload) this.send(this.lastPreload)
  }

  private endRun() {
    const run = this.activeRun
    this.activeRun = null
    return run
  }

  // The next run or preload tries again with a new worker
  private fail(message: string) {
    this.closeWorker()
    this.endRun()?.reject(new Error(message))
  }

  private receiveError = (event: ErrorEvent) => {
    if (event.target === this.worker) this.fail(event.message || 'worker error')
  }

  private receive = (event: MessageEvent<PyodideWorkerResponse>) => {
    // A terminated worker's last messages can still arrive
    if (event.target !== this.worker) return
    const response = event.data
    switch (response.type) {
      case 'loading-failed':
        return this.fail(response.error)
      case 'started':
        return this.activeRun?.onStarted()
      case 'output-lines':
        return this.activeRun?.onOutput(response.lines)
      case 'run-code-result':
        return this.endRun()?.resolve(response)
      case 'crashed': {
        const run = this.endRun()
        // Don't repeat a preload that may have caused the crash
        if (!run) this.lastPreload = null
        this.restart()
        run?.reject(new PythonCrashError())
      }
    }
  }
}
