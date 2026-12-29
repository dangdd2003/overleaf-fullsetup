import { StringStream } from '@codemirror/language'
import { Text } from '@codemirror/state'
import { library } from './completions/data/library'
import { mathLibrary } from './completions/data/math'
import { methods } from './completions/data/methods'
import { TypstName, TypstParam } from './completions/data/types'
import { typstParser, TypstState } from './typst-language'

// What the completion knows of a Typst document: the tokens of its code, and
// the names that are defined where the cursor is

type Frame = TypstState['stack'][number]

export type Token = {
  kind: 'name' | 'keyword' | 'open' | 'close' | 'string' | 'number' | 'other'
  value: string
  /** From the start of the line. */
  from: number
  to: number
  /** Whether it starts code in text or math. */
  hash?: boolean
}

type Line = {
  text: string
  /** The states before and after it as JSON, but not in very deep brackets. */
  start?: string
  end?: string
  tokens: Token[]
}

/** A place in the document, from which it can be read on. */
type Reader = {
  state: TypstState
  /** The brackets that are open, to see which token closes one. */
  open: { frame: Frame; index: number }[]
}

const identifier = /^[\p{L}_][\p{L}\p{N}_-]*$/u
const keywords =
  /^(let|set|show|import|include|if|else|for|while|return|break|continue|context|in|not|and|or|as)$/

const top = (state: TypstState) => state.stack[state.stack.length - 1]

/** Whether the frame is math or has brackets, and not only a statement. */
const isRegion = ({ type, close }: Frame) =>
  type === 'math' || (close !== undefined && type !== 'raw')

const createReader = (saved?: string): Reader => {
  const state: TypstState = saved
    ? JSON.parse(saved)
    : typstParser.startState!(2)
  const open = state.stack.flatMap((frame, index) =>
    index > 0 && isRegion(frame) ? [{ frame, index }] : []
  )
  return { state, open }
}

/** Reads a line on, and returns the tokens of its code. */
const readLine = ({ state, open }: Reader, text: string) => {
  const tokens: Token[] = []
  if (!text.trim()) {
    typstParser.blankLine!(state, 2)
    return { tokens, comment: false }
  }
  let string: Token | undefined
  let comment = false
  const stream = new StringStream(text, 4, 2)
  while (!stream.eol()) {
    stream.start = stream.pos
    const style = typstParser.token(stream, state)
    const from = stream.start
    const to = stream.pos
    const hash = stream.current().startsWith('#')
    const value = stream.current().slice(hash ? 1 : 0)
    const frame = top(state)
    const add = (kind: Token['kind'], value: string, from = stream.start) =>
      tokens.push({ kind, value, from, to, hash })

    comment = !!style?.includes('comment')
    if (comment) continue

    const last = open[open.length - 1]
    if (last && state.stack[last.index] !== last.frame) {
      open.pop()
      add('close', value)
    } else if (isRegion(frame) && frame !== (last?.frame ?? state.stack[0])) {
      open.push({ frame, index: state.stack.length - 1 })
      add('open', value.slice(-1))
    } else if (string) {
      string.value += value
      string.to = to
      if (frame.type !== 'string') string = undefined
    } else if (frame.type === 'string') {
      const around = state.stack[state.stack.length - 2]
      if (value === '"' && (hash || around.type !== 'math')) {
        add('string', value)
        string = tokens[tokens.length - 1]
      }
    } else if (hash) {
      add(kindOf(value), value)
    } else if (/^(code|line|chain)$/.test(frame.type)) {
      if (/^\.[\p{L}_]/u.test(value)) {
        tokens.push({ kind: 'other', value: '.', from, to: from + 1 })
        add('name', value.slice(1), from + 1)
      } else if (value.trim()) {
        const isMember = tokens[tokens.length - 1]?.value === '.'
        const kind = kindOf(value)
        add(isMember && kind === 'keyword' ? 'name' : kind, value)
      }
    } else if (
      frame.type === 'markup' &&
      (value === ';' ||
        (value === '.' && tokens[tokens.length - 1]?.to === from))
    ) {
      add('other', value)
    }
  }
  return { tokens, comment }
}

