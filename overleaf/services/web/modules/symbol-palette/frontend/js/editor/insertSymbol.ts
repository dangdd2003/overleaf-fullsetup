import { EditorSelection, EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { syntaxTree } from '@codemirror/language'
import { nextSnippetField, snippet } from '@codemirror/autocomplete'
import { SyntaxNode } from '@lezer/common'
import { getEnvironmentName } from '@/features/source-editor/utils/tree-operations/environments'
import { isTypst } from '@/features/source-editor/languages/typst/state'
import { walkTypst } from '@/features/source-editor/languages/typst/walk-typst'
import type { UserSettings } from '../../../../../types/user-settings'
import type { SymbolEntry, SymbolWithCharacter } from '../data/types'

/**
 * LaTeX math environments (both starred and unstarred variants) in which symbols
 * with `mode: 'math'` should be inserted directly without `$ ... $` wrapping.
 */
export const MATH_ENVIRONMENT_NAMES: ReadonlySet<string> = new Set([
  'math',
  'math*',
  'displaymath',
  'displaymath*',
  'equation',
  'equation*',
  'align',
  'align*',
  'gather',
  'gather*',
  'multline',
  'multline*',
  'flalign',
  'flalign*',
  'alignat',
  'alignat*',
  'eqnarray',
  'eqnarray*',
  'cases',
  'cases*',
  'dcases',
  'dcases*',
  'rcases',
  'rcases*',
  'split',
  'split*',
  'pmatrix',
  'pmatrix*',
  'bmatrix',
  'bmatrix*',
  'Bmatrix',
  'Bmatrix*',
  'vmatrix',
  'vmatrix*',
  'Vmatrix',
  'Vmatrix*',
  'matrix',
  'matrix*',
  'smallmatrix',
  'smallmatrix*',
  'array',
  'array*',
  'aligned',
  'aligned*',
  'gathered',
  'gathered*',
  'alignedat',
  'alignedat*',
  'IEEEeqnarray',
  'IEEEeqnarray*',
  'subeqnarray',
  'subeqnarray*',
])

export function isSymbolEntry(
  payload: SymbolWithCharacter
): payload is SymbolEntry {
  return (
    typeof payload === 'object' &&
    payload !== null &&
    'cmd' in payload &&
    typeof payload.cmd === 'string' &&
    'mode' in payload
  )
}

function isInsideDollarMath(
  state: EditorState,
  node: SyntaxNode,
  pos: number
): boolean {
  const isDisplay = Boolean(node.getChild('DisplayMath'))
  if (isDisplay) {
    const innerFrom = node.from + 2
    const hasClosingDoubleDollar =
      node.to - node.from >= 4 &&
      state.doc.sliceString(node.to - 2, node.to) === '$$'
    const innerTo = hasClosingDoubleDollar ? node.to - 2 : node.to
    return pos >= innerFrom && pos <= innerTo
  }

  const innerFrom = node.from + 1
  const lastChild = node.lastChild
  const hasClosingDollar =
    Boolean(lastChild?.type.is('Dollar')) && (lastChild?.from ?? 0) > node.from
  const innerTo = hasClosingDollar ? node.to - 1 : node.to
  return pos >= innerFrom && pos <= innerTo
}

function isInsideDelimiters(
  node: SyntaxNode,
  openName: string,
  closeName: string,
  pos: number
): boolean {
  const open = node.getChild(openName)
  if (!open) return false
  const close = node.getChild(closeName)
  return pos >= open.to && (!close || pos <= close.from)
}

function isInsideMathEnvironment(
  state: EditorState,
  node: SyntaxNode,
  pos: number
): boolean {
  const beginEnv = node.getChild('BeginEnv')
  if (!beginEnv) return false
  const endEnv = node.getChild('EndEnv')
  return pos >= beginEnv.to && (!endEnv || pos <= endEnv.from)
}

function checkMathAncestorChain(
  state: EditorState,
  leaf: SyntaxNode | null,
  pos: number
): boolean {
  for (let node: SyntaxNode | null = leaf; node; node = node.parent) {
    const name = node.name
    if (name === 'Comment') {
      return false
    }

    // \text{...}, \textrm{...}, \tag{...}, \intertext{...}, \hbox{...} inside math
    // switch back to text mode between their braces.
    if (
      name === 'TextArgument' &&
      (node.parent?.type.is('MathTextCommand') || node.parent?.type.is('Hbox'))
    ) {
      if (pos > node.from && pos < node.to) {
        return false
      }
    }

    if (name === 'BeginEnv' || name === 'EndEnv') {
      if (pos > node.from && pos < node.to) {
        return false
      }
    }

    if (name === 'DollarMath') {
      return isInsideDollarMath(state, node, pos)
    }

    if (name === 'ParenMath') {
      return isInsideDelimiters(node, 'OpenParenMath', 'CloseParenMath', pos)
    }

    if (name === 'BracketMath') {
      return isInsideDelimiters(
        node,
        'OpenBracketMath',
        'CloseBracketMath',
        pos
      )
    }

    if (name === 'EquationEnvironment' || name === 'EquationArrayEnvironment') {
      return isInsideMathEnvironment(state, node, pos)
    }

    if (node.type.is('$Environment') || name === 'UnknownEnvironment') {
      const envName = getEnvironmentName(node, state)
      if (envName && MATH_ENVIRONMENT_NAMES.has(envName)) {
        return isInsideMathEnvironment(state, node, pos)
      }
    }
  }
  return false
}

/**
 * AST-accurate math-mode detection at `pos` using Lezer `syntaxTree`.
 */
export function isInMathMode(state: EditorState, pos: number): boolean {
  if (isTypst(state)) {
    const { stack } = walkTypst(state.sliceDoc(0, pos), { token: () => {} })
    // a content block in a formula is text
    return (
      stack.findLast(({ type }) => type === 'math' || type === 'markup')
        ?.type === 'math'
    )
  }
  const tree = syntaxTree(state)
  if (checkMathAncestorChain(state, tree.resolveInner(pos, -1), pos)) {
    return true
  }
  return checkMathAncestorChain(state, tree.resolveInner(pos, 1), pos)
}

/**
 * Strip LaTeX `%` line comments while preserving escaped `\%`.
 */
function stripComments(source: string): string {
  return source.replace(/(^|[^\\])%.*$/gm, '$1')
}

/**
 * Detect whether the active buffer uses `\( ... \)` or `$ ... $` for inline math.
 */
export function detectInlineMathStyle(docText: string): 'paren' | 'dollar' {
  const uncommented = stripComments(docText)
  return /\\\(/.test(uncommented) ? 'paren' : 'dollar'
}

export function wrapForInlineMath(
  expr: string,
  style: 'paren' | 'dollar'
): string {
  return style === 'paren' ? `\\(${expr}\\)` : `$${expr}$`
}

/**
 * Prevent LaTeX macro token collisions when followed immediately by `[a-zA-Z]`.
 */
export function needsTrailingSpace(inserted: string, nextChar: string): boolean {
  return /\\[a-zA-Z]+$/.test(inserted) && /^[a-zA-Z]$/.test(nextChar)
}

/**
 * In a Typst formula, letters and digits next to each other are one name.
 */
function withTypstSpaces(
  state: EditorState,
  { from, to }: { from: number; to: number },
  code: string
): string {
  if (!isTypst(state)) return code
  const before = state.sliceDoc(Math.max(0, from - 2), from)
  const after = state.sliceDoc(to, to + 2)
  const startsName = /^[\p{L}\p{N}]/u
  const endsName = /[\p{L}\p{N}]$/u
  const prefix = endsName.test(before) && startsName.test(code) ? ' ' : ''
  // `$1` at the end of a template is no text
  const suffix =
    endsName.test(code.replace(/\$\d+$/, '')) && startsName.test(after) ? ' ' : ''
  return `${prefix}${code}${suffix}`
}

/**
 * The text for a placeholder that comes after `before` in its template. In the
 * arguments of a Typst function, `,` and `;` would start the next argument, and
 * an argument can't be left out.
 */
function toPlaceholderText(
  state: EditorState,
  before: string,
  text: string
): string {
  const isArgument = /\p{L}\((?:[^()]|\([^()]*\))*$/u.test(before)
  if (!isTypst(state) || !isArgument) return text
  if (!text) return '""'
  let depth = 0
  return text.replace(/\\[^]|"(?:\\[^]|[^"\\])*"|[()[\]{},;]/g, token => {
    if (/^[([{]$/.test(token)) depth++
    else if (/^[)\]}]$/.test(token)) depth--
    else if (depth <= 0 && /^[,;]$/.test(token)) return `\\${token}`
    return token
  })
}

