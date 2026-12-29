import { foldService } from '@codemirror/language'
import { Extension, StateField, Text } from '@codemirror/state'
import { ViewPlugin } from '@codemirror/view'
import { foldsRead } from '../../extensions/folds-read'
import type { TypstState } from './typst-language'
import { walkTypst } from './walk-typst'

// The tokenizer gives no tree, so the whole document is read once and its folds
// are looked up by line

type Fold = { from: number; to: number }
// by the start of their first line
type Folds = Map<number, Fold>
type Frame = TypstState['stack'][number]

const foldable = /^(code|markup|math|raw|comment)$/

const readFolds = (doc: Text) => {
  const folds: Folds = new Map()
  const add = (from: number, to: number) => {
    const line = doc.lineAt(from)
    const other = folds.get(line.from)
    if (to > line.to && (!other || to > other.to)) {
      folds.set(line.from, { from, to })
    }
  }

  const frames: { frame: Frame; depth: number; from: number }[] = []
  const sections: { level: number; depth: number; from: number }[] = []
  const markers: number[] = [] // open `// {`
  const comments: { first: number; last: number }[] = [] // lines of `//`
  let end = 0 // of the last thing written
  let lineStarts = true

  const closeSection = () => add(sections.pop()!.from, end)

  walkTypst(doc.toString(), {
    token: ({ from, to, value, style, stack }) => {
      const depth = stack.length
      const top = stack[depth - 1]

      // brackets, math, raw text and block comments
      let open = frames[frames.length - 1]
      while (open && stack[open.depth - 1] !== open.frame) {
        add(open.from, from)
        frames.pop()
        open = frames[frames.length - 1]
      }
      if (foldable.test(top.type) && depth > 1 && open?.frame !== top) {
        // raw text folds after the language tag
        const after = top.type === 'raw' ? doc.lineAt(to).to : to
        frames.push({ frame: top, depth, from: after })
      }

      // the content block of a heading has closed
      while (sections.length && sections[sections.length - 1].depth > depth) {
        closeSection()
      }

      if (!value.trim()) return
      if (lineStarts && style === 'heading' && value.startsWith('=')) {
        const level = value.length
        let last = sections[sections.length - 1]
        while (last && last.depth === depth && last.level >= level) {
          closeSection()
          last = sections[sections.length - 1]
        }
        sections.push({ level, depth, from: doc.lineAt(from).to })
      }

      if (lineStarts && style === 'comment' && value.startsWith('//')) {
        const { number } = doc.lineAt(from)
        const run = comments[comments.length - 1]
        if (run?.last === number - 1) run.last = number
        else comments.push({ first: number, last: number })
      }
      // `// {` and `// }`, as `% {` and `% }` in LaTeX
      if (style === 'comment' && value.startsWith('//')) {
        const marker = /^\/\/\s*([{}])/.exec(value)
        if (marker?.[1] === '{') markers.push(from + marker[0].length)
        else if (marker && markers.length) {
          add(markers.pop()!, from + marker[0].length - 1)
        }
      }

      lineStarts = false
      end = from + value.trimEnd().length
    },
    newline: () => (lineStarts = true),
  })
  while (sections.length) closeSection()

  for (const { first, last } of comments) {
    const line = doc.line(first)
    if (!folds.has(line.from)) add(line.to, doc.line(last).to)
  }
  return folds
}

// Up to this size, a document is read again after each edit, and else once the
// user has stopped typing
const MAX_SIZE = 20_000
const DELAY = 500

const foldsField = StateField.define<Folds>({
  create: ({ doc }) => readFolds(doc),
  update(folds, { docChanged, newDoc, changes, effects }) {
    if (!docChanged) {
      return effects.some(effect => effect.is(foldsRead))
        ? readFolds(newDoc)
        : folds
    }
    if (newDoc.length <= MAX_SIZE) return readFolds(newDoc)
    const moved: Folds = new Map()
    for (const fold of folds.values()) {
      const from = changes.mapPos(fold.from, -1)
      const to = changes.mapPos(fold.to, 1)
      const line = newDoc.lineAt(from)
      if (to > line.to) {
        const other = moved.get(line.from)
        if (!other || to > other.to) moved.set(line.from, { from, to })
      }
    }
    return moved
  },
})

const reader = ViewPlugin.define(view => {
  let timer: number | undefined
  return {
    update({ docChanged, state }) {
      if (!docChanged) return
      window.clearTimeout(timer)
      if (state.doc.length <= MAX_SIZE) return
      timer = window.setTimeout(
        () => view.dispatch({ effects: foldsRead.of(null) }),
        DELAY
      )
    },
    destroy: () => window.clearTimeout(timer),
  }
})

export const folding = (): Extension => [
  foldsField,
  reader,
  foldService.of(
    (state, lineStart) => state.field(foldsField).get(lineStart) ?? null
  ),
]