const kindOf = (value: string): Token['kind'] =>
  keywords.test(value)
    ? 'keyword'
    : identifier.test(value)
      ? 'name'
      : /^\.?\d/.test(value)
        ? 'number'
        : 'other'

let last: { doc: Text; lines: Line[]; read: number } | undefined

const startState = JSON.stringify(typstParser.startState!(2))

/**
 * The lines of the document, of which the first `count` are up to date. After
 * an edit, only the lines are read whose text or state before them changed.
 */
const readDocument = (doc: Text, count: number): Line[] => {
  if (last?.doc !== doc) {
    const old = last?.lines ?? []
    const texts = doc.toJSON()
    const shorter = Math.min(old.length, texts.length)
    let same = 0
    while (same < shorter && old[same].text === texts[same]) same++
    const lines = old.slice(0, same)
    const moved = old.length - texts.length
    let end = texts.length
    while (end > same && end + moved > same) {
      if (old[end + moved - 1].text !== texts[end - 1]) break
      end--
    }
    for (let index = same; index < texts.length; index++) {
      lines.push(
        index < end ? { text: texts[index], tokens: [] } : old[index + moved]
      )
    }
    last = { doc, lines, read: 0 }
    if (lastCode && same < lastCode.count) lastCode = undefined
  }
  const { lines, read } = last
  if (read >= count) return lines

  let state = read ? lines[read - 1].end : startState
  let index = read
  if (!state) {
    index = 0
    state = startState
  }
  let reader: Reader | undefined
  for (; index < count; index++) {
    const line = lines[index]
    if (state && line.start === state && line.end) {
      state = line.end
      reader = undefined
      continue
    }
    reader ??= createReader(state)
    const { tokens } = readLine(reader, line.text)
    const end =
      reader.state.stack.length < 50 ? JSON.stringify(reader.state) : undefined
    lines[index] = { text: line.text, start: state, end, tokens }
    state = end
  }
  last.read = count
  return lines
}

/** What is before the cursor, and the brackets around it. */
export type Before = {
  /** What the cursor is in: markup, code, math, a string... */
  mode: Frame['type']
  /** The text of the line up to the cursor. */
  text: string
  /** The name that is being typed, and where it starts in the line. */
  word: string
  from: number
  /** Whether it is right after a `#`. */
  hash: boolean
  /** Of a raw text: the backticks that end it. */
  fence?: string
  /** The tokens before the word, with their lines. */
  tokens: Token[]
  lines: number[]
  /** The line of the cursor, from 0. */
  line: number
  /** For each bracket, the place of the other one. */
  match: (number | undefined)[]
  /** The places of the brackets that are still open. */
  open: number[]
}

type Code = Pick<Before, 'tokens' | 'lines' | 'match' | 'open'>

const addToken = (code: Code, token: Token, line: number) => {
  const { tokens, lines, match, open } = code
  const index = tokens.length
  if (token.kind === 'open') {
    open.push(index)
  } else if (token.kind === 'close' && open.length) {
    const other = open.pop()!
    match[other] = index
    match[index] = other
  }
  tokens.push(token)
  lines.push(line)
}

// it stays the same while a line is edited
let lastCode: { count: number; code: Code } | undefined

/** The code of the first `count` lines. */
const readCode = (doc: Text, count: number): Code => {
  const documentLines = readDocument(doc, count)
  if (lastCode?.count !== count) {
    const code: Code = { tokens: [], lines: [], match: [], open: [] }
    for (let line = 0; line < count; line++) {
      for (const token of documentLines[line].tokens) {
        addToken(code, token, line)
      }
    }
    lastCode = { count, code }
  }
  const { tokens, lines, match, open } = lastCode.code
  return {
    tokens: tokens.slice(),
    lines: lines.slice(),
    match: match.slice(),
    open: open.slice(),
  }
}