function toCmSnippetTemplate(rawTemplate: string, wrapStyle: 'paren' | 'dollar' | null): string {
  // Escape literal \{ and \} for CodeMirror's Snippet.parse before replacing $1/$2 -> #{1}/#{2}
  const escapedBraces = rawTemplate.replace(/\\([{}])/g, '\\\\$1')
  const withHashFields = escapedBraces.replace(/\$(\d+)/g, '#{$1}')
  const wrapped =
    wrapStyle !== null
      ? wrapForInlineMath(withHashFields, wrapStyle)
      : withHashFields
  // Always use #{} (never ${} right after closing $) as final tab-stop
  return `${wrapped}#{}`
}

function insertLegacyPayload(
  view: EditorView,
  command: string
): boolean {
  const spec = view.state.changeByRange(range => {
    const changeSet = view.state.changes([
      {
        from: range.from,
        to: range.to,
        insert: command,
      },
    ])
    return {
      range: EditorSelection.cursor(changeSet.mapPos(range.to, 1)),
      changes: changeSet,
    }
  })
  view.dispatch(spec, { scrollIntoView: true })
  return true
}

/**
 * Inserts a symbol or snippet template into the CodeMirror 6 `EditorView`,
 * handling AST math detection, delimiter convention matching, selection wrapping,
 * snippet tab-stops, and macro collision guards.
 */
