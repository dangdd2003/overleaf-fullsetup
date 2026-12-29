import type { CloseBracketConfig } from '@codemirror/autocomplete'
import type { EditorState } from '@codemirror/state'
import { readBefore } from './definitions'

const escapes = (state: EditorState, pos: number) => {
  let from = pos
  while (state.sliceDoc(from - 1, from) === '\\') from--
  return (pos - from) % 2 === 1
}

export const closeBrackets: CloseBracketConfig = {
  brackets: ['(', '[', '{', '"', '$'],
  buildInsert(state, { head }, open, close) {
    if (escapes(state, head)) return open
    if (open === '$' || open === '"') {
      const { mode } = readBefore(state.doc, head)
      // this one closes math or a string, or is only text
      const closing =
        (mode === 'math' && open === '$') || (mode === 'string' && open === '"')
      // an empty insert steps over the one that is already there
      if (closing) return state.sliceDoc(head, head + 1) === open ? '' : open
      if (/^(string|raw|comment)$/.test(mode)) return open
    }
    return open + close
  },
}
