import {
  type IndentContext,
  StreamLanguage,
  StreamParser,
  StringStream,
  type TreeIndentContext,
} from '@codemirror/language'

// A small highlighter for Typst. It only has to tell markup, code, math, raw
// text and comments apart, not to parse the language

type Frame = {
  type:
    | 'markup' // the document, or a [content block]
    | 'code' // {block} or (arguments)
    | 'line' // #let, #set, #if...: code up to the end of the line
    | 'chain' // after #name: (arguments), [content] and .field may follow
    | 'comment'
    | 'raw'
    | 'math'
    | 'string'
  close?: string
  depth?: number // nested comments
  strong?: boolean
  emphasis?: boolean
  block?: boolean // #if, #for...: ends with its last block
  done?: boolean
  indent?: number // of the line that opened the bracket
  bracket?: string // the style of the opening [, for the closing one
}

export type TypstState = {
  stack: Frame[]
  heading: boolean
  atStart: boolean // only white space so far on this line
  indent: number // of this line
  first: boolean // no line has been read yet
}

const statements = /^(let|set|show|import|include|if|for|while|return|context)$/
const blockStatements = /^(if|for|while|context)$/
const keywords =
  /^(let|set|show|import|include|if|else|for|while|return|break|continue|context|in|not|and|or|as|none|auto|true|false)$/

const number =
  /^(0x[\da-fA-F]+|0o[0-7]+|0b[01]+|(\d+(\.\d+)?|\.\d+)([eE][+-]?\d+)?(pt|mm|cm|in|em|fr|deg|rad|%)?)/
const identifier = /^[\p{L}_][\p{L}\p{N}_-]*/u
const label = /^<[\p{L}\p{N}_\-.:]+>/u
const reference = /^@[\p{L}\p{N}_\-.:]*[\p{L}\p{N}_-]/u
const link = /^https?:\/\/(?:[^\s\])<>"]*[^\s\])<>".,;:!?'])?/
const word = /[\p{L}\p{N}]/u

const top = (state: TypstState) => state.stack[state.stack.length - 1]

// a statement or a #name does not go on to the next line
const endLine = (state: TypstState) => {
  while (top(state).type === 'line' || top(state).type === 'chain') {
    state.stack.pop()
  }
  state.heading = false
}

const close = (state: TypstState, char: string) => {
  state.stack.pop()
  if (top(state).block && (char === ']' || char === '}')) {
    top(state).done = true
  }
}

const bracketFrame = (
  state: TypstState,
  type: 'code' | 'markup',
  close: string
): Frame => ({ type, close, indent: state.indent })

const readComment = (stream: StringStream, state: TypstState) => {
  if (stream.match('//')) {
    stream.skipToEnd()
    return 'comment'
  }
  if (stream.match('/*')) {
    state.stack.push({ type: 'comment', depth: 1 })
    return 'comment'
  }
  return null
}