let lastBefore: { doc: Text; pos: number; before: Before } | undefined

export const readBefore = (doc: Text, pos: number): Before => {
  if (lastBefore?.doc === doc && lastBefore.pos === pos) {
    return lastBefore.before
  }
  const { number, from: lineStart, text: lineText } = doc.lineAt(pos)
  const text = lineText.slice(0, pos - lineStart)
  const documentLines = readDocument(doc, number - 1)

  let known = number - 1
  while (known > 0 && !documentLines[known - 1].end) known--
  const reader = createReader(documentLines[known - 1]?.end)
  for (; known < number - 1; known++) {
    readLine(reader, documentLines[known].text)
  }
  const line = readLine(reader, text)

  const { type, close } = top(reader.state)
  const word =
    (type !== 'string' &&
      type !== 'math' &&
      /(?<![\p{L}\p{N}_])[\p{L}_][\p{L}\p{N}_-]*$/u.exec(
        text.slice(-250)
      )?.[0]) ||
    ''
  const from = text.length - word.length
  const typed = line.tokens[line.tokens.length - 1]
  const hash = !!typed?.hash && typed.from === from - 1 && typed.value === word
  const own = line.tokens.filter(token =>
    word ? token.to <= from : !hash || token !== typed
  )

  const before: Before = {
    mode: line.comment ? 'comment' : type,
    text,
    word,
    from,
    hash,
    fence: type === 'raw' ? close : undefined,
    tokens: [],
    lines: [],
    line: number - 1,
    match: [],
    open: [],
  }
  // in plain text there is nothing to complete
  if (
    /^(comment|raw)$/.test(before.mode) ||
    (type === 'markup' && !hash && typed?.value !== '.')
  ) {
    lastBefore = { doc, pos, before }
    return before
  }

  Object.assign(before, readCode(doc, number - 1))
  for (const token of own) addToken(before, token, number - 1)
  lastBefore = { doc, pos, before }
  return before
}

/** The names of the arguments that follow the cursor in the same brackets. */
export const namesAfter = (doc: Text, pos: number): string[] => {
  const { number, from } = doc.lineAt(pos)
  // enough for a call, and little if its brackets are not closed yet
  const end = Math.min(number + 100, doc.lines)
  const lines = readDocument(doc, end)
  const names: string[] = []
  let depth = 0
  let previous: Token | undefined
  for (let index = number - 1; index < end; index++) {
    for (const token of lines[index].tokens) {
      if (index === number - 1 && token.from < pos - from) continue
      if (token.kind === 'open') depth++
      if (token.kind === 'close' && --depth < 0) return names
      if (depth === 0 && token.value === ':' && previous?.kind === 'name') {
        names.push(previous.value)
      }
      previous = token
    }
  }
  return names
}

/** A name, or a value that has none. */
export type Definition = Omit<TypstName, 'name'> & {
  name?: string
  /** The type of its value, when the text tells. */
  type?: string
  detail?: string
}

const colors =
  'black gray silver white navy blue aqua teal eastern purple fuchsia maroon red orange yellow olive green lime'.split(
    ' '
  )
const alignments = 'start left center right end top horizon bottom'.split(' ')

/** The type of the constants of the library. */
export const constantTypes: Record<string, string> = Object.fromEntries([
  ...colors.map(name => [name, 'color']),
  ...alignments.map(name => [name, 'alignment']),
])

export const libraryNames = new Map<string, Definition>(
  library.map(entry => [
    entry.name,
    Object.hasOwn(constantTypes, entry.name)
      ? { ...entry, type: constantTypes[entry.name] }
      : entry,
  ])
)
export const mathNames = new Map<string, Definition>(
  mathLibrary.map(entry => [entry.name, entry])
)

