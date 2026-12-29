import { StringStream } from '@codemirror/language'
import { typstParser, TypstState } from './typst-language'

export type TypstToken = {
  from: number
  to: number
  value: string
  style: string | null
  /** The tokenizer's frames after this token. */
  stack: TypstState['stack']
}

/**
 * Reads the whole `doc` with the tokenizer of the editor, whose syntax tree ends
 * at the visible part.
 */
export function walkTypst(
  doc: string,
  visit: {
    token: (token: TypstToken) => void
    blank?: (state: TypstState) => void
    newline?: (at: number, state: TypstState) => void
  }
): TypstState {
  const state = typstParser.startState!(2)
  let offset = 0
  for (const line of doc.split('\n')) {
    if (!line.trim()) {
      typstParser.blankLine!(state, 2)
      visit.blank?.(state)
    } else {
      const stream = new StringStream(line, 4, 2)
      while (!stream.eol()) {
        stream.start = stream.pos
        const style = typstParser.token(stream, state)
        visit.token({
          from: offset + stream.start,
          to: offset + stream.pos,
          value: stream.current(),
          style,
          stack: state.stack,
        })
      }
    }
    offset += line.length + 1
    if (offset <= doc.length) visit.newline?.(offset - 1, state)
  }
  return state
}
