import { EditorState, Text } from '@codemirror/state'
import { languageOf, scan } from '../../../shared/scanner.mjs'
import type { Name, NameType } from '../types'

type Item = { name: string; start: number; end: number; either?: boolean }

type Binding = { kind: string; path?: string }

/** A use of a Typst name: see `scanTypst`. */
type TypstUse = Item & {
  binding?: Binding
  stars?: { path: string; next?: TypstUse['stars'] } | null
  of?: TypstUse
}

type RangeIndex<R> = {
  items: R[]
  maxEnd: number[]
}

type Names = {
  names: RangeIndex<Name>
  macros: RangeIndex<Name>
  // The commands with names, such as the whole of \cite[p. 3]{a,b}
  commands: RangeIndex<{ start: number; end: number; names: Name[] }>
  // The macros that the document defines, and doesn't only redefine
  ownMacros: Set<string>
}

function indexRanges<R>(
  items: R[],
  from: (range: R) => number,
  to: (range: R) => number
): RangeIndex<R> {
  const sorted = items.toSorted(
    (a, b) => from(a) - from(b) || to(a) - to(b)
  )
  const maxEnd = new Array<number>(sorted.length)
  let running = -1
  for (let i = 0; i < sorted.length; i++) {
    const end = to(sorted[i])
    if (end > running) running = end
    maxEnd[i] = running
  }
  return { items: sorted, maxEnd }
}

/** What the server needs to know of a Typst name, or null when it's unsure. */
function readTypstUse(
  { binding, stars, of }: TypstUse,
  isOwn: boolean,
  isFixed: boolean
): Pick<Name, 'module' | 'isFixed'> | null {
  if (of) {
    // utils.foo, but not a.utils.foo
    const { binding: file, stars, of: outer } = of
    const isClear = !outer && !stars && file?.path && file.kind !== 'import'
    return isClear ? { module: file.path } : null
  }
  if (stars) {
    if (binding || isOwn) return null
    return { module: stars.next ? undefined : stars.path }
  }
  if (binding?.kind === 'own') return { isFixed }
  if (binding?.kind === 'import') return { module: binding.path }
  // The document may have its own one further down
  return isOwn ? null : { isFixed: true }
}

const everyMacro = { has: () => true }
const read = new WeakMap<Text, { path: string; found: Names }>()

/** The names in a document. The server reads them in the same way. */
function namesIn(state: EditorState, path: string): Names {
  const { doc } = state
  const known = read.get(doc)
  if (known?.path === path) return known.found

  const text = doc.toString()
  const options = { macros: everyMacro, spans: true }
  let result = scan(text, path, options)
  if (result.wrappers.length) {
    // The first definition of a name wins
    const wrappers = new Map(result.wrappers.toReversed())
    result = scan(text, path, { ...options, wrappers })
  }

  const byStart = new Map<number, Name>()
  const add = (type: NameType, items: Item[], isDefinition: boolean) => {
    for (const { name, start, end, either } of items) {
      if (byStart.has(start)) continue
      byStart.set(start, {
        type,
        name,
        from: start,
        to: end,
        isDefinition,
        either,
      })
    }
  }
  add('label', result.labelDefs, true)
  add('citation', result.bibKeys, true)
  add('citation', result.bibItems, true)
  add('label', result.labelUses, false)
  add('citation', result.citeUses, false)

  const defs: (Item & { renews?: boolean; fixed?: boolean })[] =
    result.macroDefs
  const own = defs.filter(({ renews }) => !renews)
  const ownStarts = new Set(own.map(({ start }) => start))
  const ownMacros = new Set(own.map(({ name }) => name))
  const isTypst = languageOf(path) === 'typst'
  const fixed = new Set(own.filter(def => def.fixed).map(({ name }) => name))
  const found: Names = {
    names: indexRanges(
      [...byStart.values()],
      item => item.from,
      item => item.to
    ),
    macros: indexRanges(
      result.macroUses.flatMap((use: TypstUse) => {
        const { name, start, end } = use
        const more = isTypst
          ? readTypstUse(use, ownMacros.has(name), fixed.has(name))
          : {}
        if (!more) return []
        return {
          type: 'macro' as const,
          name,
          from: start,
          to: end,
          isDefinition: ownStarts.has(start),
          ...more,
        }
      }),
      item => item.from,
      item => item.to
    ),
    commands: indexRanges(
      result.spans.map(({ start, end, items }) => ({
        start,
        end,
        names: items.flatMap(item => byStart.get(item.start) ?? []),
      })),
      item => item.start,
      item => item.end
    ),
    ownMacros,
  }
  read.set(doc, { path, found })
  return found
}

/** What `pos` is in, or else what ends there. O(log N) upper-bound + prefix maxEnd prune. */
function pick<Range>(
  index: RangeIndex<Range>,
  pos: number,
  from: (range: Range) => number,
  to: (range: Range) => number
) {
  const { items, maxEnd } = index
  let lo = 0
  let hi = items.length - 1
  let right = -1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (from(items[mid]) <= pos) {
      right = mid
      lo = mid + 1
    } else {
      hi = mid - 1
    }
  }
  let endingMatch: Range | undefined
  for (let i = right; i >= 0 && maxEnd[i] >= pos; i--) {
    const range = items[i]
    const end = to(range)
    if (pos <= end) {
      if (pos < end) return range
      if (endingMatch === undefined) endingMatch = range
    }
  }
  return endingMatch
}

/**
 * The label, citation key or macro at `pos`, on either side of it. All of
 * `\cite[p. 3]{a,b}` belongs to its names: away from them, the nearest counts.
 */
export function nameAt(
  state: EditorState,
  pos: number,
  path: string
): Name | null {
  const { names, macros, commands } = namesIn(state, path)
  const name = pick(
    names,
    pos,
    item => item.from,
    item => item.to
  )
  if (name) return name

  const macro = pick(
    macros,
    pos,
    item => item.from,
    item => item.to
  )
  const command = pick(
    commands,
    pos,
    item => item.start,
    item => item.end
  )
  if (macro && macro.from !== command?.start) {
    // Between \foo and the end of the command before it, \foo wins
    return macro
  }
  if (!command) return null
  const distance = (item: Name) => Math.max(item.from - pos, pos - item.to)
  return command.names.reduce<Name | null>(
    (nearest, item) =>
      nearest && distance(nearest) <= distance(item) ? nearest : item,
    null
  )
}

/** The name that a \ref or \cite at `pos` points to. */
export function referenceAt(
  state: EditorState,
  pos: number,
  path: string
): Name | null {
  const name = nameAt(state, pos, path)
  return name && name.type !== 'macro' && !name.isDefinition ? name : null
}

/** Whether the open document itself defines a macro. */
export function definesMacro(state: EditorState, name: string, path: string) {
  return namesIn(state, path).ownMacros.has(name)
}