const methodsOf = (type: string) =>
  Object.hasOwn(methods, type) ? methods[type] : []

export const membersOf = ({ kind, members = [], type }: Definition) => {
  const names = new Set(members.map(({ name }) => name))
  return [
    ...members,
    ...[
      ...(kind === 'function' ? methodsOf('function') : []),
      ...(type ? methodsOf(type) : []),
    ].filter(({ name }) => !names.has(name)),
  ]
}

const member = (definition: Definition, name: string) =>
  membersOf(definition).find(entry => entry.name === name)

/** `note(body,title:)`, as the server sends the functions of other files. */
export const parseDefinition = (text: string): TypstName => {
  const [, name, params] = /^([^(]*)(?:\((.*)\))?$/.exec(text) ?? ['', text]
  if (params === undefined) return { name, kind: 'constant' }
  return {
    name,
    kind: 'function',
    params: params
      .split(',')
      .filter(Boolean)
      .map(param =>
        param.endsWith(':')
          ? { name: param.slice(0, -1) }
          : { name: param, positional: true }
      ),
  }
}

/** The parts of a call or a list, without its brackets. */
export const partsOf = (before: Before, open: number, end: number) => {
  const { tokens, match } = before
  const parts: { from: number; to: number }[] = []
  let from = open + 1
  for (let index = from; index < end; index++) {
    if (tokens[index].kind === 'open') {
      index = match[index] ?? end
    } else if (tokens[index].value === ',') {
      parts.push({ from, to: index })
      from = index + 1
    }
  }
  parts.push({ from, to: end })
  return parts
}

export const isNamed = ({ tokens }: Before, from: number, to: number) =>
  from + 1 < to &&
  tokens[from].kind === 'name' &&
  tokens[from + 1].value === ':'

const readParams = (before: Before, open: number, end: number) => {
  const { tokens } = before
  const params: TypstParam[] = []
  const names: string[] = []
  for (const { from, to } of partsOf(before, open, end)) {
    if (from === to) continue
    const { kind, value } = tokens[from]
    if (isNamed(before, from, to)) {
      const only = to === from + 3 ? tokens[from + 2].value : ''
      const values = /^(true|false)$/.test(only)
        ? ['true', 'false']
        : /^(".*"|auto|none)$/.test(only)
          ? [only]
          : undefined
      params.push({ name: value, values })
      names.push(value)
    } else if (kind === 'name') {
      params.push({ name: value, positional: true })
      names.push(value)
    } else {
      // `..rest` and `(a, b)`
      names.push(...namesIn(before, from, to))
    }
  }
  return { params, names }
}

/** The names of a pattern: `a`, `(a, key: b, ..rest)`. */
const namesIn = ({ tokens }: Before, from: number, to: number) =>
  tokens
    .slice(from, to)
    .filter(({ kind }, index) => {
      const next = tokens[from + index + 1]
      return kind === 'name' && !(from + index + 1 < to && next.value === ':')
    })
    .map(({ value }) => value)
    .filter(name => name !== '_')

const units: Record<string, string> = {
  pt: 'length',
  mm: 'length',
  cm: 'length',
  in: 'length',
  em: 'length',
  deg: 'angle',
  rad: 'angle',
  '%': 'ratio',
  fr: 'fraction',
}

const adjacent = ({ tokens, lines }: Before, index: number) =>
  index > 0 &&
  tokens[index - 1].to === tokens[index].from &&
  lines[index - 1] === lines[index]

/** Where the expression that ends before `end` starts: `a.b(c)[d]`. */
export const expressionStart = (before: Before, end: number) => {
  const { tokens, match } = before
  let index = end - 1
  while (index >= 0) {
    if (tokens[index].kind === 'close') {
      const open = match[index]
      if (open === undefined) return index
      index = open
      const previous = tokens[index - 1]
      if (
        !tokens[index].hash &&
        adjacent(before, index) &&
        (previous.kind === 'name' || previous.kind === 'close')
      ) {
        index--
        continue
      }
    }
    if (
      index > 1 &&
      adjacent(before, index) &&
      adjacent(before, index - 1) &&
      tokens[index - 1].value === '.'
    ) {
      index -= 2
      continue
    }
    break
  }
  return Math.max(index, 0)
}

export type Names = Map<string, Definition>

/** What the expression is, if the text tells. */
export const evaluate = (
  before: Before,
  from: number,
  to: number,
  names: Names
): Definition | undefined => {
  const { tokens, match } = before
  if (from >= to) return undefined
  const { kind, value } = tokens[from]
  const next = tokens[from + 1]
  let index = from + 1
  let found: Definition | undefined

  if (kind === 'string') {
    found = { kind: 'constant', type: 'str' }
  } else if (kind === 'number') {
    const unit = /(pt|mm|cm|in|em|fr|deg|rad|%)$/.exec(value)?.[0]
    const type = unit ? units[unit] : /^\d+$/.test(value) ? 'int' : 'float'
    found = { kind: 'constant', type }
  } else if (kind === 'name' && index < to && next.value === '=>') {
    return {
      kind: 'function',
      params: [{ name: value, positional: true }],
    }
  } else if (kind === 'name') {
    found = names.get(value) ?? libraryNames.get(value)
  } else if (kind === 'open') {
    const end = match[from]
    if (end === undefined || end >= to) return undefined
    index = end + 1
    if (value !== '(') {
      if (value !== '{') found = { kind: 'constant', type: 'content' }
    } else if (index < to && tokens[index].value === '=>') {
      return { kind: 'function', params: readParams(before, from, end).params }
    } else {
      found = readList(before, from, end)
    }
  }

  while (found && index < to) {
    const { kind, value } = tokens[index]
    if (value === '.' && index + 1 < to) {
      const name = tokens[index + 1].value
      // `f.with(…)` is `f` again
      if (found.kind === 'function' && name === 'with') {
        const end = match[index + 2]
        if (end === undefined) return undefined
        index = end + 1
      } else {
        found = member(found, name)
        index += 2
      }
    } else if (kind === 'open' && adjacent(before, index)) {
      const end = match[index]
      if (end === undefined) return undefined
      found =
        found.kind === 'type'
          ? { kind: 'constant', type: found.name }
          : undefined
      index = end + 1
    } else {
      return undefined
    }
  }
  return found
}

/** What is in `(…)`: an array, a dictionary with its keys, or one value. */
const readList = (
  before: Before,
  open: number,
  end: number
): Definition | undefined => {
  const { tokens } = before
  const parts = partsOf(before, open, end)
  if (tokens[open + 1].value === ':') {
    return { kind: 'constant', type: 'dictionary' }
  }
  const keys = parts
    .filter(({ from, to }) => isNamed(before, from, to))
    .map(({ from }) => tokens[from].value)
  if (keys.length) {
    return {
      kind: 'constant',
      type: 'dictionary',
      members: keys.map(name => ({ name, kind: 'constant' })),
    }
  }
  if (parts.length === 1 && end > open + 1) return undefined
  return { kind: 'constant', type: 'array' }
}

/** Where the expression of a definition ends. */
const valueEnd = ({ tokens, lines, match }: Before, from: number) => {
  let index = from
  while (index < tokens.length) {
    const { kind, value, hash } = tokens[index]
    if (kind === 'close' || value === ';' || hash) break
    if (index > from && lines[index] !== lines[index - 1]) break
    index = (match[index] ?? index) + 1
  }
  return Math.min(index, tokens.length)
}

/**
 * The names that can be used at the cursor, but for those of the library.
 * `files` gives what another file defines.
 */
export const visibleNames = (
  before: Before,
  files: (path: string) => TypstName[] | undefined
): Names => {
  const { tokens, lines, match, open } = before
  const names: Names = new Map()

  // from the cursor back, through what is around it
  const found: { index: number; inside: boolean }[] = []
  let region = open.length - 1
  let line = before.line
  let ended = before.hash // another statement or argument
  let block = false // the body of a loop has ended
  for (let index = tokens.length - 1; index >= 0; index--) {
    if (index === open[region]) {
      region--
      line = lines[index]
      block = false
      ended = !!tokens[index].hash
      continue
    }
    const list = tokens[open[region]]?.value === '('
    if (!list && lines[index] !== line) ended = true
    if (tokens[index].kind === 'close' && match[index] !== undefined) {
      if (/[\]}]/.test(tokens[index].value)) block = true
      index = match[index]!
    } else {
      const { kind, value } = tokens[index]
      if (value === ';' || (list && value === ',')) ended = true
      if (
        (kind === 'keyword' && /^(let|import)$/.test(value)) ||
        (!ended && (value === '=>' || (value === 'for' && !block)))
      ) {
        found.push({ index, inside: !ended })
      }
    }
    line = lines[index]
    if (tokens[index].hash) ended = true
  }

  const add = (name: string, definition: Definition) =>
    names.set(name, { ...definition, name })
  const addVariables = (variables: string[]) => {
    for (const name of variables) add(name, { kind: 'constant' })
  }
  for (const { index, inside } of found.reverse()) {
    const next = tokens[index + 1]
    const end = match[index + 1]
    switch (tokens[index].value) {
      case '=>':
        addClosure(before, index, names, add)
        break
      case 'for': {
        let to = index + 1
        while (tokens[to] && tokens[to].kind !== 'keyword') to++
        if (tokens[to]?.value === 'in')
          addVariables(namesIn(before, index + 1, to))
        break
      }
      case 'import':
        if (!inside) addImport(before, index, names, add, files)
        break
      default: {
        if (next?.kind === 'open' && end !== undefined) {
          if (!inside) addVariables(namesIn(before, index + 2, end))
          break
        }
        if (next?.kind !== 'name') break
        const after = tokens[index + 2]
        const close = match[index + 2]
        if (after?.value === '(' && close !== undefined) {
          const { params, names: own } = readParams(before, index + 2, close)
          add(next.value, { kind: 'function', params })
          if (inside) addVariables(own)
        } else if (!inside) {
          const from = index + 3
          const value =
            after?.value === '='
              ? evaluate(before, from, valueEnd(before, from), names)
              : undefined
          add(next.value, value ?? { kind: 'constant' })
        }
      }
    }
  }
  return names
}

