import { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { isPlainFormat } from '../completion/plain'
import { formatOfState } from '../inline-context/editor-format'
import { readInlineSuggestionsPreferences } from '../inline-suggestion/preferences'
import { canTriggerAt } from '../inline-suggestion/guards'
import { suggestionField } from '../inline-suggestion/engine'
import { openInlinePopup } from '../inline-suggestion/popup-field'

/** TeXGPT writes LaTeX and Typst: in any other file Space is only a space. */
export const offersPrompt = (state: EditorState) =>
  !isPlainFormat(formatOfState(state))

/** Space on an empty line opens the prompt bar there; anywhere else it is a space. */
export function openPromptOnSpace(view: EditorView): boolean {
  if (!readInlineSuggestionsPreferences().emptyLineShortcut) return false
  if (!offersPrompt(view.state)) return false
  if (!canTriggerAt(view) || view.state.field(suggestionField, false)) return false
  const pos = view.state.selection.main.head
  if (view.state.doc.lineAt(pos).length !== 0) return false
  view.dispatch({ effects: openInlinePopup.of({ pos, mode: 'prompt' }) })
  return true
}
