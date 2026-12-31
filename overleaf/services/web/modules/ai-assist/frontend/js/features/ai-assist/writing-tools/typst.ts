import type { EditorState } from '@codemirror/state'
import { EditorView, ViewPlugin } from '@codemirror/view'
import { isTypst } from '@/features/source-editor/languages/typst/state'
import {
  TypstToken,
  walkTypst,
} from '@/features/source-editor/languages/typst/walk-typst'
import { FileFormat, formatOfState } from '../inline-context/editor-format'
import { findingText, Reader } from '../utils/finding-text'
import { braceBalance, LatexWarning } from './latex-check'

/** What the in-editor AI tools need to know about an open .typ file. */

export { isTypst }

let editor: EditorView | null = null

/** For the parts that get text only, not the editor: there is one editor per page. */
export const trackEditor = ViewPlugin.define(view => {
  editor = view
  return {
    destroy() {
      if (editor === view) editor = null
    },
  }
})

export const editingTypst = () => editor !== null && isTypst(editor.state)

/** What the file open in `state` is written in. */
export const formatIn = (state: EditorState): FileFormat =>
  isTypst(state) ? 'typst' : formatOfState(state)

export const editingFormat = (): FileFormat =>
  editor === null ? 'latex' : formatIn(editor.state)

/** The assistant's Typst rules (SYSTEM_PROMPT_TYPST), for the editor's prompts. */
export const TYPST_RULES = [
  'Write Typst, never LaTeX commands or packages.',
  '- Headings start with `=` (`==` below it); `*bold*`, `_italic_`, `-` and `+` lists, `//` comments.',
  '- Math goes in `$...$`, with spaces inside the dollars for display math, and takes no backslash commands: `alpha`, `sum_(i=1)^n`, `frac(a, b)`.',
  "- Code starts with `#`, such as `#let` and the `#set` and `#show` rules. Follow the project's rules and definitions.",
  '- `#figure(image("plot.png"), caption: [...]) <fig>` is referred to as `@fig`. Citations are `@key`, with `#bibliography("refs.bib")`.',
  '- A `@preview` package import names an exact version, as in `#import "@preview/name:1.2.3": *`. Never invent packages, functions or keys.',
]

/** A fence around the whole reply comes off; a raw block in the text stays. */
export function unwrapTypstFence(text: string): string {
  const open = /^\s*```(?:typst|typ)?[ \t]*\n/.exec(text)
  return open ? text.slice(open[0].length).replace(/\n?```\s*$/, '') : text
}

export type TypstPlace =
  | 'markup'
  | 'code'
  | 'math'
  | 'raw'
  | 'string'
  | 'comment'

/** What the text at `pos` is written as. */
export function typstPlace(doc: string, pos: number): TypstPlace {
  const before = doc.slice(0, pos)
  let last = null as TypstToken | null
  const state = walkTypst(before, { token: token => (last = token) })
  if (last?.style === 'comment' && last.to === before.length) return 'comment'
  const frames = state.stack.filter(frame => frame.type !== 'chain')
  const type = frames[frames.length - 1].type
  return type === 'line' || type === 'chain' ? 'code' : type
}

/** Math, raw text, strings, comments and blocks left open. */
function openFrames(text: string): number {
  const state = walkTypst(text, { token: () => {} })
  return (
    state.stack.filter(f => f.type !== 'line' && f.type !== 'chain').length - 1
  )
}

let lastTail = { before: '', tail: '' }

/**
 * The end of `before` that decides how the text after it is read: from the last
 * blank line outside every bracket, math and raw text. The same `before` comes
 * with each piece of a streamed reply, so it is read once.
 */
export function typstTail(before: string): string {
  if (lastTail.before === before) return lastTail.tail
  let start = 0
  let isBlank = false
  walkTypst(before, {
    token: () => (isBlank = false),
    blank: () => (isBlank = true),
    newline: (at, state) => {
      if (isBlank && state.stack.length === 1) start = at
    },
  })
  lastTail = { before, tail: before.slice(start) }
  return lastTail.tail
}

/** Typst escapes are one symbol (or `\u{…}`): a longer name is a LaTeX command. */
const LATEX_COMMAND = /\\[A-Za-z]{2,}/

/**
 * Where a reply turns into LaTeX, which does not compile here; -1 when it never
 * does. `before` is the text in front of it: raw text, strings and comments may
 * say anything.
 */
