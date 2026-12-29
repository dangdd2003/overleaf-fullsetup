// The equation of a Typst document that the cursor is in
import { StringStream } from '@codemirror/language'
import { Text } from '@codemirror/state'
import { typstParser, TypstState } from '../typst-language'

// the tokenizer at the start of a line, with the `$` still open there
type Checkpoint = {
  line: number
  offset: number
  state: TypstState
  open: number[]
}

// lines between checkpoints
const spacing = 100
const maxStack = 50

// so that typing does not read the whole document again
let cache: { doc: Text; checkpoints: Checkpoint[] } | undefined

const unchangedLines = (before: Text, after: Text) => {
  const old = before.iterLines()
  const now = after.iterLines()
  let lines = 0
  while (!old.next().done && !now.next().done && old.value === now.value) {
    lines++
  }
  return lines
}

const checkpointsOf = (doc: Text) => {
  if (cache?.doc !== doc) {
    const same = cache ? unchangedLines(cache.doc, doc) : 0
    const kept = cache?.checkpoints.filter(({ line }) => line <= same)
    cache = { doc, checkpoints: kept ?? [] }
  }
  return cache.checkpoints
}

// positions of the `$` signs of the innermost closed equation around `pos`
const equationAround = (doc: Text, pos: number) => {
  const checkpoints = checkpointsOf(doc)
  const from = checkpoints.findLast(({ offset }) => offset <= pos)
  const state = from
    ? typstParser.copyState!(from.state)
    : typstParser.startState!(2)
  const open = from ? [...from.open] : []
  let number = from?.line ?? 0
  let offset = from?.offset ?? 0

  for (const line of doc.iterLines(number + 1)) {
    if (!line.trim()) {
      typstParser.blankLine!(state, 2)
    } else {
      const stream = new StringStream(line, 4, 2)
      while (!stream.eol()) {
        stream.start = stream.pos
        typstParser.token(stream, state)
        if (stream.current() !== '$') continue
        const at = offset + stream.start
        const { type } = state.stack[state.stack.length - 1]
        if (type === 'math') {
          open.push(at)
        } else if (!['string', 'raw', 'comment'].includes(type)) {
          // inner equations close first
          const start = open.pop()
          if (start !== undefined && start < pos && pos <= at) {
            return { from: start, to: at }
          }
        }
      }
    }
    number++
    offset += line.length + 1
    // nothing that started before the cursor is still open after it
    if (offset > pos && !(open[0] < pos)) break
    if (
      number % spacing === 0 &&
      number > (checkpoints[checkpoints.length - 1]?.line ?? 0) &&
      state.stack.length <= maxStack &&
      open.length <= maxStack
    ) {
      checkpoints.push({
        line: number,
        offset,
        state: typstParser.copyState!(state),
        open: [...open],
      })
    }
  }
  return null
}

/** The closed equation around `pos`, the innermost one if they are nested. */
export const typstMathAt = (doc: Text, pos: number) => {
  const found = equationAround(doc, pos)
  if (!found) return null
  const source = doc.sliceString(found.from + 1, found.to)
  return {
    source,
    pos: found.from + 1,
    display: /^\s/.test(source) && /\s$/.test(source),
  }
}
