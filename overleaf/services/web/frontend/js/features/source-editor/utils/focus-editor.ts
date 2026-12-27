import { EditorView } from '@codemirror/view'

const TEXT_FIELD = [
  'textarea',
  'input:not([type="checkbox"], [type="radio"], [type="button"], [type="submit"])',
  '[contenteditable]:not([contenteditable="false"])',
].join()

/**
 * Focuses the editor when the user did not ask for it, for example once a
 * document has loaded, without taking focus from a text field elsewhere.
 */
export function focusEditorAutomatically(view: EditorView) {
  const active = document.activeElement
  if (active && !view.dom.contains(active) && active.matches(TEXT_FIELD)) {
    return
  }
  view.focus()
}
