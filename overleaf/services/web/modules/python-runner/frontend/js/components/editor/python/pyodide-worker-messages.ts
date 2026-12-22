// The messages between pyodide-worker-client.ts and app/worker/python-worker.js
import type { OUTPUT_LIMITS } from './pyodide-worker-output-limits'

export type OutputLine = {
  stream: 'stdout' | 'stderr' | 'info'
  text: string
}

export type ProjectFile = { path: string; data: Uint8Array<ArrayBuffer> }

// Main thread -> Worker messages. The worker handles them one after the other.

export type PreloadRequest = {
  type: 'preload'
  script: string
  files: ProjectFile[]
}

export type RunCodeRequest = {
  type: 'run-code'
  script: string
  files: ProjectFile[]
  limits: typeof OUTPUT_LIMITS
}

export type PyodideWorkerRequest = PreloadRequest | RunCodeRequest

// Worker -> Main thread messages

export type RunCodeResult = {
  type: 'run-code-result'
  outputFiles: ProjectFile[]
  errorType?: 'ModuleNotFoundError' | 'OutputLimitExceeded' | 'generic'
}

export type PyodideWorkerResponse =
  | { type: 'loading-failed'; error: string }
  | { type: 'started' }
  | { type: 'output-lines'; lines: OutputLine[] }
  | { type: 'crashed' }
  | RunCodeResult