const readRaw = (stream: StringStream, state: TypstState) => {
  // two backticks are empty raw text
  if (stream.match(/^``(?!`)/)) return 'string'
  const fence = stream.match(/^`+/) as RegExpMatchArray | null
  if (!fence) return null
  state.stack.push({ type: 'raw', close: fence[0] })
  return 'string'
}

// after `#`: a keyword, a name or a block
const readHash = (stream: StringStream, state: TypstState) => {
  stream.next()
  const name = stream.match(identifier) as RegExpMatchArray | null
  if (name) {
    if (statements.test(name[0])) {
      state.stack.push({
        type: 'line',
        block: blockStatements.test(name[0]),
      })
      return 'keyword'
    }
    if (keywords.test(name[0])) return 'keyword'
    state.stack.push({ type: 'chain' })
    return 'tagName'
  }
  if (stream.eat('{')) {
    state.stack.push(bracketFrame(state, 'code', '}'))
    return 'brace'
  }
  if (stream.eat('(')) {
    state.stack.push({ type: 'chain' }, bracketFrame(state, 'code', ')'))
    return 'paren'
  }
  if (stream.eat('[')) {
    state.stack.push({ type: 'chain' }, bracketFrame(state, 'markup', ']'))
    return 'squareBracket'
  }
  if (stream.eat('"')) {
    state.stack.push({ type: 'string' })
    return 'string'
  }
  return null
}

const readMarkup = (stream: StringStream, state: TypstState) => {
  const frame = top(state)
  const styled = (style?: string) =>
    [
      state.heading && 'heading',
      style,
      frame.strong && 'strong',
      frame.emphasis && 'emphasis',
    ]
      .filter(Boolean)
      .join(' ') || null

  if (stream.eatSpace()) return styled()
  if (state.atStart) {
    if (stream.match(/^=+(?=\s|$)/)) {
      state.heading = true
      return 'heading'
    }
    if (stream.match(/^([-+/]|\d+\.)(?=\s)/)) return 'keyword'
  }
  if (stream.match(link)) return styled('link url')

  const other = readComment(stream, state) ?? readRaw(stream, state)
  if (other) return other

  const char = stream.peek() as string
  if (char === '#') return readHash(stream, state)
  if (char === '$') {
    stream.next()
    state.stack.push({ type: 'math' })
    return 'string'
  }
  if (stream.match(/^\\(u\{[0-9a-fA-F]*\}|.)?/)) return styled('literal')
  if (stream.match(label) || stream.match(reference)) {
    return styled('attributeValue')
  }
  if (char === '*' || char === '_') {
    const inWord =
      word.test(stream.string.charAt(stream.pos - 1)) &&
      word.test(stream.string.charAt(stream.pos + 1))
    stream.next()
    if (inWord) return styled()
    const key = char === '*' ? 'strong' : 'emphasis'
    if (frame[key]) {
      const style = styled()
      frame[key] = false
      return style
    }
    frame[key] = true
    return styled()
  }
  // the two brackets need the same style to be matched
  if (char === '[') {
    stream.next()
    const bracket = styled('squareBracket')!
    state.stack.push({ ...bracketFrame(state, 'markup', ']'), bracket })
    return bracket
  }
  if (char === ']' && state.stack.length > 1) {
    stream.next()
    close(state, char)
    return frame.bracket ?? 'squareBracket'
  }
  // whole words, so that a link is only found at the start of one
  if (!stream.match(/^[\p{L}\p{N}]+/u)) stream.next()
  return styled()
}

const readCode = (stream: StringStream, state: TypstState) => {
  if (stream.eatSpace()) return null

  const other = readComment(stream, state) ?? readRaw(stream, state)
  if (other) return other

  if (stream.eat('"')) {
    state.stack.push({ type: 'string' })
    return 'string'
  }
  if (stream.eat('$')) {
    state.stack.push({ type: 'math' })
    return 'string'
  }
  if (stream.eat('{')) {
    state.stack.push(bracketFrame(state, 'code', '}'))
    return 'brace'
  }
  if (stream.eat('(')) {
    state.stack.push(bracketFrame(state, 'code', ')'))
    return 'paren'
  }
  if (stream.eat('[')) {
    state.stack.push(bracketFrame(state, 'markup', ']'))
    return 'squareBracket'
  }
  const closing = stream.eat(/[\])}]/)
  if (closing) {
    if (top(state).close === closing) close(state, closing)
    return closing === ']'
      ? 'squareBracket'
      : closing === '}'
        ? 'brace'
        : 'paren'
  }
  if (stream.eat(';')) {
    if (top(state).type === 'line') state.stack.pop()
    return 'punctuation'
  }
  if (stream.match(label)) return 'attributeValue'
  if (stream.match(number)) return 'number'
  const name = stream.match(identifier) as RegExpMatchArray | null
  if (name) {
    if (keywords.test(name[0])) return 'keyword'
    return /^[([]/.test(stream.string.slice(stream.pos))
      ? 'tagName'
      : 'variableName'
  }
  if (stream.match(/^(=>|==|!=|<=|>=|\+=|-=|\*=|\/=|\.\.|[+\-*/=<>.])/)) {
    return 'operator'
  }
  stream.next()
  return null
}

const readToken = (stream: StringStream, state: TypstState): string | null => {
  // every turn either reads something or leaves a frame
  while (true) {
    const frame = top(state)
    switch (frame.type) {
      case 'comment':
        if (stream.match('*/')) {
          if (--frame.depth! === 0) state.stack.pop()
        } else if (stream.match('/*')) {
          frame.depth!++
        } else if (!stream.match(/^[^*/]+/)) {
          stream.next()
        }
        return 'comment'

      case 'raw':
        if (stream.match(frame.close!)) {
          state.stack.pop()
        } else {
          const end = stream.string.indexOf(frame.close!, stream.pos)
          stream.pos = end < 0 ? stream.string.length : end
        }
        return 'string'

      case 'string':
        if (stream.eat('"')) {
          state.stack.pop()
        } else if (!stream.match(/^(\\.|[^"\\])+/)) {
          stream.next()
        }
        return 'string'

      case 'math': {
        const comment = readComment(stream, state)
        if (comment) return comment
        if (stream.peek() === '#') return readHash(stream, state)
        if (stream.eat('$')) {
          state.stack.pop()
        } else if (stream.eat('"')) {
          state.stack.push({ type: 'string' })
        } else if (!stream.match(/^\\.|^[^\\$"#/]+/)) {
          stream.next()
        }
        return 'string'
      }

      case 'chain':
        if (stream.eat('(')) {
          state.stack.push(bracketFrame(state, 'code', ')'))
          return 'paren'
        }
        if (stream.eat('[')) {
          state.stack.push(bracketFrame(state, 'markup', ']'))
          return 'squareBracket'
        }
        if (stream.match(/^\.[\p{L}_][\p{L}\p{N}_-]*/u)) return 'tagName'
        state.stack.pop()
        break

      case 'line':
        // `]` and the like belong to what is around the statement
        if (
          /^[\])}]/.test(stream.string.slice(stream.pos)) ||
          (frame.done && !stream.match(/^(\s*(else\b|$)|\.[\p{L}_])/u, false))
        ) {
          state.stack.pop()
          break
        }
        if (!stream.match(/^\s+/, false)) frame.done = false
        return readCode(stream, state)

      case 'code':
        return readCode(stream, state)

      default:
        return readMarkup(stream, state)
    }
  }
}

const token = (stream: StringStream, state: TypstState) => {
  if (stream.sol()) {
    endLine(state)
    state.atStart = true
    // read once, so that a line of many brackets stays fast
    state.indent = stream.indentation()
    const shebang = state.first && stream.match(/^#!/)
    state.first = false
    if (shebang) {
      stream.skipToEnd()
      return 'comment'
    }
  }
  const style = readToken(stream, state)
  if (state.atStart && /\S/.test(stream.current())) state.atStart = false
  return style
}

// one unit more than the line with the open bracket. In [content], lines that
// are indented further, as in lists, stay where they are
const indent = (
  { stack }: TypstState,
  textAfter: string,
  context: IndentContext
) => {
  let index = stack.length - 1
  while (stack[index].type === 'line' || stack[index].type === 'chain') index--
  const { type, close, indent } = stack[index]
  // null keeps the indentation: top level text, raw text, strings, comments
  if (index === 0 || (type !== 'code' && type !== 'markup')) return null
  if (textAfter.startsWith(close!)) return indent!
  const inner = indent! + context.unit
  if (type === 'code') return inner
  const { simulatedBreak } = context
  const current =
    simulatedBreak === null
      ? context.lineIndent((context as TreeIndentContext).pos)
      : context.lineIndent(simulatedBreak, -1)
  return Math.max(inner, current)
}

export const typstParser: StreamParser<TypstState> = {
  name: 'typst',
  startState: () => ({
    stack: [{ type: 'markup' }],
    heading: false,
    atStart: true,
    indent: 0,
    first: true,
  }),
  copyState: state => ({
    stack: state.stack.map(frame => ({ ...frame })),
    heading: state.heading,
    atStart: state.atStart,
    indent: state.indent,
    first: state.first,
  }),
  token,
  indent,
  // a paragraph break ends statements, bold and italic
  blankLine: state => {
    endLine(state)
    state.first = false
    const frame = top(state)
    frame.strong = frame.emphasis = false
  },
  languageData: {
    commentTokens: { line: '//', block: { open: '/*', close: '*/' } },
    indentOnInput: /^\s*[\])}]$/,
  },
}

export const TypstLanguage = StreamLanguage.define(typstParser)
