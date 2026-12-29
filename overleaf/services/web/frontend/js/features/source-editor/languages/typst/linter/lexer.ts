import { Kind, KEYWORDS } from './kinds'

/** A token, or a part of the tree: only as much as errors need. */
export type SyntaxNode = {
  kind: Kind
  from: number
  to: number
  /** The message and the hints of an error. */
  message?: string
  hints?: string[]
  /** The children that are errors or have errors in them. */
  erroneous?: SyntaxNode[]
}

export type Mode = 'markup' | 'math' | 'code'

const NEWLINE = /[\n\v\f\r\u0085\u2028\u2029]/u
const LOW_SURROGATE = /[\udc00-\udfff]/
const LINE = /[^\n\v\f\r\u0085\u2028\u2029]*/uy
const BLANK = /\p{White_Space}/uy
const BLANKS = /\p{White_Space}*/uy
const MARKUP_BLANK = /[ \t\n\v\f\r\u0085\u2028\u2029]/uy
const MARKUP_BLANKS = /[ \t\n\v\f\r\u0085\u2028\u2029]*/uy
const ID_START = /[\p{XID_Start}_]/uy
const ID_CONTINUE = /[\p{XID_Continue}_-]/uy
const ID_REST = /[\p{XID_Continue}_-]*/uy
const LABEL_CONTINUE = /[\p{XID_Continue}_\-:.]/uy
const LABEL_REST = /[\p{XID_Continue}_\-:.]*/uy
const MATH_ID_START = /\p{XID_Start}/uy
const MATH_ID_CONTINUE = /(?!_)\p{XID_Continue}/uy
const MATH_ID_REST = /(?:(?!_)\p{XID_Continue})*/uy
const DIGIT = /\d/y
const DIGITS = /\d*/y
const ALPHANUMERICS = /[0-9A-Za-z]*/y
const SUFFIX = /[0-9A-Za-z%]*/y
const SUFFIX_BEFORE_0_14 = /%|[0-9A-Za-z]*/y
const NUMERIC = /\p{N}/uy
const NUMERICS = /\p{N}*/uy
const FRACTION = /\.\p{N}+/uy
const ALPHANUMERIC = /[\p{Alphabetic}\p{N}]/uy
const GRAPHEME_REST = /[\p{M}\u200d]*/uy
const SINGLE_GRAPHEME = /^.[\p{M}\u200d]*$/u
const HANGUL = /\p{Script=Hangul}/u
const HAN_OR_KANA = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u
const TEXT =
  /[^ \t\n\v\f\r\\/[\]~\-.'"*_:h`$<>@#\p{White_Space}]*/uy
const LINK_CHAR = /[0-9A-Za-z!#$%&*+,\-./:;=?@_~']+/y
const LINK_END = /[!,.:;?']/
const MARKUP_SHORTHAND = /\.\.\.|---|--|-\?/y
const MATH_SHORTHAND =
  /->>|->|-->|:=|::=|!=|\.\.\.|<==>|<-->|<--|<-<|<->|<<-|<<<|<=>|<==|<~~|<=|<<|<-|<~|>->|>>>|==>|=>|=:|>=|>>|\|->|\|=>|\|\||~~>|~>|[*\-~]/y

// The characters of class Opening and Closing in the MathClass of Unicode, with
// the few that Typst adds
const MATH_OPENING = new Set('([{⌈⌊⌜⌞⎰❲⟅⟦⟨⟪⟬⟮⦃⦅⦇⦉⦋⦍⦏⦑⦓⦕⦗⧘⧚⧼')
const MATH_CLOSING = new Set(')]}⌉⌋⌝⌟⎱❳⟆⟧⟩⟫⟭⟯⦄⦆⦈⦊⦌⦎⦐⦒⦔⦖⦘⧙⧛⧽')

const MATH_PUNCTUATION = new Map([
  ['.', Kind.Dot],
  [',', Kind.Comma],
  [';', Kind.Semicolon],
  ['#', Kind.Hash],
  ['_', Kind.Underscore],
  ['$', Kind.Dollar],
  ['/', Kind.Slash],
  ['^', Kind.Hat],
  ['&', Kind.MathAlignPoint],
  ['√', Kind.Root],
  ['∛', Kind.Root],
  ['∜', Kind.Root],
  ['!', Kind.Bang],
  ['(', Kind.LeftParen],
  [')', Kind.RightParen],
])

const CODE_PUNCTUATION = new Map([
  ['==', Kind.EqEq],
  ['!=', Kind.ExclEq],
  ['<=', Kind.LtEq],
  ['>=', Kind.GtEq],
  ['+=', Kind.PlusEq],
  ['-=', Kind.HyphEq],
  ['\u2212=', Kind.HyphEq],
  ['*=', Kind.StarEq],
  ['/=', Kind.SlashEq],
  ['..', Kind.Dots],
  ['=>', Kind.Arrow],
  ['{', Kind.LeftBrace],
  ['}', Kind.RightBrace],
  ['[', Kind.LeftBracket],
  [']', Kind.RightBracket],
  ['(', Kind.LeftParen],
  [')', Kind.RightParen],
  ['$', Kind.Dollar],
  [',', Kind.Comma],
  [';', Kind.Semicolon],
  [':', Kind.Colon],
  ['.', Kind.Dot],
  ['+', Kind.Plus],
  ['-', Kind.Minus],
  ['\u2212', Kind.Minus],
  ['*', Kind.Star],
  ['/', Kind.Slash],
  ['=', Kind.Eq],
  ['<', Kind.Lt],
  ['>', Kind.Gt],
])

const UNITS = new Set(['pt', 'mm', 'cm', 'in', 'deg', 'rad', 'em', 'fr', '%'])

const INT_MAX = 2n ** 63n - 1n
const UNSIGNED_MAX = 2n ** 64n - 1n

/** The Lexer of typst-syntax/src/lexer.rs. */
export class Lexer {
  mode: Mode = 'markup'
  /** Where the last token ends and the next one starts. */
  cursor = 0
  /** Whether the last token has a newline in it. */
  newline = false

  private message?: string
  private hints: string[] = []
  private lastColumn = { index: 0, column: 0 }

  constructor(
    private text: string,
    /** The minor version of Typst to read the text as. */
    private version: number
  ) {}

  next(): SyntaxNode {
    const from = this.cursor
    this.newline = false
    this.message = undefined
    this.hints = []
    const kind = this.token(from)
    const node: SyntaxNode = { kind, from, to: this.cursor }
    if (kind === Kind.Error) {
      node.message = this.message
      node.hints = this.hints
    }
    return node
  }

  /** The number of characters between the newline before `index` and `index`. */
  column(index: number) {
    const { text, lastColumn } = this
    let column = 0
    for (let i = index; i > 0 && !NEWLINE.test(text[i - 1]); i--) {
      // a long line can hold many list items
      if (i === lastColumn.index) {
        column += lastColumn.column
        break
      }
      if (!LOW_SURROGATE.test(text[i - 1])) column++
    }
    this.lastColumn = { index, column }
    return column
  }

  /** The name of an argument in a call in math, when there is one at `start`. */
  mathNamedArg(start: number): SyntaxNode | undefined {
    const { cursor } = this
    this.cursor = start
    if (this.eat(ID_START)) {
      this.eat(ID_REST)
      const { text, cursor: to } = this
      if (
        text[to] === ':' &&
        !text.startsWith(':=', to) &&
        !text.startsWith('::=', to)
      ) {
        if (text.slice(start, to) !== '_') {
          return { kind: Kind.Ident, from: start, to }
        }
        return {
          kind: Kind.Error,
          from: start,
          to,
          message: 'expected identifier, found underscore',
        }
      }
    }
    this.cursor = cursor
  }

  /** The dots of a spread argument in a call in math, if they are at `start`. */
  mathSpreadArg(start: number): SyntaxNode | undefined {
    const { cursor } = this
    this.cursor = start
    if (this.eatString('..')) {
      if (!this.spaceOrEnd() && !'.,;)$'.includes(this.text[this.cursor])) {
        return { kind: Kind.Dots, from: start, to: this.cursor }
      }
    }
    this.cursor = cursor
  }

  private at(pattern: RegExp) {
    pattern.lastIndex = this.cursor
    return pattern.test(this.text)
  }

  /** Eat what the sticky `pattern` matches, which can be nothing. */
  private eat(pattern: RegExp) {
    pattern.lastIndex = this.cursor
    if (!pattern.test(this.text)) return false
    this.cursor = pattern.lastIndex
    return true
  }

  private eatString(string: string) {
    if (!this.text.startsWith(string, this.cursor)) return false
    this.cursor += string.length
    return true
  }

  private error(message: string, ...hints: string[]) {
    this.message = message
    this.hints = hints
    return Kind.Error
  }

  private token(start: number): Kind {
    const { text, mode } = this
    if (start >= text.length) return Kind.End

    if (this.eat(mode === 'markup' ? MARKUP_BLANK : BLANK)) {
      return this.whitespace(start)
    }

    const c = String.fromCodePoint(text.codePointAt(start)!)
    this.cursor += c.length

    if (c === '#' && start === 0 && this.eatString('!')) {
      this.eat(LINE)
      return Kind.Shebang
    }
    if (c === '/' && this.eatString('/')) {
      this.eat(LINE)
      return Kind.LineComment
    }
    if (c === '/' && this.eatString('*')) return this.blockComment()
    if (c === '*' && this.eatString('/')) {
      return this.error(
        'unexpected end of block comment',
        'consider escaping the `*` with a backslash or opening the block comment with `/*`'
      )
    }
    if (c === '`' && mode !== 'math') return this.raw()
    if (mode === 'markup') return this.markup(start, c)
    if (mode === 'math') return this.math(start, c)
    return this.code(start, c)
  }

  private whitespace(start: number): Kind {
    this.eat(this.mode === 'markup' ? MARKUP_BLANKS : BLANKS)
    let newlines = 0
    for (let i = start; i < this.cursor && newlines < 2; i++) {
      if (NEWLINE.test(this.text[i])) {
        newlines++
        if (this.text.startsWith('\r\n', i)) i++
      }
    }
    this.newline = newlines > 0
    return this.mode === 'markup' && newlines >= 2 ? Kind.Parbreak : Kind.Space
  }

  private blockComment(): Kind {
    const { text } = this
    let depth = 1
    while (this.cursor < text.length) {
      if (this.eatString('*/')) {
        depth--
        if (depth === 0) break
      } else if (this.eatString('/*')) {
        depth++
      } else if (this.version <= 10 && this.eatString('//')) {
        this.eat(LINE)
      } else {
        this.cursor++
      }
    }
    return Kind.BlockComment
  }

  private raw(): Kind {
    const { text } = this
    let backticks = 1
    while (this.eatString('`')) backticks++
    if (backticks === 2) return Kind.Raw

    let found = 0
    while (found < backticks) {
      if (this.cursor >= text.length) return this.error('unclosed raw text')
      found = text[this.cursor++] === '`' ? found + 1 : 0
    }
    return Kind.Raw
  }

  private markup(start: number, c: string): Kind {
    switch (c) {
      case '\\':
        return this.backslash()
      case 'h':
        if (this.eatString('ttp://') || this.eatString('ttps://')) {
          return this.link()
        }
        break
      case '<':
        if (this.at(ID_CONTINUE)) return this.label()
        break
      case '@':
        if (this.at(ID_CONTINUE)) return this.refMarker()
        break
      case '.':
      case '-':
        this.cursor = start
        if (this.eat(MARKUP_SHORTHAND)) return Kind.Shorthand
        this.cursor = start + 1
        if (c === '.') break
        if (this.at(NUMERIC)) return Kind.Shorthand
        if (this.spaceOrEnd()) return Kind.ListMarker
        break
      case '*':
        if (!this.inWord()) return Kind.Star
        break
      case '_':
        if (!this.inWord()) return Kind.Underscore
        break
      case '#':
        return Kind.Hash
      case '[':
        return Kind.LeftBracket
      case ']':
        return Kind.RightBracket
      case "'":
      case '"':
        return Kind.SmartQuote
      case '$':
        return Kind.Dollar
      case '~':
        return Kind.Shorthand
      case ':':
        return Kind.Colon
      case '=':
        while (this.eatString('='));
        if (this.spaceOrEnd()) return Kind.HeadingMarker
        break
      case '+':
        if (this.spaceOrEnd()) return Kind.EnumMarker
        break
      case '/':
        if (this.spaceOrEnd()) return Kind.TermMarker
        break
      default:
        if (c >= '0' && c <= '9') return this.numbering(start)
    }
    return this.plainText()
  }

  private backslash(): Kind {
    if (this.eatString('u{')) {
      const start = this.cursor
      this.eat(ALPHANUMERICS)
      const hex = this.text.slice(start, this.cursor)
      if (!this.eatString('}')) {
        return this.error('unclosed Unicode escape sequence')
      }
      if (unicodeEscape(hex) === undefined) {
        return this.error(`invalid Unicode codepoint: ${hex}`)
      }
      return Kind.Escape
    }

    if (this.cursor >= this.text.length || this.at(BLANK)) {
      return Kind.Linebreak
    }
    this.cursor += String.fromCodePoint(
      this.text.codePointAt(this.cursor)!
    ).length
    return Kind.Escape
  }

  private link(): Kind {
    const { text } = this
    const start = this.cursor
    const brackets: string[] = []
    for (;;) {
      if (this.eat(LINK_CHAR)) continue
      const c = text[this.cursor]
      if (c === '[' || c === '(') {
        brackets.push(c)
      } else if (c === ']' || c === ')') {
        if (brackets.pop() !== (c === ']' ? '[' : '(')) break
      } else {
        break
      }
      this.cursor++
    }

    // the last characters are likely a part of the text
    while (this.cursor > start && LINK_END.test(text[this.cursor - 1])) {
      this.cursor--
    }

    if (brackets.length > 0) {
      return this.error(
        'automatic links cannot contain unbalanced brackets, use the `link` function instead'
      )
    }
    return Kind.Link
  }

  private numbering(start: number): Kind {
    this.eat(DIGITS)
    const digits = this.text.slice(start, this.cursor)
    if (
      this.eatString('.') &&
      this.spaceOrEnd() &&
      parseInteger(digits, 10, UNSIGNED_MAX) !== undefined
    ) {
      return Kind.EnumMarker
    }
    return this.plainText()
  }

  private refMarker(): Kind {
    this.eat(LABEL_REST)
    while ('.:'.includes(this.text[this.cursor - 1])) this.cursor--
    return Kind.RefMarker
  }

  private label(): Kind {
    this.eat(LABEL_REST)
    if (!this.eatString('>')) return this.error('unclosed label')
    return Kind.Label
  }

  private plainText(): Kind {
    const { text } = this
    for (;;) {
      this.eat(TEXT)

      // go on when the next character would become text anyway
      const start = this.cursor
      this.cursor++
      const c = text[start]
      const isText =
        (c === ' ' && this.at(ALPHANUMERIC)) ||
        (c === '/' && text[start + 1] !== '/' && text[start + 1] !== '*') ||
        (c === '-' && text[start + 1] !== '-' && text[start + 1] !== '?') ||
        (c === '.' && !text.startsWith('..', start + 1)) ||
        (c === 'h' &&
          !text.startsWith('ttp://', start + 1) &&
          !text.startsWith('ttps://', start + 1)) ||
        (c === '@' && !this.at(LABEL_CONTINUE))
      if (!isText) {
        this.cursor = start
        return Kind.Text
      }
    }
  }

  /** Whether the star or underscore before the cursor is within a word. */
  private inWord() {
    const { text, cursor, version } = this
    const wordy = (c: string | undefined) =>
      c !== undefined &&
      /[\p{Alphabetic}\p{N}]/u.test(c) &&
      (version <= 10 || !HANGUL.test(c)) &&
      (version <= 9 || !HAN_OR_KANA.test(c))
    const before = text.slice(Math.max(0, cursor - 3), cursor - 1)
    const after = text.codePointAt(cursor)
    return (
      wordy([...before].pop()) &&
      wordy(after === undefined ? undefined : String.fromCodePoint(after))
    )
  }

  private spaceOrEnd() {
    const { text, cursor } = this
    return (
      cursor >= text.length ||
      this.at(BLANK) ||
      text.startsWith('//', cursor) ||
      text.startsWith('/*', cursor)
    )
  }

  private math(start: number, c: string): Kind {
    if (c === '\\') return this.backslash()
    if (c === '"') return this.string()

    this.cursor = start
    if (this.eat(MATH_SHORTHAND)) return Kind.MathShorthand
    this.cursor = start + c.length

    if (c === "'") {
      while (this.eatString("'"));
      return Kind.MathPrimes
    }
    const punctuation = MATH_PUNCTUATION.get(c)
    if (punctuation) return punctuation
    if (c === '[' && this.eatString('|')) return Kind.LeftBrace
    if (c === '|' && this.eatString(']')) return Kind.RightBrace
    if (MATH_OPENING.has(c)) return Kind.LeftBrace
    if (MATH_CLOSING.has(c)) return Kind.RightBrace

    this.cursor = start
    if (this.eat(MATH_ID_START) && this.at(MATH_ID_CONTINUE)) {
      this.eat(MATH_ID_REST)
      // one letter with its accents is no identifier
      if (SINGLE_GRAPHEME.test(this.text.slice(start, this.cursor))) {
        return Kind.MathText
      }
      let kind = Kind.MathIdent
      while (this.text[this.cursor] === '.') {
        this.cursor++
        if (!this.eat(MATH_ID_START)) {
          this.cursor--
          break
        }
        this.eat(MATH_ID_REST)
        kind = Kind.MathFieldAccess
      }
      return kind
    }
    this.cursor = start + c.length

    if (/\p{N}/u.test(c)) {
      this.eat(NUMERICS)
      this.eat(FRACTION)
    } else {
      this.eat(GRAPHEME_REST)
    }
    return Kind.MathText
  }

  private code(start: number, c: string): Kind {
    if (c === '<' && this.at(ID_CONTINUE)) return this.label()
    if ((c >= '0' && c <= '9') || (c === '.' && this.at(DIGIT))) {
      return this.number(start, c)
    }
    if (c === '"') return this.string()

    const pair = CODE_PUNCTUATION.get(c + this.text[this.cursor])
    if (pair) {
      this.cursor++
      return pair
    }
    const punctuation = CODE_PUNCTUATION.get(c)
    if (punctuation) return punctuation

    this.cursor = start
    if (this.eat(ID_START)) return this.ident(start)
    this.cursor = start + c.length
    return this.invalidCharacter(start, c)
  }

  private invalidCharacter(start: number, c: string): Kind {
    const message = `the character \`${c}\` is not valid in code`
    if (this.text[start - 1] === '#') {
      return this.error(
        message,
        'the preceding hash is causing this to parse in code mode',
        'try escaping the preceding hash: `\\#`'
      )
    }
    if (c === '#') {
      return this.error(
        message,
        'you are already in code mode',
        'try removing the `#`'
      )
    }
    if (c === '&' && this.eatString('&')) {
      return this.error(
        '`&&` is not valid in code',
        'in Typst, `and` is used for logical AND'
      )
    }
    if (c === '|' && this.eatString('|')) {
      return this.error(
        '`||` is not valid in code',
        'in Typst, `or` is used for logical OR'
      )
    }
    if (c === '!') {
      return this.error(
        message,
        'in Typst, `not` is used for negation',
        'or did you mean to write `!=` for not-equal?'
      )
    }
    if (c === '~' && this.eatString('=')) {
      return this.error(
        '`~=` is not valid in code',
        'in Typst, `!=` is used for not-equal'
      )
    }
    return this.error(message)
  }

  private ident(start: number): Kind {
    const { text } = this
    this.eat(ID_REST)
    const ident = text.slice(start, this.cursor)
    const before = text[start - 1]
    if (
      (before !== '.' && before !== '@') ||
      text.slice(Math.max(0, start - 2), start) === '..'
    ) {
      const keyword = KEYWORDS.get(ident)
      if (keyword && (keyword !== Kind.Context || this.version > 10)) {
        return keyword
      }
    }
    return ident === '_' ? Kind.Underscore : Kind.Ident
  }

  private number(start: number, first: string): Kind {
    const { text, version } = this
    let base = 10
    if (first === '0') {
      if (this.eatString('b')) base = 2
      else if (this.eatString('o')) base = 8
      else if (this.eatString('x')) base = 16
    }
    this.eat(base === 16 ? ALPHANUMERICS : DIGITS)

    if (base === 10) {
      if (first !== '.' && text[this.cursor] === '.') {
        // not the dots of a spread or the dot of a method call
        this.cursor++
        if (text[this.cursor] === '.' || this.at(ID_START)) this.cursor--
        else this.eat(DIGITS)
      }
      if (
        !text.startsWith('em', this.cursor) &&
        (this.eatString('e') || this.eatString('E'))
      ) {
        if (!this.eatString('+')) this.eatString('-')
        this.eat(DIGITS)
      }
    }

    const number = text.slice(start, this.cursor)
    const suffixStart = this.cursor
    this.eat(version <= 13 ? SUFFIX_BEFORE_0_14 : SUFFIX)
    const suffix = text.slice(suffixStart, this.cursor)
    let suffixError =
      suffix && !UNITS.has(suffix) ? `invalid number suffix: \`${suffix}\`` : ''

    let isFloat = false
    let numberError = ''
    if (base === 10) {
      isFloat =
        /[.eE]/.test(number) || parseInteger(number, 10, INT_MAX) === undefined
      if (/[eE][+-]?$/.test(number.slice(-2))) {
        numberError = `invalid floating point number: \`${number}\``
      }
    } else {
      const name = { 2: 'binary', 8: 'octal', 16: 'hexadecimal' }[base]
      const value = parseInteger(number.slice(2), base, INT_MAX)
      if (number.length === 2) {
        numberError = `expected a${base === 8 ? 'n' : ''} ${name} number`
      } else if (value === undefined) {
        numberError = `invalid ${name} number: \`${number}\``
      } else if (suffix && (suffixError || version > 12)) {
        suffixError ||= `try using a decimal number: \`${value}${suffix}\``
        numberError = `${name} numbers cannot have a suffix`
      }
    }

    if (numberError && suffixError) return this.error(numberError, suffixError)
    if (numberError || suffixError) return this.error(numberError || suffixError)
    if (suffix) return Kind.Numeric
    return isFloat ? Kind.Float : Kind.Int
  }

  private string(): Kind {
    const { text } = this
    while (this.cursor < text.length) {
      const c = text[this.cursor++]
      if (c === '"') return Kind.Str
      if (c === '\\') this.cursor++
    }
    this.cursor = text.length
    return this.error('unclosed string')
  }
}

const parseInteger = (digits: string, base: number, max: bigint) => {
  const prefix = { 2: '0b', 8: '0o', 10: '', 16: '0x' }[base]
  const significant = digits.replace(/^0+(?=.)/, '')
  if (!digits || significant.length > 64) return
  try {
    const value = BigInt(prefix + significant)
    return value <= max ? value : undefined
  } catch {
    // a digit that the base does not have
  }
}

const unicodeEscape = (hex: string) => {
  const code = /^[0-9A-Fa-f]+$/.test(hex) ? parseInt(hex, 16) : NaN
  if (code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff)) {
    return String.fromCodePoint(code)
  }
}

/** The value of a string literal, given with its quotes. */
export const stringValue = (literal: string) =>
  literal
    .slice(1, -1)
    .replace(/\\(?:u\{([0-9A-Za-z]*)\}|([\\"nrt]))/g, (match, hex, escaped) => {
      if (hex !== undefined) return unicodeEscape(hex) ?? match
      return { n: '\n', r: '\r', t: '\t' }[escaped as string] ?? escaped
    })
