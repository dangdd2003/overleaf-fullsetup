import {
  EditorSelection,
  EditorState,
  Line,
  SelectionRange,
} from '@codemirror/state'
import { snippet, startCompletion } from '@codemirror/autocomplete'
import { Command, EditorView } from '@codemirror/view'
import { wrapRanges } from '../../commands/ranges'
import { isTypst, Style } from './state'
import { walkTypst } from './walk-typst'

// What the buttons and menus of the editor do in a Typst file

/** Runs the command that fits the language of the open file. */
export const forTypst =
  (
    typst: (view: EditorView) => boolean,
    latex: (view: EditorView) => boolean | void
  ) =>
  (view: EditorView) =>
    (isTypst(view.state) ? typst : latex)(view)

const marks: Record<Style, { mark: string; open: string }> = {
  strong: { mark: '*', open: '#strong[' },
  emphasis: { mark: '_', open: '#emph[' },
}
/** The *bold* or _italic_ parts of the document, with their marks. */
const styledParts = (doc: string, style: Style) => {
  const parts: Part[] = []
  const starts = new Map<object, number>()
  walkTypst(doc, {
    token({ value, from, to, stack }) {
      if (value !== marks[style].mark) return
      const frame = stack[stack.length - 1]
      const start = starts.get(frame)
      if (frame[style]) {
        if (start === undefined) starts.set(frame, from)
      } else if (start !== undefined) {
        parts.push({ from: start, to })
        starts.delete(frame)
      }
    },
    // the end of a paragraph ends them too
    blank: () => starts.clear(),
  })
  return parts
}

type Part = { from: number; to: number }

type Frame = { type: string; from?: number }

/** Finds the content block, code, comment… that a position is in. */
const readFrames = (doc: string) => {
  const changes: { at: number; frame: Frame }[] = []
  const add = (at: number, frame: Frame) => {
    if (changes[changes.length - 1]?.frame !== frame)
      changes.push({ at, frame })
  }
  walkTypst(doc, {
    token({ from, to, value, style, stack }) {
      if (changes.length === 0) add(0, stack[0])
      const frame = stack.filter(({ type }) => type !== 'chain').pop()!
      if (
        style === 'comment' &&
        frame.type !== 'comment' &&
        /^\/\//.test(value)
      ) {
        add(from + 1, { type: 'comment', from })
      } else {
        add(to, frame)
      }
    },
    // a statement ends with its line
    newline: (at, { stack }) =>
      add(
        at + 1,
        stack.filter(({ type }) => !/^(chain|line)$/.test(type)).pop()!
      ),
  })
  return (pos: number) => changes.filter(({ at }) => at <= pos).pop()?.frame
}

const blockStart = /^\s*(?:(?:=+|[-+/]|\d+\.)(?=\s|$)\s*)?/

/** The selected text of each paragraph, heading and list item. */
const splitBlocks = (state: EditorState, { from, to }: Part) => {
  const blocks: Part[] = []
  let goesOn = false
  for (let pos = from; pos <= to; ) {
    const line = state.doc.lineAt(pos)
    const [start] = blockStart.exec(line.text)!
    const left = Math.max(from, line.from + start.length)
    const text = state
      .sliceDoc(left, Math.max(left, Math.min(to, line.to)))
      // a label stays outside of the marks, on what it names
      .replace(/\s*<[\p{L}\p{N}_\-.:]+>\s*$/u, '')
    if (text.trim()) {
      const end = left + text.trimEnd().length
      if (goesOn && !start.trim()) {
        blocks[blocks.length - 1].to = end
      } else {
        blocks.push({ from: left + text.search(/\S/), to: end })
      }
    }
    goesOn = Boolean(text.trim()) && !start.trim().startsWith('=')
    pos = line.to + 1
  }
  return blocks
}

