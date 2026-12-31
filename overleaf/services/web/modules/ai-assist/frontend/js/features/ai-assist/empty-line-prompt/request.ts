import i18next from 'i18next'
import { walkTypst } from '@/features/source-editor/languages/typst/walk-typst'
import { buildRequestMessage } from '../texgpt/prompt'
import { parseReply } from '../texgpt/parse-output'
import {
  projectClass,
  projectKeys,
  projectPackages,
  ProjectSource,
} from '../texgpt/project-text'
import { contextAround, documentHints } from '../writing-tools/prompt'
import { cursorContext, lineState } from '../inline-context/cursor-context'
import { editingTypst, latexAt, typstTail } from '../writing-tools/typst'
import { typstHeadings } from '../completion/typst-headings'
import type { ShapedText } from '../inline-suggestion/engine'
import type { TexGptNotice } from '../components/texgpt/texgpt-notices'

/** The same first message the TeXGPT popup sends for a free prompt at a cursor. */
export function buildEmptyLineRequest({
  doc,
  pos,
  prompt,
  source,
}: {
  doc: string
  pos: number
  prompt: string
  source: ProjectSource
}): string {
  const hints = documentHints(doc)
  const { before, after } = contextAround(doc, pos, pos)
  return buildRequestMessage({
    docClass: projectClass(source),
    language: hints.language,
    macros: hints.macros,
    packages: [...projectPackages(source)].sort(),
    ...projectKeys(source),
    prompt,
    before,
    after,
    where: { ...cursorContext(doc, pos), line: lineState(doc, pos) },
  })
}

/** LaTeX's `frac{`, `sqrt{`: braces are plain characters in Typst math. */
const BRACED_FUNCTION =
  /(?<![A-Za-z0-9.#])(?:[dt]?frac|sqrt|binom|text|hat|vec|bar|tilde|d?dot|overline|underline|overbrace|underbrace|boxed|operatorname|math(?:bf|rm|bb|cal|it))\{/

/** Whether `text`, after `before`, holds LaTeX where Typst is written. */
function hasLatex(text: string, before = ''): boolean {
  if (latexAt(text, before) !== -1) return true
  if (!/[a-z]\{/.test(text)) return false
  const tail = typstTail(before)
  const whole = tail + text
  // Only what is math itself: code (`#{…}`), strings and comments are left out
  const math = new Array<string>(whole.length).fill(' ')
  walkTypst(whole, {
    token: ({ from, to, value, style, stack }) => {
      if (stack[stack.length - 1].type === 'math' && style !== 'comment') {
        math.splice(from, to - from, ...value.split(''))
      }
    },
  })
  return BRACED_FUNCTION.test(math.slice(tail.length).join(''))
}

/**
 * The bar runs in LaTeX and Typst files. `latex` is the reply's tag for text
 * to insert in either: an answer or a refusal shows nothing. In a .typ file
 * a Markdown heading becomes Typst's, and a reply with LaTeX in it is
 * refused whole (`before` is the text in front of the cursor).
 */
export function shapeLatex(
  raw: string,
  done: boolean,
  typst = editingTypst(),
  before = ''
): ShapedText {
  const parsed = parseReply(raw, done, 'latex', typst)
  const text = parsed.kind === 'latex' ? parsed.text : ''
  if (!typst) return { text }
  if (hasLatex(text, before)) return { text: '', stop: true }
  return { text: typstHeadings(text, before) }
}

/** What the bar says when a reply had no LaTeX to show. */
export function noticeForEmpty(raw: string, typst = editingTypst()): TexGptNotice {
  const parsed = parseReply(raw, true, 'latex', typst)
  if (typst && parsed.kind === 'latex' && hasLatex(parsed.text)) {
    return {
      name: 'cannot',
      reason: i18next.t(
        'ai_assist_empty_line_latex_reply',
        'The reply was LaTeX, which does not work in a Typst file. Please try again.'
      ),
    }
  }
  return parsed.kind === 'cannot'
    ? { name: 'cannot', reason: parsed.reason }
    : { name: 'empty' }
}
