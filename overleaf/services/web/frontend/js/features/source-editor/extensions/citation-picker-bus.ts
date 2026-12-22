import type { EditorView } from '@codemirror/view'

type Opener = (view: EditorView) => void

let opener: Opener | null = null

/** The reference picker registers itself here when its feature is on. */
export const registerCitationPicker = (fn: Opener) => {
  opener = fn
  return () => {
    if (opener === fn) opener = null
  }
}

/** Returns false when no picker is registered, so callers can fall back. */
export const openCitationPicker = (view: EditorView): boolean => {
  if (!opener) return false
  opener(view)
  return true
}
