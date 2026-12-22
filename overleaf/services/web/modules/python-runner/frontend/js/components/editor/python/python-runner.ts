import type { TFunction } from 'i18next'
import { FetchError, getJSON } from '@/infrastructure/fetch-json'
import type {
  BatchUploadItem,
  UploadResult,
} from '@/infrastructure/batch-file-uploader'
import { debugConsole } from '@/utils/debugging'
import { PyodideWorkerClient, PythonCrashError } from './pyodide-worker-client'
import type {
  OutputLine,
  ProjectFile,
  RunCodeResult,
} from './pyodide-worker-messages'
import { BYTES_PER_MB, OUTPUT_LIMITS } from './pyodide-worker-output-limits'
import { showPythonFilesSavedToast } from './python-output-toasts'

const MAX_OUTPUT_LINES = 100
// Uploaded files that a script can read, in total
export const MAX_INPUT_BYTES = 50 * BYTES_PER_MB

export type PythonRunnerState = {
  // 'waiting' is for another script to finish, 'loading' for Python and packages
  status: 'idle' | 'waiting' | 'loading' | 'running'
  output: OutputLine[]
  accessDenied: boolean
}

export type ExecutionContext = {
  script: string
  files: ProjectFile[]
  // Files that are too large for the script to read
  skipped: string[]
  getExpectedHash: (path: string) => string
}

type Options = {
  client: PyodideWorkerClient
  // Calls `run` when the runs before it have ended
  enqueue: (run: () => Promise<void>) => Promise<void>
  getExecutionContext: (signal: AbortSignal) => Promise<ExecutionContext>
  uploadFiles: (
    items: BatchUploadItem[],
    signal: AbortSignal,
    onUploaded: (item: BatchUploadItem) => void
  ) => Promise<UploadResult[]>
  canSave: () => boolean
  t: TFunction
}

async function hasAccess(signal: AbortSignal) {
  const { allowed } = await getJSON<{ allowed: boolean }>(
    '/python-runner/access',
    // Without this, an aborted request never settles and blocks the next run
    { signal, swallowAbortError: false }
  )
  return allowed
}

function flushLimitMessage(error: unknown, t: TFunction) {
  if (
    !(error instanceof FetchError) ||
    error.response?.status !== 429 ||
    !/^\/project\/[^/]+\/flush$/.test(error.url)
  ) {
    return
  }

  // Retry-After can be a delay in seconds or an HTTP date. Upstream's
  // plain-text 429 normally includes neither.
  const retry = error.response.headers.get('Retry-After')
  const delay =
    retry && !/^\d+$/.test(retry)
      ? (Date.parse(retry) - Date.now()) / 1000
      : Number(retry ?? error.data?.retryAfterSeconds)
  const seconds = Math.ceil(delay)
  return Number.isSafeInteger(seconds) && seconds > 0
    ? t('python_project_refresh_limit_retry', { seconds })
    : t('python_project_refresh_limit')
}

/** Runs one .py file, for use with useSyncExternalStore */
export class PythonRunner {
  private options: Options
  private controller: AbortController | null = null
  private listeners = new Set<() => void>()
  private pending: OutputLine[] = []
  private confirmedUploads: string[] = []
  private flushTimer: number | null = null
  private state: PythonRunnerState = {
    status: 'idle',
    output: [],
    accessDenied: false,
  }

