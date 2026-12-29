import { Lexer } from '@/features/source-editor/languages/typst/math/lexer'
import { isMathName } from '@/features/source-editor/languages/typst/math/to-latex'
import { walkTypst } from '@/features/source-editor/languages/typst/walk-typst'
import { MAX_MACROS } from '../writing-tools/prompt'
import { typstPlace } from '../writing-tools/typst'
import type { CursorWhere } from './context'
import type { EquationForm } from './parse-output'
import { stripFences } from '../writing-tools/parse-output'

/** What the equation and table generators read in a .typ file. */

/** A bracketed part: `inner`..`end` is what it holds, `open`..`close` all of it. */
export type TypstSpan = {
  type: string
  open: number
  inner: number
  end: number
  close: number
}

/** Every content block, code block, argument list, math, raw text and comment. */
export function typstSpans(doc: string): TypstSpan[] {
  const spans: TypstSpan[] = []
  const open: Array<{ frame: object; span: TypstSpan | null }> = []
  walkTypst(doc, {
    token({ from, to, stack }) {
      // frames only change at the top of the stack
      while (
        open.length > stack.length ||
        (open.length > 0 &&
          open[open.length - 1].frame !== stack[open.length - 1])
      ) {
        const { span } = open.pop()!
        if (span) {
          span.end = from
          span.close = to
        }
      }
      while (open.length < stack.length) {
        const frame = stack[open.length]
        const isRoot = open.length === 0
        const span =
          isRoot || frame.type === 'line' || frame.type === 'chain'
            ? null
            : {
                type: frame.type,
                open: from,
                inner: to,
                end: doc.length,
                close: doc.length,
              }
        if (span) spans.push(span)
        open.push({ frame, span })
      }
    },
  })
  return spans
}

/** The spans that hold `pos`, outermost first. */
export const spansAround = (spans: TypstSpan[], pos: number) =>
  spans.filter(span => span.inner <= pos && pos <= span.end)

/** The name of the function whose argument list opens at `open`. */
export const calledAt = (doc: string, open: number) =>
  /[\p{L}_][\p{L}\p{N}_.-]*$/u.exec(
    doc.slice(Math.max(0, open - 40), open)
  )?.[0]

/** `cursorWhere` for Typst. */
export function typstWhere(doc: string, pos: number): CursorWhere {
  const place = typstPlace(doc, pos)
  if (place !== 'markup' && place !== 'math') return { kind: 'refused' }
  const around = spansAround(typstSpans(doc), pos)
  if (place === 'math') {
    const math = around.filter(span => span.type === 'math').pop()
    if (!math) return { kind: 'refused' }
    const content = doc.slice(math.inner, math.end)
    return {
      kind: 'math',
      math: /^\s/.test(content) && /\s$/.test(content) ? 'display' : 'inline',
      from: math.inner,
      to: math.end,
    }
  }
  const block = around.filter(span => span.type === 'markup').pop()
  const line = doc.slice(doc.lastIndexOf('\n', pos - 1) + 1, pos)
  let container: 'text' | 'caption' | 'heading' | 'cell' = 'text'
  if (/^\s*=+\s/.test(line)) {
    container = 'heading'
  } else if (block) {
    const call = around[around.indexOf(block) - 1]
    if (
      /caption:\s*$/.test(doc.slice(Math.max(0, block.open - 20), block.open))
    ) {
      container = 'caption'
    } else if (call && /^(table|grid)/.test(calledAt(doc, call.open) ?? '')) {
      container = 'cell'
    }
  }
  return {
    kind: 'text',
    container,
    from: block?.inner ?? 0,
    to: block?.end ?? doc.length,
  }
}

/** Every `<label>` in the text, outside comments, strings and raw text. */
export function typstLabelsIn(doc: string): Set<string> {
  const labels = new Set<string>()
  walkTypst(doc, {
    token({ value, style }) {
      if (style?.includes('attributeValue') && value.startsWith('<')) {
        labels.add(value.slice(1, -1))
      }
    },
  })
  return labels
}

