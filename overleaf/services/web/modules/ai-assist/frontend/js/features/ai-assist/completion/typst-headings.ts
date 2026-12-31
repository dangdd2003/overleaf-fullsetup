import { walkTypst } from '@/features/source-editor/languages/typst/walk-typst'
import { typstTail } from '../writing-tools/typst'

const HEADING = /^([ \t]*)(#{1,6})(?=[ \t]+\S)/m

/**
 * Markdown's `# Title` becomes Typst's `= Title`: in Typst a `#` before a
 * space is always an error. Raw text, strings and comments are left alone;
 * `before` is the document in front of `text`.
 */
export function typstHeadings(text: string, before = ''): string {
  if (!HEADING.test(text)) return text
  const tail = typstTail(before)
  const literal: Array<[number, number]> = []
  walkTypst(tail + text, {
    token: ({ from, to, style, stack }) => {
      const frame = stack[stack.length - 1].type
      if (style === 'comment' || frame === 'raw' || frame === 'string') {
        literal.push([from, to])
      }
    },
  })
  return text.replace(
    new RegExp(HEADING, 'gm'),
    (match, indent: string, marks: string, offset: number) => {
      const at = tail.length + offset + indent.length
      return literal.some(([from, to]) => from <= at && at < to)
        ? match
        : indent + '='.repeat(marks.length)
    }
  )
}
