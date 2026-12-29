import { CompletionContext, startCompletion } from '@codemirror/autocomplete'
import { Transaction } from '@codemirror/state'
import { EditorView, ViewUpdate } from '@codemirror/view'
import { openContextMenuAnnotation } from '../../../extensions/context-menu'
import { codeCompletions, pathCompletions } from '../complete'

const isIgnored = ({ transactions }: ViewUpdate) =>
  transactions.some(
    transaction =>
      transaction.annotation(Transaction.remote) ||
      transaction.annotation(openContextMenuAnnotation)
  )

/**
 * Opens the completion where the cursor gets into an empty string, as LaTeX
 * files do in empty braces, and where an accepted option leaves something to
 * fill in: `page(|)`, `paper: |`, `cite(<|>)`.
 */
export const openCompletion = () =>
  EditorView.updateListener.of(update => {
    if ((!update.selectionSet && !update.docChanged) || isIgnored(update)) {
      return
    }
    const { state } = update
    const { empty, head } = state.selection.main
    const isAccepted = update.transactions.some(transaction =>
      transaction.isUserEvent('input.complete')
    )
    if (
      !empty ||
      (!isAccepted && state.sliceDoc(head - 1, head + 1) !== '""')
    ) {
      return
    }
    const context = new CompletionContext(state, head, false)
    for (const source of [pathCompletions, codeCompletions]) {
      const result = source(context)
      if (result && 'from' in result && result.from === head) {
        startCompletion(update.view)
        return
      }
    }
  })
