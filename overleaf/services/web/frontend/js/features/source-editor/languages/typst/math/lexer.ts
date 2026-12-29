// The tokens of Typst math, as in crates/typst-syntax/src/lexer.rs

/** Thrown for what cannot be shown faithfully. */
export class Unsupported extends Error {}

export type CodeValue =
  | { type: 'string'; value: string }
  | { type: 'number'; value: number; unit: string }
  | { type: 'none' }
  | { type: 'bool'; value: boolean }
  | { type: 'name'; value: string }
  | { type: 'array'; value: CodeValue[] }
  | { type: 'dict'; value: Record<string, CodeValue> }
  | { type: 'call'; name: string; args: CodeValue[] }

export type Token = {
  type:
    | 'text' // a grapheme or a number
    | 'ident' // a name of two letters or more, with its fields
    | 'shorthand'
    | 'escape'
    | 'string'
    | 'primes'
    | 'root'
    | 'open'
    | 'close'
    | 'code'
    | 'end'
    | '_'
    | '^'
    | '/'
    | '&'
    | 'break'
    | ','
    | ';'
    | '!'
  text: string
  start: number
  /** White space or a comment comes before it. */
  trivia: boolean
  code?: CodeValue
}

export const shorthands: Record<string, string> = {
  '...': '…',
  '-': '−',
  '*': '∗',
  '~': '∼',
  '!=': '≠',
  ':=': '≔',
  '::=': '⩴',
  '=:': '≕',
  '<<': '≪',
  '<<<': '⋘',
  '>>': '≫',
  '>>>': '⋙',
  '<=': '≤',
  '>=': '≥',
  '->': '→',
  '-->': '⟶',
  '|->': '↦',
  '>->': '↣',
  '->>': '↠',
  '<-': '←',
  '<--': '⟵',
  '<-<': '↢',
  '<<-': '↞',
  '<->': '↔',
  '<-->': '⟷',
  '~>': '⇝',
  '~~>': '⟿',
  '<~': '⇜',
  '<~~': '⬳',
  '=>': '⇒',
  '|=>': '⤇',
  '==>': '⟹',
  '<==': '⟸',
  '<=>': '⇔',
  '<==>': '⟺',
  '[|': '⟦',
  '|]': '⟧',
  '||': '‖',
}

// the opening delimiters that group, with their closing ones
export const delimiters: Record<string, string> = {
  '(': ')',
  '[': ']',
  '{': '}',
  '⟨': '⟩',
  '⌈': '⌉',
  '⌊': '⌋',
  '⟦': '⟧',
  '⟪': '⟫',
  '⌜': '⌝',
  '⌞': '⌟',
  '⟮': '⟯',
  '⦇': '⦈',
  '⦅': '⦆',
  '⦃': '⦄',
  '❲': '❳',
  '⟬': '⟭',
  '⦋': '⦌',
  '⦍': '⦐',
  '⦏': '⦎',
  '⦑': '⦒',
  '⦉': '⦊',
  '⦓': '⦔',
  '⦕': '⦖',
  '⦗': '⦘',
  '⟅': '⟆',
  '⎰': '⎱',
  '⧘': '⧙',
  '⧚': '⧛',
  '⧼': '⧽',
}
const closers = new Set(Object.values(delimiters))

const shorthand =
  /\.\.\.|-(?:>>|>|->)|::?=|!=|<(?:==>|-->|--|-<|->|<-|<<|=>|==|~~|=|<|-|~)|>(?:->|>>|=|>)|=(?:=>|>|:)|\|(?:->|=>|\||\])|\[\||~(?:~>|>)|[*~-]/uy
const identifier =
  /\p{XID_Start}(?:(?!_)\p{XID_Continue})+(?:\.\p{XID_Start}(?:(?!_)\p{XID_Continue})*)*/uy
const number = /\p{N}+(?:\.\p{N}+)?/uy
const grapheme = /\P{M}\p{M}*/uy
const space = /\s+/y
const namedArgument = /([\p{XID_Start}_][\p{XID_Continue}-]*):(?!=|:=)/uy
const spread = /\.\.[^\s,;)$.]/y

const match = (regex: RegExp, source: string, at: number) => {
  regex.lastIndex = at
  return regex.exec(source)
}

const codeNumber = /-?(?:\d+(?:\.\d+)?)/y
const codeUnit = /pt|mm|cm|in|em|fr|deg|rad|%/y
const codeName =
  /[\p{XID_Start}_][\p{XID_Continue}-]*(?:\.[\p{XID_Start}_]+)*/uy
const maxCodeDepth = 4

export class Lexer {
  pos = 0

  constructor(readonly source: string) {}

  private skipTrivia() {
    const start = this.pos
    const { source } = this
    while (true) {
      if (match(space, source, this.pos)) {
        this.pos = space.lastIndex
      } else if (source.startsWith('//', this.pos)) {
        const end = source.indexOf('\n', this.pos)
        this.pos = end < 0 ? source.length : end
      } else if (source.startsWith('/*', this.pos)) {
        let depth = 0
        do {
          if (source.startsWith('/*', this.pos)) {
            depth++
            this.pos += 2
          } else if (source.startsWith('*/', this.pos)) {
            depth--
            this.pos += 2
          } else if (this.pos >= source.length) {
            throw new Unsupported()
          } else {
            this.pos++
          }
        } while (depth > 0)
      } else {
        return this.pos > start
      }
    }
  }

  /** `name:` at the start of an argument, or a spread argument. */
  namedArgument(): string | null {
    this.skipTrivia()
    if (match(spread, this.source, this.pos)) throw new Unsupported()
    const named = match(namedArgument, this.source, this.pos)
    if (!named) return null
    this.pos = namedArgument.lastIndex
    return named[1]
  }