export function insertSymbolIntoView(
  view: EditorView,
  payload: SymbolWithCharacter,
  delimiters: UserSettings['symbolPaletteMathDelimiters'] = 'none'
): boolean {
  if (view.state.readOnly) {
    return false
  }

  view.focus()

  if (!isSymbolEntry(payload)) {
    return insertLegacyPayload(view, payload.command)
  }

  const inlineStyle =
    delimiters !== 'none' && isTypst(view.state)
      ? 'dollar'
      : delimiters === 'auto'
        ? detectInlineMathStyle(view.state.doc.toString())
        : delimiters
  const rawTemplate = payload.snippet ?? payload.cmd
  const hasPlaceholder = /\$1\b/.test(rawTemplate)
  const hasMultiplePlaceholders = /\$([2-9]|\d{2,})\b/.test(rawTemplate)

  // Single selection + snippet placeholder path: supports selection wrapping and CM6 Tab tab-stops
  if (view.state.selection.ranges.length === 1 && hasPlaceholder) {
    const main = view.state.selection.main
    const inMath = isInMathMode(view.state, main.from)
    const needWrap = inlineStyle !== 'none' && payload.mode === 'math' && !inMath
    const wrapStyle = needWrap ? inlineStyle : null
    const template = inMath
      ? withTypstSpaces(view.state, main, rawTemplate)
      : rawTemplate

    if (!main.empty) {
      const selectedText = view.state.doc.sliceString(main.from, main.to)

      if (!hasMultiplePlaceholders) {
        const body = rawTemplate.replace(/\$1\b/g, (_, index) =>
          toPlaceholderText(view.state, rawTemplate.slice(0, index), selectedText)
        )
        const base = needWrap
          ? wrapForInlineMath(body, inlineStyle)
          : inMath
            ? withTypstSpaces(view.state, main, body)
            : body
        const nextChar = view.state.doc.sliceString(main.to, main.to + 1)
        const text =
          !needWrap && needsTrailingSpace(base, nextChar) ? `${base} ` : base
        const changes = view.state.changes([
          { from: main.from, to: main.to, insert: text },
        ])
        view.dispatch({
          changes,
          selection: EditorSelection.cursor(main.from + text.length),
          scrollIntoView: true,
        })
        return true
      }

      // Multi-argument snippet with selection: instantiate snippet placeholders,
      // insert the verbatim selected text into $1, then advance Tab-stop to $2.
      const argument = toPlaceholderText(
        view.state,
        rawTemplate.slice(0, rawTemplate.indexOf('$1')),
        selectedText
      )
      const cmTemplate = toCmSnippetTemplate(template, wrapStyle)
      snippet(cmTemplate)(view, { label: payload.cmd }, main.from, main.to)
      const fieldOne = view.state.selection.main
      view.dispatch({
        changes: {
          from: fieldOne.from,
          to: fieldOne.to,
          insert: argument,
        },
        selection: EditorSelection.cursor(fieldOne.from + argument.length),
        scrollIntoView: true,
      })
      nextSnippetField(view)
      return true
    }

    // Empty cursor with snippet placeholder: activate CM6 tab-stops ($1 -> $2 -> end)
    const cmTemplate = toCmSnippetTemplate(template, wrapStyle)
    snippet(cmTemplate)(view, { label: payload.cmd }, main.from, main.to)
    return true
  }

  // Standard symbol (no snippet placeholders) or multi-cursor insertion
  const spec = view.state.changeByRange(range => {
    const inMath = isInMathMode(view.state, range.from)
    const needWrap = inlineStyle !== 'none' && payload.mode === 'math' && !inMath
    const selectedText = range.empty
      ? ''
      : view.state.doc.sliceString(range.from, range.to)

    const expr = hasPlaceholder
      ? rawTemplate.replace(/\$(\d+)\b/g, (_, field, index) =>
          toPlaceholderText(
            view.state,
            rawTemplate.slice(0, index),
            field === '1' ? selectedText : ''
          )
        )
      : payload.cmd

    const base = needWrap
      ? wrapForInlineMath(expr, inlineStyle)
      : inMath
        ? withTypstSpaces(view.state, range, expr)
        : expr
    const nextChar = view.state.doc.sliceString(range.to, range.to + 1)
    const insert =
      !needWrap && needsTrailingSpace(base, nextChar) ? `${base} ` : base

    const changeSet = view.state.changes([
      {
        from: range.from,
        to: range.to,
        insert,
      },
    ])

    return {
      range: EditorSelection.cursor(changeSet.mapPos(range.to, 1)),
      changes: changeSet,
    }
  })

  view.dispatch(spec, { scrollIntoView: true })
  return true
}
