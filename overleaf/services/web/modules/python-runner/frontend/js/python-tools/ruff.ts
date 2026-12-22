import { EditorView } from '@codemirror/view'
import { Text } from '@codemirror/state'
import { Diagnostic, linter } from '@codemirror/lint'
import type { Diagnostic as RuffDiagnostic } from '@astral-sh/ruff-wasm-web'
import { lintSourceConfig } from '@/features/source-editor/extensions/annotations'
import { debugConsole } from '@/utils/debugging'
import { toDiagnostics } from './ruff-results'
import type { lineChanges } from './line-changes'
import { WorkerClient } from './worker-client'

type RuffAnswers = {
  check: RuffDiagnostic[]
  format: ReturnType<typeof lineChanges>
}

let client: WorkerClient<RuffAnswers> | null = null

const ruff = () =>
  (client ??= new WorkerClient<RuffAnswers>(
    () =>
      new Worker(
        /* webpackChunkName: "ruff-worker" */
        new URL('./ruff.worker.ts', import.meta.url),
        { type: 'module' }
      )
  ))

export function ruffLinter() {
  // The shared lint settings also lint when the cursor moves
  let last: { doc: Text; diagnostics: Diagnostic[] } | null = null
  return linter(async view => {
    const { doc } = view.state
    if (last?.doc === doc) return last.diagnostics
    try {
      const found = await ruff().ask('check', { code: doc.toString() })
      // Newer code is being checked: CodeMirror drops this outdated result
      if (!found) return []
      last = { doc, diagnostics: toDiagnostics(doc, found) }
      return last.diagnostics
    } catch (error) {
      debugConsole.error(error)
      return []
    }
  }, lintSourceConfig)
}

/** Rejects when Ruff can't read the code. */
export async function formatDocument(view: EditorView) {
  const { doc } = view.state
  const code = doc.toString()
  const changes = await ruff().ask('format', { code })
  if (changes === null || view.state.readOnly || view.state.doc !== doc) {
    return
  }
  view.dispatch({
    changes,
    userEvent: 'format',
  })
}