type Add = (name: string, definition: Definition) => void

const addClosure = (before: Before, arrow: number, names: Names, add: Add) => {
  const { tokens, match } = before
  const previous = tokens[arrow - 1]
  const open = match[arrow - 1]
  if (previous?.kind === 'close' && open !== undefined) {
    for (const name of readParams(before, open, arrow - 1).names) {
      add(name, { kind: 'constant' })
    }
  } else if (previous?.kind === 'name') {
    // `show heading: it => …` has the fields of a heading
    let element: Definition | undefined
    if (tokens[arrow - 2]?.value === ':') {
      const from = expressionStart(before, arrow - 2)
      if (tokens[from - 1]?.value === 'show') {
        let to = from + 1
        while (tokens[to].value === '.' && tokens[to + 1].value !== 'where') {
          to += 2
        }
        element = evaluate(before, from, to, names)
      }
    }
    add(previous.value, {
      kind: 'constant',
      ...(element?.element && {
        type: 'content',
        members: element.params?.map(({ name }) => ({
          name,
          kind: 'constant',
        })),
      }),
    })
  }
}

const addImport = (
  before: Before,
  start: number,
  names: Names,
  add: Add,
  files: (path: string) => TypstName[] | undefined
) => {
  const { tokens, lines, match } = before
  const next = tokens[start + 1]
  if (!next) return
  let index = start + 2
  let source: Definition | undefined
  let name = next.value
  if (next.kind === 'string') {
    const path = next.value.slice(1, -1)
    source = { kind: 'module', members: files(path) }
    name = /([^/:]*?)(\.typ|:[\d.]+)?$/.exec(path.slice(-250))![1]
  } else {
    while (tokens[index]?.value === '.') {
      name = tokens[index + 1]?.value
      index += 2
    }
    source = evaluate(before, start + 1, index, names)
  }
  const { value } = tokens[index] ?? {}
  if (value === 'as' && tokens[index + 1]?.kind === 'name') {
    name = tokens[index + 1].value
    index += 2
  } else if (value === ':') {
    name = ''
  }
  if (identifier.test(name)) add(name, source ?? { kind: 'module' })
  if (tokens[index]?.value !== ':') return

  index++
  const inBrackets = tokens[index]?.value === '('
  const end = inBrackets ? match[index] : undefined
  if (tokens[index]?.value === '*') {
    for (const entry of source?.members ?? []) add(entry.name, entry)
    return
  }
  // each item is `name`, `module.name` or either `as other`
  let item = source
  let own = ''
  for (; index < (end ?? tokens.length); index++) {
    const { kind, value, hash } = tokens[index]
    if (!inBrackets && (lines[index] !== lines[start] || hash)) break
    if (value === ';' || kind === 'close') break
    if (value === ',') {
      if (own) add(own, item ?? { kind: 'constant' })
      own = ''
    } else if (kind === 'name') {
      const previous = tokens[index - 1].value
      if (previous !== 'as') {
        const from = previous === '.' ? item : source
        item = from && member(from, value)
      }
      own = value
    }
  }
  if (own) add(own, item ?? { kind: 'constant' })
}

