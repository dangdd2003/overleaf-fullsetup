import { Text } from '@codemirror/state'
import { walkTypst } from './walk-typst'

type Span = { from: number; to: number }

// the last document, as its lines are asked for one by one
let last: { doc: Text; lines: Span[][] } | undefined

/**
 * The text of a line to check for spelling: without code, math, raw text,
 * comments, links, labels and references.
 */
export const typstProse = (doc: Text, lineNumber: number): Span[] => {
  if (last?.doc !== doc) {
    const lines: Span[][] = [[]]
    walkTypst(doc.toString(), {
      token({ from, to, value, style, stack }) {
        if (
          stack[stack.length - 1].type !== 'markup' ||
          !/^((heading|strong|emphasis)( |$))*$/.test(style ?? '') ||
          /^[*_#]$/.test(value)
        ) {
          return
        }
        const spans = lines[lines.length - 1]
        const before = spans[spans.length - 1]
        if (before?.to === from) before.to = to
        else spans.push({ from, to })
      },
      newline: () => lines.push([]),
    })
    last = { doc, lines }
  }
  return last.lines[lineNumber - 1]
}