export function latexAt(text: string, before = ''): number {
  if (!LATEX_COMMAND.test(text)) return -1
  const tail = typstTail(before)
  const code = (tail + text).split('')
  walkTypst(tail + text, {
    token: ({ from, to, style, stack }) => {
      const frame = stack[stack.length - 1].type
      if (style === 'comment' || frame === 'raw' || frame === 'string') {
        code.fill(' ', from, to)
      }
    },
  })
  return (
    code
      .slice(tail.length)
      .join('')
      // A line break (`\\`) and a Windows path are not commands
      .replace(/\\\\|\b[A-Za-z]:\\\S*/g, match => ' '.repeat(match.length))
      .search(LATEX_COMMAND)
  )
}

/** Where the `$` that `text` opens and leaves open is; -1 when it leaves none. */
export function openMathAt(text: string, before = ''): number {
  let at = -1
  let inMath = false
  walkTypst(before + text, {
    token: ({ from, stack }) => {
      const math = stack.some(frame => frame.type === 'math')
      if (math && !inMath) at = from
      else if (!math) at = -1
      inMath = math
    },
  })
  return at < before.length ? -1 : at - before.length
}

/** What in `result` would break the build, compared with the text it replaces. */
export function typstProblems(
  original: string,
  result: string,
  reader: Reader = 'model'
): string[] {
  const problems: string[] = []
  if (braceBalance(result) !== braceBalance(original)) {
    problems.push(
      findingText(reader)(
        'ai_assist_latex_braces_unbalanced',
        'Braces { } do not balance'
      )
    )
  }
  // Only for the model: it is asked to repair these
  if (reader === 'model') {
    if (openFrames(result) > openFrames(original)) {
      problems.push('A $, bracket, string, comment or raw block is left open')
    }
    if (latexAt(result) !== -1 && latexAt(original) === -1) {
      problems.push('This is a Typst file: write Typst, not LaTeX commands')
    }
  }
  return problems
}

/** The labels and references, and the math, of a stretch of Typst. */
function typstParts(text: string) {
  const keys: string[] = []
  const math: string[] = []
  let start = -1
  walkTypst(text, {
    token: ({ from, to, value, style, stack }) => {
      if (style?.includes('attributeValue')) keys.push(value)
      const inside = stack.some(frame => frame.type === 'math')
      if (inside && start === -1) {
        start = from
      } else if (!inside && start !== -1) {
        math.push(text.slice(start, to).replace(/\s+/g, ' '))
        start = -1
      }
    },
  })
  return { keys, math }
}

/** How many of `items` are not in `others`, counting repeats. */
function missingFrom(items: string[], others: string[]): string[] {
  const left = [...others]
  return items.filter(item => {
    const at = left.indexOf(item)
    if (at === -1) return true
    left.splice(at, 1)
    return false
  })
}

/** `checkLatex` for Typst: the same findings, in the same words. */
export function checkTypst(
  original: string,
  result: string,
  reader: Reader = 'author'
): LatexWarning[] {
  const say = findingText(reader)
  const warnings: LatexWarning[] = []
  const before = typstParts(original)
  const after = typstParts(result)
  for (const key of missingFrom(before.keys, after.keys)) {
    warnings.push({
      kind: 'droppedKey',
      message: say('ai_assist_latex_key_dropped', '__command__ was dropped', {
        command: key,
      }),
    })
  }
  for (const key of missingFrom(after.keys, before.keys)) {
    warnings.push({
      kind: 'addedKey',
      message: say('ai_assist_latex_key_added', '__command__ was added', {
        command: key,
      }),
    })
  }
  const changed = Math.max(
    missingFrom(before.math, after.math).length,
    missingFrom(after.math, before.math).length
  )
  if (changed > 0) {
    warnings.push({
      kind: 'math',
      message:
        changed === 1
          ? say('ai_assist_latex_math_changed', 'A math expression was changed')
          : say(
              'ai_assist_latex_math_changed_many',
              '__number__ math expressions were changed',
              { number: changed }
            ),
    })
  }
  if (braceBalance(original) !== braceBalance(result)) {
    warnings.push({
      kind: 'braces',
      message: say(
        'ai_assist_latex_braces_changed',
        'Braces { } no longer balance'
      ),
    })
  }
  return warnings
}
