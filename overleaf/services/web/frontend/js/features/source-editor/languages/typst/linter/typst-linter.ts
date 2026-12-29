import { Diagnostic } from '@codemirror/lint'
import { Text } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { errorsToDiagnostics } from '../../latex/linter/errors-to-diagnostics'
import type { TypstSyntaxError } from './parser'

/**
 * Shows the syntax errors of Typst. Unlike the LaTeX linter, it does not send
 * `editor:lint`: these errors never hold back the automatic compile.
 */
export const createTypstLinter = (loadWorker: () => Promise<Worker>) => {
  // The last text that was checked: moving the cursor asks for it again
  let checked: { doc: Text; errors: Promise<TypstSyntaxError[]> } | undefined
  // Kept until it fails: one that did not load answers nothing
  let worker: Worker | undefined

  const findErrors = async (
    view: EditorView,
    doc: Text,
    previous?: Promise<unknown>
  ) => {
    // One text at a time, without those that changed while they were waiting
    await previous?.catch(() => undefined)
    if (view.state.doc !== doc) return []
    let current: Worker
    try {
      current = worker ??= await loadWorker()
    } catch {
      return []
    }
    return new Promise<TypstSyntaxError[]>(resolve => {
      const done = (errors: TypstSyntaxError[]) => {
        current.removeEventListener('message', onMessage)
        current.removeEventListener('error', onError)
        current.removeEventListener('messageerror', onError)
        resolve(errors)
      }
      const onMessage = (event: MessageEvent) => done(event.data?.errors ?? [])
      const onError = () => {
        current.terminate()
        worker = undefined
        done([])
      }
      current.addEventListener('message', onMessage)
      current.addEventListener('error', onError)
      current.addEventListener('messageerror', onError)
      current.postMessage({ text: doc.toString() })
    })
  }

  return async (view: EditorView): Promise<Diagnostic[]> => {
    const { doc } = view.state
    if (checked?.doc !== doc) {
      checked = { doc, errors: findErrors(view, doc, checked?.errors) }
    }
    const errors = await checked.errors
    if (view.state.doc !== doc) return []

    return errorsToDiagnostics(
      errors.map(({ from, to, message, hints }) => ({
        startPos: from,
        // A text or string that is not closed goes on to the end
        endPos: Math.min(to, doc.lineAt(from).to),
        pos: from,
        suppressIfEditing: true,
        type: 'error',
        text: [message, ...hints.map(hint => `hint: ${hint}`)].join('\n'),
      })),
      view.state.selection.main.head,
      doc.length
    )
  }
}
