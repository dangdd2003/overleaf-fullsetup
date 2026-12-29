import { pickedCompletion, type Completion } from '@codemirror/autocomplete'
import { syntaxTree } from '@codemirror/language'
import type { EditorState } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import { typstCitations } from '@/features/source-editor/languages/typst/commands'
import { walkTypst } from '@/features/source-editor/languages/typst/walk-typst'
import { metadataState } from '@/features/source-editor/extensions/language'

// The citations of a Typst file: @key, cite(<key>) and cite(label("key"))

export type TypstCite = {
  form: '@' | '<' | '"'
  // Where the `@`, or the `#cite` or `cite`, starts
  start: number
  // The key
  from: number
  to: number
}

const before = [
  ['@', /(?<![\p{L}\p{N}\\])@([\p{L}\p{N}_\-.:]*)$/u],
  ['<', /(?<![\p{L}\p{N}_-])#?(?:std\.)?cite\(\s*<([\p{L}\p{N}_\-.:]*)$/u],
  [
    '"',
    /(?<![\p{L}\p{N}_-])#?(?:std\.)?cite\(\s*label\(\s*"((?:\\.|[^"\\])*)$/u,
  ],
] as const

const after = {
  '@': /^[\p{L}\p{N}_\-.:]*/u,
  '<': /^[\p{L}\p{N}_\-.:]*/u,
  '"': /^(?:\\.|[^"\\])*/,
}

/** The citation whose key is at `pos`. */
export function typstCiteAt(state: EditorState, pos: number): TypstCite | null {
  const line = state.doc.lineAt(pos)
  const column = pos - line.from
  for (const [form, pattern] of before) {
    const match = pattern.exec(line.text.slice(0, column))
    if (!match) continue
    const start = line.from + match.index
    const { name } = syntaxTree(state).resolveInner(start, 1)
    if (/string|comment|url/.test(name)) return null
    const from = pos - match[1].length
    const rest = after[form].exec(line.text.slice(column))![0]
    if (form !== '@') return { form, start, from, to: pos + rest.length }

    // A period or colon at the end is punctuation
    const key = (match[1] + rest).replace(/(?<![.:])[.:]+$/, '')
    const to = from + key.length
    const metadata = state.field(metadataState, false)
    const isKey = metadata?.referenceKeys?.has(key)
    // A reference to a label, or a sentence that ends after its citation
    if (isKey ? pos > to : metadata?.labels?.has(key)) return null
    return { form, start, from, to: Math.max(to, pos) }
  }
  return null
}

const argumentOf = (key: string) =>
  /^[\p{L}\p{N}_\-.:]+$/u.test(key)
    ? `<${key}>`
    : `label(${JSON.stringify(key)})`

/** The end of the first `char` in `code` that leaves `depth` frames. */
const closedAt = (code: string, char: string, depth: number) => {
  let end: number | undefined
  walkTypst(code, {
    token({ to, value, stack }) {
      if (end === undefined && value === char && stack.length === depth) {
        end = to
      }
    },
  })
  return end
}

/** `cited`, which must not go on with the text at `to`: `#cite(..)(a)`. */
const endCode = (state: EditorState, cited: string, to: number) =>
  cited.endsWith(')') && /^(?:[([]|\.\p{L})/u.test(state.sliceDoc(to, to + 3))
    ? `${cited};`
    : cited

/** Where the supplement after an @key ends, as in `@key[p. 3]`. */
const supplementEnd = (state: EditorState, to: number) =>
  to +
  (state.sliceDoc(to, to + 1) === '['
    ? (closedAt(state.sliceDoc(to), ']', 1) ?? 0)
    : 0)

/** The edit that writes `key` into the citation. */
export function keyChange(
  state: EditorState,
  { form, start, from, to }: TypstCite,
  key: string
) {
  if (form === '@') {
    const cited = typstCitations([key])
    const end = supplementEnd(state, to)
    // #cite() takes the supplement as an argument
    return cited.endsWith(')') && end > to
      ? {
          from: start,
          to: end,
          insert: endCode(
            state,
            `${cited.slice(0, -1)}, supplement: ${state.sliceDoc(to, end)})`,
            end
          ),
        }
      : { from: start, to, insert: endCode(state, cited, to) }
  }
  const closing = form === '<' ? '>' : '"'
  const end = state.sliceDoc(to, to + 1) === closing ? to + 1 : to
  return form === '<'
    ? { from: from - 1, to: end, insert: argumentOf(key) }
    : { from, to: end, insert: JSON.stringify(key).slice(1) }
}

/** Picks an entry of the project in live search. */
export const applyTypstKey =
  (key: string) =>
  (view: EditorView, completion: Completion, from: number, to: number) => {
    const cite = typstCiteAt(view.state, to)
    const change = cite
      ? keyChange(view.state, cite, key)
      : { from, to, insert: key }
    view.dispatch({
      changes: change,
      selection: { anchor: change.from + change.insert.length },
      annotations: pickedCompletion.of(completion),
    })
  }

export type TypstPlace = 'replace' | 'before' | 'after'

/** The edit that puts the keys of the picker at a citation. */
export function writeCitations(
  state: EditorState,
  cite: TypstCite,
  place: TypstPlace,
  keys: string[]
) {
  const { form, start, from, to } = cite
  const rest = state.sliceDoc(start)
  // The argument of cite() that holds the key
  const argument =
    form === '<'
      ? { from: from - 1, to: state.sliceDoc(to, to + 1) === '>' ? to + 1 : to }
      : {
          from: state.doc.sliceString(start, from).lastIndexOf('label') + start,
          to:
            to + (/^"\s*\)/.exec(state.sliceDoc(to, to + 80))?.[0].length ?? 0),
        }
  let end: number
  if (form === '@') {
    end = supplementEnd(state, to)
  } else {
    const hash = rest.startsWith('#') ? '' : '#'
    const length = closedAt(hash + rest, ')', 2)
    end = length === undefined ? argument.to : start + length - hash.length
  }

  // In code there is no markup, and contents are added up
  const inCode = form !== '@' && !rest.startsWith('#')
  const join = (cited: string[]) =>
    inCode
      ? cited.map(key => `cite(${argumentOf(key)})`).join(' + ')
      : typstCitations(cited)
  const glue = inCode ? ' + ' : ' '
  const endCited = (cited: string) =>
    inCode ? cited : endCode(state, cited, end)

  const changes: { from: number; to?: number; insert: string }[] = []
  if (place === 'before') {
    changes.push({ from: start, insert: join(keys) + glue })
  } else if (place === 'after') {
    changes.push({ from: end, insert: glue + endCited(join(keys)) })
  } else if (keys.length === 0) {
    changes.push({ from: start, to: end, insert: inCode ? 'none' : '' })
  } else {
    const [first, ...others] = keys
    changes.push(
      form === '@'
        ? keyChange(state, cite, first)
        : { ...argument, insert: argumentOf(first) }
    )
    if (others.length > 0) {
      changes.push({ from: end, insert: glue + endCited(join(others)) })
    }
  }
  const set = state.changes(changes)
  const last = changes[changes.length - 1]
  const anchor =
    place === 'before'
      ? start + last.insert.length - glue.length
      : set.mapPos(last.to ?? last.from, 1)
  return { changes: set, selection: { anchor } }
}