/** The call around the cursor, and which argument is typed. */
export type Argument = {
  /** The name of the function as it is written: `table.cell`. */
  name: string
  definition?: Definition
  param?: TypstParam
  /** The number of arguments without a name before this one. */
  position: number
  named: string[]
  /** Whether nothing but a name has been typed of it yet. */
  start: boolean
}

export const readArgument = (
  before: Before,
  names: Names
): Argument | undefined => {
  const { tokens, open } = before
  let end = tokens.length
  let start = true
  for (let region = open.length - 1; region >= 0; region--) {
    const from = open[region]
    if (tokens[from].value !== '(') return undefined
    const parts = partsOf(before, from, end)
    const part = parts.pop()!
    const isValue = isNamed(before, part.from, part.to)
    const isStart = part.to - part.from === (isValue ? 2 : 0)
    if (!adjacent(before, from) || tokens[from - 1].kind !== 'name') {
      // a list, which may be the value of an argument itself
      if (!isStart || isValue) return undefined
      end = from
      start = false
      continue
    }

    const callee = expressionStart(before, from)
    if (tokens[callee - 1]?.value === 'let') return undefined
    // `f.with(…)` takes the arguments of `f`
    const method = /^(with|where)$/.test(tokens[from - 1].value)
    const to = method && from - callee > 2 ? from - 2 : from
    const definition = evaluate(before, callee, to, names)
    const position = parts.filter(
      ({ from, to }) => !isNamed(before, from, to)
    ).length
    const params = definition?.params
    return {
      name: tokens
        .slice(callee, to)
        .map(({ value }) => value)
        .join(''),
      definition,
      param: isValue
        ? params?.find(({ name }) => name === tokens[part.from].value)
        : isStart
          ? params?.filter(({ positional }) => positional)[position]
          : undefined,
      position: isStart && !isValue ? position : -1,
      named: parts
        .filter(({ from, to }) => isNamed(before, from, to))
        .map(({ from }) => tokens[from].value),
      start: start && isStart && !isValue,
    }
  }
  return undefined
}
