import type { Completion } from '@codemirror/autocomplete'
import { pickedCompletion } from '@codemirror/autocomplete'
import { EditorView } from '@codemirror/view'
import { extendRequiredParameter } from '@/features/source-editor/languages/latex/completions/apply'
import { addReferenceToProject, showAddedToast } from './add-reference'
import type { CitationHit } from './types'

// Where the keys are whose entries are still being copied
const pending = new Set<{ view: EditorView; from: number }>()

/** Follows those keys while the document is edited. */
export const pendingCitations = () =>
  EditorView.updateListener.of(({ view, changes }) => {
    for (const citation of pending) {
      if (citation.view === view) {
        citation.from = changes.mapPos(citation.from, 1)
      }
    }
  })

/**
 * Inserts the key at once and copies the entry into the project. The key is
 * replaced if the entry got another one, as the project had it already.
 */
export function citeFromOutside(hit: CitationHit) {
  return async (
    view: EditorView,
    completion: Completion,
    from: number,
    to: number
  ) => {
    const change = extendRequiredParameter(view.state, {
      from,
      to,
      insert: hit.key,
    })
    view.dispatch({
      changes: change,
      selection: { anchor: from + change.insert.length },
      annotations: pickedCompletion.of(completion),
    })
    const citation = { view, from }
    pending.add(citation)
    const result = await addReferenceToProject(hit)
    pending.delete(citation)
    if (result?.added) {
      showAddedToast([{ source: hit.source, path: result.path }])
    }
    if (!result || result.key === hit.key) return
    const range = { from: citation.from, to: citation.from + hit.key.length }
    // Not if it was edited meanwhile
    if (view.state.sliceDoc(range.from, range.to) === hit.key) {
      view.dispatch({ changes: { ...range, insert: result.key } })
    }
  }
}
