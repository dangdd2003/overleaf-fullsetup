import type { Completion } from '@codemirror/autocomplete'
import { pickedCompletion } from '@codemirror/autocomplete'
import { EditorView } from '@codemirror/view'
import type { Text } from '@codemirror/state'
import { extendRequiredParameter } from '@/features/source-editor/languages/latex/completions/apply'
import { isTypst } from '@/features/source-editor/languages/typst/state'
import { addReferenceToProject, showAddedToast } from './add-reference'
import { keyChange, typstCiteAt } from './typst-cite'
import type { CitationHit } from './types'

type Insert = string | Text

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
    // The edit that writes a key here, made again if the entry gets another
    let write = (key: string): { from: number; to: number; insert: Insert } =>
      extendRequiredParameter(view.state, { from, to, insert: key })
    const cite = isTypst(view.state) ? typstCiteAt(view.state, to) : null
    const before = view.state
    if (cite) {
      write = key => keyChange(before, cite, key)
    }
    const change = write(hit.key)
    const written = cite ? String(change.insert) : hit.key
    view.dispatch({
      changes: change,
      selection: { anchor: change.from + change.insert.length },
      annotations: pickedCompletion.of(completion),
    })
    const citation = { view, from: change.from }
    pending.add(citation)
    const result = await addReferenceToProject(hit)
    pending.delete(citation)
    if (result?.added) {
      showAddedToast([{ source: hit.source, path: result.path }])
    }
    if (!result || result.key === hit.key) return
    const next = cite ? write(result.key) : null
    // The other form of a Typst citation may take in, or leave out, a supplement
    const extra =
      next && next.to > change.to ? before.sliceDoc(change.to, next.to) : ''
    const tail =
      next && next.to < change.to ? before.sliceDoc(next.to, change.to) : ''
    const range = {
      from: citation.from,
      to: citation.from + written.length + extra.length,
    }
    // Not if it was edited meanwhile
    if (view.state.sliceDoc(range.from, range.to) === written + extra) {
      const insert = next ? String(next.insert) + tail : result.key
      view.dispatch({ changes: { ...range, insert } })
    }
  }
}