const isWord = (text: string) => /^[\p{L}\p{N}]/u.test(text)
// what would still belong to a #function[] before it
const continues = /^(?:\.[\p{L}_]|[([;])/u

const toggleStyle =
  (style: Style): Command =>
  view => {
    const { state } = view
    if (state.readOnly) return false
    const { mark, open } = marks[style]
    const doc = state.doc.toString()
    const parts = styledParts(doc, style)
    const frameAt = readFrames(doc)
    const unmark = ({ from, to }: Part) => [
      { from, to: from + 1 },
      { from: to - 1, to },
    ]
    /** Without a comment at the end, and with all of the parts it cuts. */
    const fitBlock = ({ from, to }: Part) => {
      const comment = frameAt(to)?.from ?? from
      if (comment > from) {
        to = from + state.sliceDoc(from, comment).trimEnd().length
      }
      for (const part of parts) {
        const isAround = part.from <= from && to <= part.to
        if (!isAround && part.from < to && from < part.to) {
          from = Math.min(from, part.from)
          to = Math.max(to, part.to)
        }
      }
      return { from, to }
    }
    const marksFor = ({ from, to }: Part) => {
      const text = state.sliceDoc(from, to)
      // marks do nothing within a word
      const inWord =
        (isWord(state.sliceDoc(to, to + 1)) && isWord(text.slice(-1) || 'a')) ||
        (isWord(state.sliceDoc(from - 1, from)) && isWord(text || 'a'))
      if (!inWord) return [mark, mark]
      return [open, continues.test(state.sliceDoc(to, to + 2)) ? '];' : ']']
    }

    view.dispatch(
      state.changeByRange(range => {
        const { from, to } = range
        const move = (
          specs: { from: number; to?: number; insert?: string }[]
        ) => {
          const changes = state.changes(specs)
          const start = changes.mapPos(from, 1)
          const end = Math.max(start, changes.mapPos(to, -1))
          return {
            changes,
            range:
              range.anchor <= range.head
                ? EditorSelection.range(start, end)
                : EditorSelection.range(end, start),
          }
        }

        if (
          state.sliceDoc(from - open.length, from) === open &&
          state.sliceDoc(to, to + 1) === ']'
        ) {
          const hasEnd =
            state.sliceDoc(to + 1, to + 2) === ';' &&
            continues.test(state.sliceDoc(to + 2, to + 4))
          return move([
            { from: from - open.length, to: from },
            { from: to, to: to + (hasEnd ? 2 : 1) },
          ])
        }

        const blocks = (
          range.empty ? [{ from, to }] : splitBlocks(state, range).map(fitBlock)
        ).filter(block => {
          // only in text, and within one content block
          const frame = frameAt(block.from)
          return (
            (!frame || frame.type === 'markup') && frameAt(block.to) === frame
          )
        })
        if (blocks.length === 0) return { range }

        const around = blocks.map(block =>
          parts.find(part => part.from <= block.from && block.to <= part.to)
        )
        if (around.every(part => part !== undefined)) {
          return move([...new Set(around)].flatMap(unmark))
        }
        if (range.empty) {
          const [prefix, suffix] = marksFor(range)
          return {
            changes: { from, insert: prefix + suffix },
            range: EditorSelection.cursor(from + prefix.length),
          }
        }
        return move(
          blocks
            .filter((_, index) => !around[index])
            .flatMap(block => {
              const [prefix, suffix] = marksFor(block)
              return [
                { from: block.from, insert: prefix },
                ...parts
                  .filter(
                    part => block.from <= part.from && part.to <= block.to
                  )
                  .flatMap(unmark),
                { from: block.to, insert: suffix },
              ]
            })
        )
      }),
      { scrollIntoView: true }
    )
    return true
  }

export const toggleBold = toggleStyle('strong')
export const toggleItalic = toggleStyle('emphasis')
export const wrapInInlineMath = wrapRanges('$', '$')
export const wrapInDisplayMath = wrapRanges('\n$ ', ' $\n')
// the cursor goes between the quotes
export const wrapInLink = wrapRanges('#link("")[', ']', false, range =>
  EditorSelection.cursor(range.from - 3)
)

const linesOf = (state: EditorState, { from, to }: SelectionRange) => {
  const lines: Line[] = []
  // not the line whose start is the end of the selection
  for (let pos = from; pos === from || pos < to; ) {
    const line = state.doc.lineAt(pos)
    lines.push(line)
    pos = line.to + 1
  }
  const written = lines.filter(line => line.text.trim())
  return written.length > 0 ? written : lines.slice(0, 1)
}

const selectedLines = (state: EditorState) => [
  ...new Map(
    state.selection.ranges
      .flatMap(range => linesOf(state, range))
      .map(line => [line.number, line])
  ).values(),
]

/** Replaces what `pattern` finds at the start of the lines. */
const changeLineStarts = (
  view: EditorView,
  lines: Line[],
  pattern: RegExp,
  replace: (match: RegExpExecArray, line: Line) => string
) => {
  const { state } = view
  if (state.readOnly) return false
  const changes = state.changes(
    lines.map(line => {
      const match = pattern.exec(line.text)!
      return {
        from: line.from,
        to: line.from + match[0].length,
        insert: replace(match, line),
      }
    })
  )
  view.dispatch({
    changes,
    selection: state.selection.map(changes, 1),
    scrollIntoView: true,
  })
  return true
}

const headings = [
  'text',
  'section',
  'subsection',
  'subsubsection',
  'paragraph',
  'subparagraph',
]

/** The level of the selected headings, null when they differ. */
export const headingLevel = (state: EditorState) => {
  const levels = new Set(
    selectedLines(state).map(
      line => /^\s*(=+)(?=\s|$)/.exec(line.text)?.[1].length ?? 0
    )
  )
  const [level] = levels
  return levels.size === 1 ? { level: headings[level] } : null
}

export const setHeadingLevel = (view: EditorView, level: string) => {
  const mark = '='.repeat(headings.indexOf(level))
  return changeLineStarts(
    view,
    selectedLines(view.state),
    /^(\s*)(?:=+(?:\s+|$))?/,
    ([, indent]) => (mark ? `${indent}${mark} ` : indent)
  )
}

const listItem = /^(\s*)(?:([-+]|\d+\.)(?:\s+|$))?/
const indentOf = (line: Line) => /^\s*/.exec(line.text)![0].length

/** The list items around a line and the line itself, from the inside out. */
const listItemsAt = (state: EditorState, line: Line) => {
  const items: Line[] = []
  let indent = Infinity
  for (let { number } = line; number > 0 && indent > 0; number--) {
    const above = state.doc.line(number)
    if (!above.text.trim() || indentOf(above) >= indent) continue
    indent = indentOf(above)
    if (listItem.exec(above.text)![2]) items.push(above)
  }
  return items
}

export const listDepth = (state: EditorState) =>
  Math.min(
    ...state.selection.ranges.map(
      range => listItemsAt(state, state.doc.lineAt(range.anchor)).length
    )
  )

const toggleList =
  (mark: '-' | '+'): Command =>
  view => {
    const lines = selectedLines(view.state)
    const isMarked = lines.every(line => {
      const found = listItem.exec(line.text)![2]
      return found && (found === '-') === (mark === '-')
    })
    return changeLineStarts(view, lines, listItem, ([, indent]) =>
      isMarked ? indent : `${indent}${mark} `
    )
  }

export const toggleBulletList = toggleList('-')
export const toggleNumberedList = toggleList('+')

export const indentIncrease: Command = view =>
  listDepth(view.state) > 0 &&
  changeLineStarts(
    view,
    selectedLines(view.state),
    /^\s*/,
    ([indent]) => `${indent}  `
  )

export const indentDecrease: Command = view =>
  listDepth(view.state) > 1 &&
  changeLineStarts(
    view,
    selectedLines(view.state),
    /^\s*/,
    ([indent], line) => {
      const items = listItemsAt(view.state, line)
      const parent = items[items[0]?.number === line.number ? 1 : 0]
      return parent ? indent.slice(0, indentOf(parent)) : indent
    }
  )

/** Adds references after the selected text. */
export const addReferences = (state: EditorState, text: string) =>
  state.changeByRange(({ to }) => {
    const before = isWord(state.sliceDoc(to - 1, to)) ? ' ' : ''
    const after = isWord(state.sliceDoc(to, to + 1)) ? ' ' : ''
    return {
      changes: { from: to, insert: before + text + after },
      range: EditorSelection.cursor(to + before.length + text.length),
    }
  })

/** Starts a reference, for a label or a citation, and lists what there is. */
export const insertReference: Command = view => {
  if (view.state.readOnly) return false
  view.dispatch(addReferences(view.state, '@'), {
    userEvent: 'input.type',
    scrollIntoView: true,
  })
  return startCompletion(view)
}

/** Citations of `keys`. */
export const typstCitations = (keys: string[]) =>
  keys
    .map(key =>
      /^[\p{L}\p{N}_\-.:]*[\p{L}\p{N}_-]$/u.test(key)
        ? `@${key}`
        : `#cite(label(${JSON.stringify(key)}))`
    )
    .join(' ')

/** The path of a project file, from any folder. */
export const typstPath = (path: string) =>
  JSON.stringify(`/${path.replace(/^\//, '')}`)

/** Whether Typst can show the file. */
export const isTypstImage = (path: string) =>
  /\.(png|jpe?g|gif|svg|pdf|webp)$/i.test(path)

export const tableSnippet = (columns: number, rows: number) =>
  `#figure(
\ttable(
\t\tcolumns: ${columns},
${`\t\t${Array(columns).fill('[#{}]').join(', ')},\n`.repeat(rows)}\t),
\tcaption: [Caption],
) <tab:placeholder>`

export const insertFigure = (
  view: EditorView,
  pos: number,
  suffix: string,
  {
    path,
    width,
    includeCaption,
    includeLabel,
  }: {
    path: string
    width?: number
    includeCaption: boolean
    includeLabel: boolean
  }
) => {
  const line = view.state.doc.lineAt(pos)
  const newline = view.state.sliceDoc(line.from, pos).trim() ? '\n' : ''
  // braces are the fields of a snippet
  const file = typstPath(path).replace(/[{}]/g, '\\$&')
  const image = `image(${file}${width === undefined ? '' : `, width: ${width * 100}%`})`
  const caption = includeCaption ? `\n\tcaption: [\${Enter Caption}],` : ''
  const label = includeLabel ? ` <\${fig:placeholder}>` : ''
  snippet(`${newline}#figure(\n\t${image},${caption}\n)${label}${suffix}\${}`)(
    view,
    { label: 'figure' },
    pos,
    pos
  )
}
