import type { EditorState } from '@codemirror/state'
import { getBibkeyArgumentNode } from '@/features/source-editor/utils/tree-operations/ancestors'

/** The part of a cite command's key list that the picker works on. */
export type CiteTarget = {
  // The text that is replaced; empty to insert at the cursor
  from: number
  to: number
  // The whole key list, inside the braces
  listFrom: number
  listTo: number
  // The selected keys
  keys: string[]
  // Text at the cursor that is not a key of the project, so a search
  typed: string
}

/** The inside of the braces around the cursor, in any cite command. */
export function keyListAt(state: EditorState) {
  const { head } = state.selection.main
  const node = getBibkeyArgumentNode(state, head)
  if (!node || state.sliceDoc(node.from, node.from + 1) !== '{') return null
  const from = node.from + 1
  if (head < from) return null
  if (state.sliceDoc(node.to - 1, node.to) === '}' && node.to > from) {
    return head < node.to ? { from, to: node.to - 1 } : null
  }
  // Still being typed, without a closing brace
  return state.sliceDoc(from, head).includes('\n') ? null : { from, to: head }
}

export const isInCite = (state: EditorState) => keyListAt(state) !== null

/** What is typed at `pos`, between the commas, and the other keys. */
export function typedAt(state: EditorState, pos: number) {
  const list = keyListAt(state)
  if (!list || pos < list.from || pos > list.to) return null
  const before = state.sliceDoc(list.from, pos)
  const start = before.lastIndexOf(',') + 1
  const typed = before.slice(start)
  const text = typed.trimStart()
  const after = state.sliceDoc(pos, list.to)
  const otherKeys = [
    ...before.slice(0, start).split(','),
    ...after.split(',').slice(1),
  ]
    .map(key => key.trim())
    .filter(Boolean)
  return { from: pos - text.length, text, otherKeys }
}

export function citeTargetAt(
  state: EditorState,
  isKey: (text: string) => boolean
): CiteTarget | null {
  const list = keyListAt(state)
  if (!list) return null
  const tokens = [
    ...state.sliceDoc(list.from, list.to).matchAll(/[^\s,%]+/g),
  ].map(match => {
    const from = list.from + match.index
    return { text: match[0], from, to: from + match[0].length }
  })
  const target = { listFrom: list.from, listTo: list.to, keys: [], typed: '' }

  const { main } = state.selection
  const from = Math.max(list.from, main.from)
  const to = Math.min(list.to, main.to)
  if (from < to) {
    // A key that is partly selected counts as a whole
    const selected = tokens.filter(token => token.to > from && token.from < to)
    return {
      ...target,
      from: Math.min(from, ...selected.map(token => token.from)),
      to: Math.max(to, ...selected.map(token => token.to)),
      keys: selected.map(token => token.text),
    }
  }

  const { head } = main
  const token = tokens.find(token => token.from <= head && head <= token.to)
  if (token && !isKey(token.text)) {
    return { ...target, from: token.from, to: token.to, typed: token.text }
  }
  // Keys are not split: one at the cursor is followed by the new ones
  const at = token && head > token.from ? token.to : head
  return { ...target, from: at, to: at }
}

/** The edit that puts keys in the target, with the commas they need. */
export function insertKeys(
  state: EditorState,
  { from, to, listFrom, listTo }: CiteTarget,
  keys: string[]
) {
  const isSeparator = (at: number) => /[ \t,]/.test(state.sliceDoc(at, at + 1))
  while (from > listFrom && isSeparator(from - 1)) from--
  while (to < listTo && isSeparator(to)) to++
  const before = from > listFrom && state.sliceDoc(from - 1, from) !== '\n'
  const after = to < listTo
  const text = keys.join(', ')
  const start = before && (text || after) ? ', ' : ''
  const end = text && after ? ', ' : ''
  return {
    changes: { from, to, insert: start + text + end },
    selection: { anchor: from + start.length + text.length },
  }
}
