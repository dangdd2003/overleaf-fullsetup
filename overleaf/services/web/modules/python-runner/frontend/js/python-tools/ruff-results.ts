import { Text } from '@codemirror/state'
import { Diagnostic } from '@codemirror/lint'
import type { Diagnostic as RuffDiagnostic } from '@astral-sh/ruff-wasm-web'
import { renderMessage } from '@/features/source-editor/extensions/annotations'
import { findValidPosition } from '@/features/source-editor/utils/position'

// Syntax errors and undefined names stop a script, other rules are advice
const isError = (code: string | null) =>
  code === null || /^(invalid-syntax|F82|E9)/.test(code)

export function toDiagnostics(doc: Text, found: RuffDiagnostic[]) {
  return found.map((item): Diagnostic => {
    const { start_location: start, end_location: end, code } = item
    const from = findValidPosition(doc, start.row, start.column - 1)
    const to = findValidPosition(doc, end.row, end.column - 1)
    const severity = isError(code) ? 'error' : 'warning'
    const message =
      code && code !== 'invalid-syntax'
        ? `${item.message} (${code})`
        : item.message
    return {
      from,
      to: Math.max(from, to),
      severity,
      message,
      renderMessage: () => renderMessage({ message, severity }),
    }
  })
}