/** `documentHints` for Typst: the text language and the `#let` names. */
export function typstHints(doc: string) {
  const macros = new Set<string>()
  for (const match of doc.matchAll(/#let\s+([\p{L}_][\p{L}\p{N}_-]*)/gu)) {
    macros.add(match[1])
    if (macros.size >= MAX_MACROS) break
  }
  return {
    language: /#set\s+text\([^)\n#]*?\blang:\s*"([a-zA-Z-]+)"/.exec(doc)?.[1],
    macros: [...macros],
  }
}

/** Whether equations are numbered: only then can a label be referred to. */
export const numbersEquations = (doc: string) =>
  /^(?:(?!\/\/).)*math\.equation\([^()\n]*\bnumbering:(?!\s*none)/m.test(doc)

/** The math only, without the dollars and label the model was told not to write. */
export function normalizeTypstBody(body: string): {
  body: string
  label: string | null
} {
  let text = stripFences(body).trim()
  let label: string | null = null
  const labelled = /\$\s*<([\p{L}\p{N}_\-.:]+)>$/u.exec(text)
  if (labelled) {
    label = labelled[1]
    text = text.slice(0, labelled.index + 1)
  }
  if (text.length > 1 && text.startsWith('$') && text.endsWith('$')) {
    text = text.slice(1, -1)
  }
  text = text
    .split('\n')
    .map(line => line.trimEnd())
    .filter(line => line.trim() !== '')
    .join('\n')
    .trim()
    // a line break at the end
    .replace(/(?<!\\)\\$/, '')
    .trimEnd()
  return { body: text, label }
}

/** The form to write: Typst only has inline and display math. */
export function resolveTypstForm(
  form: EquationForm | null,
  body: string,
  where: CursorWhere
): { form: EquationForm; coerced: boolean } {
  if (where.kind === 'math') {
    return { form: 'body', coerced: form !== null && form !== 'body' }
  }
  if (where.kind === 'text' && where.container !== 'text') {
    return { form: 'inline', coerced: form !== null && form !== 'inline' }
  }
  // alignment points and line breaks need display math
  const lines = /(?<!\\)&|\\(?=\s)/.test(body)
  return {
    form: form === 'inline' && !lines ? 'inline' : 'display',
    coerced: false,
  }
}

export function wrapTypstEquation({
  form,
  body,
  label,
  indent,
}: {
  form: EquationForm
  body: string
  label: string | null
  indent: string
}): string {
  if (form === 'body') return body
  if (form === 'inline') return `$${body}$`
  const lines = body.split('\n')
  const math =
    lines.length === 1
      ? `${indent}$ ${body} $`
      : [
          `${indent}$`,
          ...lines.map(line => `${indent}  ${line}`),
          `${indent}$`,
        ].join('\n')
  return label ? `${math} <${label}>` : math
}

/** The names a .typ file makes for itself, which math can use. */
export type TypstNames = {
  defined: Set<string>
  /** An `import …: *` brings names that cannot be told. */
  importsAll: boolean
}

export function typstNames(doc: string): TypstNames {
  const defined = new Set<string>()
  let importsAll = false
  const add = (list: string) => {
    for (const item of list.split(',')) {
      // `a`, `a as b`, `module.a`
      const name = item.trim().split(/\s+as\s+|\./).pop()
      if (name) defined.add(name)
    }
  }
  for (const match of doc.matchAll(
    /\blet\s+(?:([\p{L}_][\p{L}\p{N}_-]*)|\(([^)]*)\))/gu
  )) {
    add(match[1] ?? match[2])
  }
  for (const [, path, variable, alias, items] of doc.matchAll(
    /\bimport\s+(?:"([^"\n]*)"|([\p{L}\p{N}_.-]+))(?:\s+as\s+([\p{L}\p{N}_-]+))?(?:\s*:\s*(\*|\([^)]*\)|[^\n;\]}]+))?/gu
  )) {
    if (items?.trim() === '*') {
      importsAll = true
    } else if (items) {
      add(items.replace(/[()]|\/\/.*/g, ''))
    }
    const module =
      alias ??
      variable ??
      path
        .replace(/:[\d.]+$/, '')
        .split('/')
        .pop()!
        .replace(/\.typ$/, '')
    defined.add(module)
  }
  return { defined, importsAll }
}

/** The math without its `#…` code, strings and argument names. */
function mathOnly(body: string): string {
  let out = ''
  let i = 0
  const string = () => {
    for (i++; i < body.length && body[i] !== '"'; i++) {
      if (body[i] === '\\') i++
    }
    i++
  }
  while (i < body.length) {
    if (body[i] === '\\') {
      out += body.slice(i, i + 2)
      i += 2
    } else if (body[i] === '"') {
      string()
      out += ' 0 '
    } else if (body[i] === '#') {
      i += 1 + /^[\p{L}\p{N}_.-]*/u.exec(body.slice(i + 1))![0].length
      let depth = 0
      while (i < body.length && (depth > 0 || '([{"'.includes(body[i]))) {
        if (body[i] === '"') {
          string()
          continue
        }
        if ('([{'.includes(body[i])) depth++
        else if (')]}'.includes(body[i])) depth--
        i++
      }
      out += ' 0 '
    } else {
      out += body[i++]
    }
  }
  // `delim: …`, `reverse: true`
  return out.replace(
    /([(,;]\s*)[\p{L}_][\p{L}\p{N}_-]*\s*:(?![:=])(?:\s*(?:true|false|none|auto|left|right|center|start|end|top|bottom)\b)?/gu,
    '$1'
  )
}

/** Names in Typst math that neither Typst nor the document knows. */
export function unknownMathNames(body: string, defined: Set<string>) {
  const unknown = new Set<string>()
  const lexer = new Lexer(mathOnly(body))
  try {
    for (let token = lexer.next(); token.type !== 'end'; token = lexer.next()) {
      if (
        token.type === 'ident' &&
        !defined.has(token.text.split('.')[0]) &&
        !isMathName(token.text)
      ) {
        unknown.add(token.text)
      }
    }
  } catch {
    // what the lexer cannot read is left to the other checks
  }
  return [...unknown]
}