  constructor(options: Options) {
    this.options = options
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  getState = () => this.state

  reportOpenError(error: unknown) {
    if (this.state.status !== 'idle') return
    const message = flushLimitMessage(error, this.options.t)
    if (message) {
      this.print('stderr', message)
      this.flush()
    }
  }

  async run() {
    if (this.state.status !== 'idle') return
    const controller = new AbortController()
    const { signal } = controller
    this.controller = controller
    this.update({ status: 'waiting', output: [], accessDenied: false })
    try {
      // A shared snapshot refresh cannot be cancelled. Release the run queue
      // on Stop even if it or an upload takes longer to settle.
      const stopped = new Promise<void>(resolve => {
        signal.addEventListener('abort', () => resolve(), { once: true })
      })
      await this.options.enqueue(() =>
        Promise.race([this.execute(signal), stopped])
      )
    } catch (error) {
      if (signal.aborted) return
      debugConsole.error(error)
      this.print(
        'stderr',
        flushLimitMessage(error, this.options.t) ??
          this.options.t(
            error instanceof PythonCrashError
              ? 'python_crashed'
              : 'generic_something_went_wrong'
          )
      )
    }
    if (!signal.aborted) this.finish()
  }

  /** Stops the run, or its wait. Uploads that began are not undone. */
  interrupt() {
    if (!this.controller) return
    this.controller.abort()
    this.print('info', this.options.t('python_run_interrupted'))
    for (const fileName of this.confirmedUploads) {
      this.print(
        'info',
        this.options.t('x_saved_to_your_project', { fileName })
      )
    }
    this.finish()
  }

  destroy() {
    this.controller?.abort()
    if (this.flushTimer !== null) window.clearTimeout(this.flushTimer)
  }

  private async execute(signal: AbortSignal) {
    const { client, getExecutionContext, t } = this.options
    signal.throwIfAborted()
    this.update({ status: 'loading' })
    const allowed = await hasAccess(signal)
    signal.throwIfAborted()
    if (!allowed) {
      this.update({ accessDenied: true })
      return
    }
    const { script, files, skipped, getExpectedHash } =
      await getExecutionContext(signal)
    signal.throwIfAborted()
    if (skipped.length > 0) {
      this.print(
        'info',
        t('python_files_not_loaded', {
          files: skipped.join(', '),
          maxSize: MAX_INPUT_BYTES / BYTES_PER_MB,
        })
      )
    }
    const result = await client.runCode({
      script,
      files,
      signal,
      onStarted: () => this.update({ status: 'running' }),
      onOutput: lines => this.queue(lines),
    })
    signal.throwIfAborted()
    await this.handleResult(result, signal, getExpectedHash)
  }

  private async handleResult(
    { outputFiles, errorType }: RunCodeResult,
    signal: AbortSignal,
    getExpectedHash: ExecutionContext['getExpectedHash']
  ) {
    const { canSave, t } = this.options
    const { maxFiles, maxFileBytes, maxTotalBytes } = OUTPUT_LIMITS
    if (
      errorType === 'OutputLimitExceeded' ||
      outputFiles.length > maxFiles ||
      outputFiles.some(
        ({ data }) =>
          !(data instanceof Uint8Array) || data.byteLength > maxFileBytes
      ) ||
      outputFiles.reduce((bytes, { data }) => bytes + data.byteLength, 0) >
        maxTotalBytes
    ) {
      this.print(
        'stderr',
        t('python_output_over_limit', {
          maxFiles,
          maxFileSize: maxFileBytes / BYTES_PER_MB,
          maxTotalSize: maxTotalBytes / BYTES_PER_MB,
        })
      )
      return
    }
    if (errorType === 'ModuleNotFoundError') {
      this.print('info', t('python_packages_help'))
    }
    if (errorType || outputFiles.length === 0) return
    if (canSave()) {
      await this.save(outputFiles, signal, getExpectedHash)
    } else {
      this.print('info', t('python_files_not_saved'))
    }
  }

  private async save(
    files: ProjectFile[],
    signal: AbortSignal,
    getExpectedHash: ExecutionContext['getExpectedHash']
  ) {
    const { t, uploadFiles } = this.options
    const results = await uploadFiles(
      files.map(({ path, data }) => ({
        file: new Blob([data]),
        name: path.slice(path.lastIndexOf('/') + 1),
        relativePath: path,
        expectedHash: getExpectedHash(path),
      })),
      signal,
      item => {
        if (!signal.aborted)
          this.confirmedUploads.push(item.relativePath ?? item.name)
      }
    )
    signal.throwIfAborted()
    const saved: string[] = []
    for (const result of results) {
      const path = result.relativePath!
      if (result.status === 'success') {
        saved.push(path)
      } else if (result.error === 'upload_conflict') {
        this.print('stderr', `${path}: ${t('python_save_conflict')}`)
      } else {
        this.print('stderr', `${t('upload_failed')}: ${path} (${result.error})`)
      }
    }
    if (saved.length > 0) showPythonFilesSavedToast(saved)
  }

  private finish() {
    this.confirmedUploads = []
    this.controller = null
    this.flush()
    this.update({ status: 'idle' })
  }

  private update(changes: Partial<PythonRunnerState>) {
    this.state = { ...this.state, ...changes }
    this.listeners.forEach(listener => listener())
  }

  private print(stream: OutputLine['stream'], text: string) {
    this.queue([{ stream, text }])
  }

  // One render for many lines, so that Stop stays usable while a script prints
  private queue(lines: OutputLine[]) {
    this.pending.push(...lines.slice(-MAX_OUTPUT_LINES))
    if (this.pending.length > MAX_OUTPUT_LINES) {
      this.pending = this.pending.slice(-MAX_OUTPUT_LINES)
    }
    this.flushTimer ??= window.setTimeout(this.flush, 50)
  }

  private flush = () => {
    if (this.flushTimer !== null) window.clearTimeout(this.flushTimer)
    this.flushTimer = null
    if (this.pending.length === 0) return
    const output = [...this.state.output, ...this.pending]
    this.pending = []
    this.update({ output: output.slice(-MAX_OUTPUT_LINES) })
  }
}