  next(): Token {
    const trivia = this.skipTrivia()
    const { source } = this
    const start = this.pos
    const token = (type: Token['type'], text: string, end: number): Token => {
      this.pos = end
      return { type, text, start, trivia }
    }
    if (start >= source.length) return token('end', '', start)

    const found = match(shorthand, source, start)
    if (found) {
      const text = found[0]
      if (text === '[|') return token('open', '⟦', start + 2)
      if (text === '|]') return token('close', '⟧', start + 2)
      const char = shorthands[text]
      // the others (`<==`, `~~>`...) are all in the list
      if (char) return token('shorthand', char, start + text.length)
    }

    const char = String.fromCodePoint(source.codePointAt(start)!)
    switch (char) {
      case '\\':
        return this.backslash(start, trivia)
      case '"': {
        const value = this.string()
        return { type: 'string', text: value, start, trivia }
      }
      case '#': {
        this.pos++
        const code = this.code(0)
        if (source[this.pos] === ';') this.pos++
        return { type: 'code', text: '#', start, trivia, code }
      }
      case "'": {
        let end = start
        while (source[end] === "'") end++
        return token('primes', source.slice(start, end), end)
      }
      case '_':
      case '^':
      case '/':
      case '&':
      case ',':
      case ';':
      case '!':
        return token(char, char, start + 1)
      case '$':
        throw new Unsupported()
      case '√':
      case '∛':
      case '∜':
        return token('root', char, start + 1)
    }
    if (delimiters[char]) return token('open', char, start + char.length)
    if (closers.has(char)) return token('close', char, start + char.length)

    if (match(identifier, source, start)) {
      const end = identifier.lastIndex
      return token('ident', source.slice(start, end), end)
    }
    const regex = match(number, source, start) ? number : grapheme
    const text = match(regex, source, start)?.[0] ?? char
    return token('text', text, start + text.length)
  }

  private backslash(start: number, trivia: boolean): Token {
    const { source } = this
    const next = source[start + 1]
    if (next === undefined || /\s/.test(next)) {
      this.pos = start + 1
      return { type: 'break', text: '\\', start, trivia }
    }
    this.pos = start + 1
    return { type: 'escape', text: this.escape(), start, trivia }
  }

  // what follows a backslash
  private escape(): string {
    const { source } = this
    if (source.startsWith('u{', this.pos)) {
      const end = source.indexOf('}', this.pos)
      const hex = end < 0 ? '' : source.slice(this.pos + 2, end)
      const code = /^[0-9a-fA-F]{1,6}$/.test(hex) ? parseInt(hex, 16) : -1
      if (code < 0 || code > 0x10ffff) throw new Unsupported()
      this.pos = end + 1
      return String.fromCodePoint(code)
    }
    const char = String.fromCodePoint(source.codePointAt(this.pos) ?? 0)
    this.pos += char.length
    return char
  }

  private string(): string {
    const { source } = this
    let value = ''
    this.pos++
    while (this.pos < source.length) {
      const char = source[this.pos]
      if (char === '"') {
        this.pos++
        return value
      }
      if (char === '\\') {
        this.pos++
        const next = source[this.pos]
        if (next === 'n' || next === 'r' || next === 't') {
          value += ' '
          this.pos++
        } else if (next === 'u' || next === '\\' || next === '"') {
          value += this.escape()
        } else {
          value += '\\'
        }
      } else {
        value += char
        this.pos++
      }
    }
    throw new Unsupported()
  }

  // the simple values of code mode, all else is not shown
  private code(depth: number): CodeValue {
    const { source } = this
    if (depth > maxCodeDepth) throw new Unsupported()
    if (source[this.pos] === '"') {
      return { type: 'string', value: this.string() }
    }
    if (source[this.pos] === '(') return this.collection(depth)
    if (match(codeNumber, source, this.pos)) {
      const value = Number(source.slice(this.pos, codeNumber.lastIndex))
      this.pos = codeNumber.lastIndex
      const unit = match(codeUnit, source, this.pos)?.[0] ?? ''
      this.pos += unit.length
      return { type: 'number', value, unit }
    }
    if (!match(codeName, source, this.pos)) throw new Unsupported()
    const name = source.slice(this.pos, codeName.lastIndex)
    this.pos = codeName.lastIndex
    if (name === 'none') return { type: 'none' }
    if (name === 'true' || name === 'false') {
      return { type: 'bool', value: name === 'true' }
    }
    if (source[this.pos] === '(') {
      const args = this.collection(depth)
      if (args.type === 'dict') throw new Unsupported()
      return {
        type: 'call',
        name,
        args: args.type === 'array' ? args.value : [args],
      }
    }
    if (source[this.pos] === '[') throw new Unsupported()
    return { type: 'name', value: name }
  }

  // (a, b) is an array, (a: 1) a dictionary, (a) a value
  private collection(depth: number): CodeValue {
    const array: CodeValue[] = []
    const dict: Record<string, CodeValue> = {}
    let commas = 0
    let named = 0
    this.pos++
    while (true) {
      this.skipTrivia()
      if (this.source[this.pos] === ')') {
        this.pos++
        break
      }
      const name = this.namedArgument()
      this.skipTrivia()
      const value = this.code(depth + 1)
      if (name === null) array.push(value)
      else {
        dict[name] = value
        named++
      }
      this.skipTrivia()
      if (this.source[this.pos] === ',') {
        this.pos++
        commas++
      } else if (this.source[this.pos] !== ')') {
        throw new Unsupported()
      }
    }
    if (named) {
      if (array.length) throw new Unsupported()
      return { type: 'dict', value: dict }
    }
    if (array.length === 1 && !commas) return array[0]
    return { type: 'array', value: array }
  }
}
