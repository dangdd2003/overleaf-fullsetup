import {
  ATOMIC_CODE_EXPR,
  BINARY_OP,
  CODE_EXPR,
  isKeyword,
  isTerminator,
  isTrivia,
  ITEM,
  Kind,
  MATH_EXPR,
  PATTERN,
  PATTERN_ITEM,
  PATTERN_LEAF,
  STMT,
  UNARY_OP,
} from './kinds'
import { Lexer, Mode, stringValue, SyntaxNode } from './lexer'

/** A syntax error, with the words of Typst. */
export type TypstSyntaxError = {
  from: number
  to: number
  message: string
  hints: string[]
}

/**
 * The versions of Typst (0.x) that read some text in a different way, the newest
 * first. A project can use any of them and the editor does not know which one.
 */
const VERSIONS = [15, 13, 12, 10, 9]

/**
 * The syntax errors in `text` that all offered versions of Typst report. Where
 * only some of them do, the text can be right for the version of the project.
 */
export function findSyntaxErrors(text: string): TypstSyntaxError[] {
  let errors = parse(text, VERSIONS[0])
  for (const version of VERSIONS.slice(1)) {
    if (errors.length === 0) break
    const places = new Set(parse(text, version).map(error => error.from))
    errors = errors.filter(error => places.has(error.from))
  }
  return errors
}

const MAX_DEPTH = 256
const TOO_DEEP = 'maximum parsing depth exceeded'

function parse(text: string, version: number): TypstSyntaxError[] {
  const errors: TypstSyntaxError[] = []
  const pending = new Parser(text, version).parse().reverse()
  while (pending.length > 0) {
    const { from, to, message, hints = [], erroneous = [] } = pending.pop()!
    // versions before 0.15 have no limit
    if (message && message !== TOO_DEEP) {
      errors.push({ from, to, message, hints })
    }
    for (let i = erroneous.length - 1; i >= 0; i--) pending.push(erroneous[i])
  }
  return errors
}

/**
 * How to go on at a newline: `stop` ends the expression, `contextual` goes on
 * for `else` and a dot, `parbreak` ends at a blank line, and a number ends at
 * text that does not start after that column.
 */
type AtNewline = 'continue' | 'stop' | 'contextual' | 'parbreak' | number

type Newline = { column: number | undefined; parbreak: boolean }

type Token = {
  /** The kind of the node, or `End` at a newline that ends the expression. */
  kind: Kind
  node: SyntaxNode
  /** The number of blanks and comments before the token. */
  trivia: number
  newline?: Newline
  /** Where the token before this one ends. */
  prevEnd: number
}

type State = { cursor: number; mode: Mode; token: Token }

type Seen = Set<string>

const NONE: ReadonlySet<Kind> = new Set()
const ONLY_END = new Set([Kind.End])
const STRONG_END = new Set([Kind.Star, Kind.RightBracket, Kind.End])
const EMPH_END = new Set([Kind.Underscore, Kind.RightBracket, Kind.End])
const HEADING_END = new Set([Kind.Label, Kind.RightBracket, Kind.End])
const TERM_END = new Set([Kind.Colon, Kind.RightBracket, Kind.End])
const CONTENT_END = new Set([Kind.RightBracket, Kind.End])
const EQUATION_END = new Set([Kind.Dollar, Kind.End])
const MATH_ARGS_END = new Set([Kind.End, Kind.Dollar, Kind.RightParen])
const MATH_ARG_END = new Set([...MATH_ARGS_END, Kind.Comma, Kind.Semicolon])
const MATH_OPENING = new Set([Kind.LeftBrace, Kind.LeftParen])
const MATH_CLOSING = new Set([Kind.RightBrace, Kind.RightParen])
const DELIMITED_END = new Set([...EQUATION_END, ...MATH_CLOSING])
const CODE_BLOCK_END = new Set([
  Kind.RightBrace,
  Kind.RightBracket,
  Kind.RightParen,
  Kind.End,
])
const OPENING = new Set([Kind.LeftBracket, Kind.LeftBrace, Kind.LeftParen])
const CLOSING = new Set([Kind.RightBracket, Kind.RightBrace, Kind.RightParen])

const PLACEHOLDER = 'expected expression, found underscore'

const MATH_FUNC_PREC = 2
const MATH_ROOT_PREC = 2

/** The operators of math: what they make, their precedence and right side. */
const mathOperator = (kind: Kind, trivia: boolean) => {
  switch (kind) {
    case Kind.Slash:
      return { wrapper: Kind.MathFrac, rightPrecedence: 2, precedence: 1 }
    case Kind.Underscore:
    case Kind.Hat:
      return { wrapper: Kind.MathAttach, rightPrecedence: 2, precedence: 2 }
    case Kind.MathPrimes:
      if (trivia) return
      return { wrapper: Kind.MathAttach, precedence: 2 }
    case Kind.Bang:
      if (trivia) return
      return { wrapper: Kind.Math, precedence: 3 }
  }
}

/**
 * The parser of typst-syntax/src/parser.rs of Typst 0.15.1, function by
 * function, so that a new release can be compared with it. It keeps the kinds
 * and the errors of the tree, not the tree itself. `version` turns on what older
 * versions accept and this one does not.
 */
class Parser {
  private lexer: Lexer
  private atNewline: AtNewline = 'continue'
  private nodes: SyntaxNode[] = []
  private token: Token
  private depth = 0
  private memo = new Map<number, { nodes: SyntaxNode[]; state: State }>()

  constructor(
    private text: string,
    private version: number
  ) {
    this.lexer = new Lexer(text, version)
    this.token = this.lex()
  }

  parse() {
    this.markupExprs(true, ONLY_END)
    return this.nodes.filter(isErroneous)
  }

  // Markup

  private markup(
    atStart: boolean,
    wrapTrivia: boolean,
    stop: ReadonlySet<Kind>
  ) {
    const m = wrapTrivia ? this.beforeTrivia() : this.marker()
    this.markupExprs(atStart, stop)
    if (wrapTrivia) this.flushTrivia()
    this.wrap(m, Kind.Markup)
  }

  private markupExprs(atStart: boolean, stop: ReadonlySet<Kind>) {
    if (this.isTooDeep(stop)) return
    atStart ||= this.hadNewline()
    let nesting = 0
    while (
      !this.atSet(stop) ||
      (nesting > 0 && this.at(Kind.RightBracket))
    ) {
      nesting = this.markupExpr(atStart, nesting)
      atStart = this.hadNewline()
    }
  }

  /** Returns the number of open brackets that are plain text. */
  private markupExpr(atStart: boolean, nesting: number) {
    if (this.isTooDeep()) return nesting
    this.depth++
    switch (this.token.kind) {
      case Kind.LeftBracket:
        nesting++
        this.eat()
        break
      case Kind.RightBracket:
        if (nesting > 0) {
          nesting--
          this.eat()
        } else if (this.version <= 12) {
          this.eat()
        } else {
          this.unexpected()
          this.hint('try using a backslash escape: \\]')
        }
        break
      case Kind.Shebang:
      case Kind.Text:
      case Kind.Linebreak:
      case Kind.Escape:
      case Kind.Shorthand:
      case Kind.SmartQuote:
      case Kind.Link:
      case Kind.Label:
      case Kind.Raw:
      case Kind.Colon:
        this.eat()
        break
      case Kind.Hash:
        this.embeddedCodeExpr()
        break
      case Kind.Star:
        this.emphasized(STRONG_END, Kind.Star, Kind.Strong)
        break
      case Kind.Underscore:
        this.emphasized(EMPH_END, Kind.Underscore, Kind.Emph)
        break
      case Kind.HeadingMarker:
        if (atStart) this.heading()
        else this.eat()
        break
      case Kind.ListMarker:
        if (atStart) this.item(Kind.ListItem)
        else this.eat()
        break
      case Kind.EnumMarker:
        if (atStart) this.item(Kind.EnumItem)
        else this.eat()
        break
      case Kind.TermMarker:
        if (atStart) this.termItem()
        else this.eat()
        break
      case Kind.RefMarker:
        this.reference()
        break
      case Kind.Dollar:
        this.equation()
        break
      default:
        this.unexpected()
    }
    this.depth--
    return nesting
  }

  /** `*Strong*` and `_Emphasized_` */
  private emphasized(stop: ReadonlySet<Kind>, delimiter: Kind, kind: Kind) {
    this.withNewlines('parbreak', () => {
      const m = this.marker()
      this.eat()
      this.markup(false, true, stop)
      this.expectClosingDelimiter(m, delimiter)
      this.wrap(m, kind)
    })
  }

  private heading() {
    this.withNewlines('stop', () => {
      const m = this.marker()
      this.eat()
      this.markup(false, false, HEADING_END)
      this.wrap(m, Kind.Heading)
    })
  }

  /** `- ...`, `+ ...` and `1. ...` */
  private item(kind: Kind) {
    this.withNewlines(this.currentColumn(), () => {
      const m = this.marker()
      this.eat()
      // an item can start with a marker since 0.13
      this.markup(this.version > 12, false, CONTENT_END)
      this.wrap(m, kind)
    })
  }

  private termItem() {
    this.withNewlines(this.currentColumn(), () => {
      const m = this.marker()
      this.withNewlines('stop', () => {
        this.eat()
        this.markup(false, false, TERM_END)
      })
      this.expect(Kind.Colon)
      this.markup(this.version > 12, false, CONTENT_END)
      this.wrap(m, Kind.TermItem)
    })
  }

  private reference() {
    const m = this.marker()
    this.eat()
    if (this.directlyAt(Kind.LeftBracket)) this.contentBlock()
    this.wrap(m, Kind.Ref)
  }

  // Math

  private equation() {
    const m = this.marker()
    this.withModes('math', 'continue', () => {
      this.eat()
      this.mathExprs(EQUATION_END)
      this.expectClosingDelimiter(m, Kind.Dollar)
    })
    this.wrap(m, Kind.Equation)
  }

  /** Returns the number of expressions. */
  private mathExprs(stop: ReadonlySet<Kind>) {
    if (this.isTooDeep(stop)) return 1
    let count = 0
    while (!this.atSet(stop)) {
      if (this.atSet(MATH_EXPR)) this.mathExpr(0, NONE)
      else this.unexpected()
      count++
    }
    return count
  }

  /**
   * An expression with operators of at least the given precedence. It leaves out
   * what only gives the tree its form: that `a(b)/c` has `a(b)` as numerator.
   */
  private mathExpr(minPrecedence: number, stop: ReadonlySet<Kind>) {
    if (this.isTooDeep()) return
    this.depth++
    const m = this.marker()
    let continuable = false
    const { kind } = this.token
    switch (kind) {
      case Kind.Hash:
        this.embeddedCodeExpr()
        break
      case Kind.MathIdent:
      case Kind.MathFieldAccess:
        continuable = true
        this.eat()
        if (MATH_FUNC_PREC >= minPrecedence && this.directlyAt(Kind.LeftParen)) {
          this.mathArgs()
          this.wrap(m, Kind.MathCall)
          continuable = false
        }
        break
      case Kind.LeftBrace:
      case Kind.LeftParen:
        this.mathDelimited()
        break
      case Kind.MathText:
        continuable = /^\p{Alphabetic}+$/u.test(this.currentText())
        this.eat()
        break
      case Kind.MathPrimes:
      case Kind.Escape:
      case Kind.Str:
        continuable = true
        this.eat()
        break
      case Kind.Root:
        this.eat()
        this.mathExpr(MATH_ROOT_PREC, NONE)
        this.wrap(m, Kind.MathRoot)
        break
      default:
        if (MATH_EXPR.has(kind)) this.eat()
        else this.expected('expression')
    }

    // a call without a function: `a(b)`
    if (
      continuable &&
      MATH_FUNC_PREC >= minPrecedence &&
      !this.hadTrivia() &&
      this.atSet(MATH_OPENING)
    ) {
      this.mathDelimited()
      this.wrap(m, Kind.Math)
    }

    while (!this.atSet(stop)) {
      const operatorKind = this.token.kind
      const operator = mathOperator(operatorKind, this.hadTrivia())
      if (!operator || operator.precedence < minPrecedence) break
      const { wrapper, precedence, rightPrecedence } = operator

      // `_` and `^` can follow each other in one attachment
      let chain = NONE
      if (wrapper === Kind.MathAttach) {
        chain = without(new Set([Kind.Hat, Kind.Underscore]), operatorKind)
      }

      this.eat()
      if (rightPrecedence) this.mathExpr(rightPrecedence, chain)

      if (operatorKind !== Kind.MathPrimes || !this.atSet(stop)) {
        while (this.atSet(chain)) {
          chain = without(chain, this.token.kind)
          this.eat()
          this.mathExpr(precedence, chain)
        }
      }
      this.wrap(m, wrapper)
    }
    this.depth--
  }

  private mathDelimited() {
    const m = this.marker()
    this.eat()
    this.mathExprs(DELIMITED_END)
    if (this.atSet(MATH_CLOSING)) {
      this.eat()
      this.wrap(m, Kind.MathDelimited)
    } else {
      this.wrap(m, Kind.Math)
    }
  }

  private mathArgs() {
    const m = this.marker()
    this.eat()
    const seen: Seen = new Set()
    while (!this.atSet(MATH_ARGS_END)) {
      this.mathArg(seen)
      if (this.at(Kind.Semicolon) || this.at(Kind.Comma)) this.eat()
      else if (!this.atSet(MATH_ARGS_END)) this.expected('comma or semicolon')
    }
    this.expectClosingDelimiter(m, Kind.RightParen)
    this.wrap(m, Kind.MathArgs)
  }

  private mathArg(seen: Seen) {
    const m = this.marker()
    const start = this.token.node.from
    let kind: Kind | undefined
    const spread = this.lexer.mathSpreadArg(start)
    let named = spread ? undefined : this.lexer.mathNamedArg(start)
    // the name was a token of math up to 0.12, which has no underscore or hyphen
    if (this.version <= 12 && named?.to !== this.token.node.to) named = undefined
    if (spread) {
      kind = Kind.Spread
      this.token.node = spread
      this.eat()
    } else if (named) {
      kind = Kind.Named
      this.token.node = named
      const text = this.currentText()
      this.eat()
      this.eat()
      if (seen.has(text) && this.version > 12) {
        this.convertToError(m, `duplicate argument: ${text}`)
      }
      seen.add(text)
    }

    const value = this.marker()
    const count = this.mathExprs(MATH_ARG_END)
    if (count === 0 && kind === Kind.Named && this.version > 12) {
      this.expected('expression')
    }
    if (count !== 1) this.wrap(value, Kind.Math)
    if (kind) this.wrap(m, kind)
  }

  // Code

  private codeExprs(stop: ReadonlySet<Kind>) {
    if (this.isTooDeep(stop)) return
    while (!this.atSet(stop)) {
      this.withNewlines('contextual', () => {
        if (!this.atSet(CODE_EXPR)) {
          this.unexpected()
          return
        }
        this.codeExpr()
        if (!this.atSet(stop) && !this.eatIf(Kind.Semicolon)) {
          this.expected('semicolon or line break')
          if (this.at(Kind.Label)) {
            this.hint('labels can only be applied in markup mode')
            this.hint('try wrapping your code in a markup block (`[ ]`)')
          }
        }
      })
    }
  }

  /** Code after a hash in markup or math. */
  private embeddedCodeExpr() {
    this.withModes('code', 'stop', () => {
      this.eat()
      if (this.hadTrivia() || this.at(Kind.End)) {
        this.expected('expression')
        return
      }

      const isStatement =
        this.atSet(STMT) && (this.version > 9 || !this.at(Kind.Return))
      this.codeExpr(true)

      const semicolon =
        (isStatement || this.directlyAt(Kind.Semicolon)) &&
        this.eatIf(Kind.Semicolon)
      if (
        isStatement &&
        !semicolon &&
        !this.at(Kind.End) &&
        !this.at(Kind.RightBracket)
      ) {
        this.expected('semicolon or line break')
      }
    })
  }

  /**
   * An expression with operators of at least the given precedence. `nested`
   * tells that it is an item of a list in parentheses.
   */
  private codeExpr(atomic = false, minPrecedence = 0, nested = false) {
    if (this.isTooDeep()) return
    this.depth++
    const m = this.marker()
    if (!this.atSet(UNARY_OP)) {
      this.codePrimary(atomic, nested)
    } else if (atomic) {
      this.unexpected()
      this.hint(
        'to use a unary operator here, wrap the entire expression in parentheses'
      )
    } else {
      const precedence = this.at(Kind.Not) ? 4 : 7
      this.eat()
      this.codeExpr(atomic, precedence)
      this.wrap(m, Kind.Unary)
    }

    for (;;) {
      if (
        this.directlyAt(Kind.LeftParen) ||
        this.directlyAt(Kind.LeftBracket)
      ) {
        this.args()
        this.wrap(m, Kind.FuncCall)
        continue
      }

      if (atomic && !this.atField()) break

      if (this.eatIf(Kind.Dot)) {
        this.expect(Kind.Ident)
        this.wrap(m, Kind.FieldAccess)
        continue
      }

      let operator = BINARY_OP.get(this.token.kind)
      if (!operator && minPrecedence <= 4 && this.eatIf(Kind.Not)) {
        if (!this.at(Kind.In)) {
          this.expected('keyword `in`')
          break
        }
        operator = BINARY_OP.get(Kind.In)
      }
      if (!operator || operator.precedence < minPrecedence) break
      this.eat()
      this.codeExpr(false, operator.precedence + (operator.right ? 0 : 1))
      this.wrap(m, Kind.Binary)
    }
    this.depth--
  }

  /** Whether a dot and a name follow with nothing between them. */
  private atField() {
    if (!this.directlyAt(Kind.Dot)) return false
    const { cursor } = this.lexer
    const { kind } = this.lexer.next()
    this.lexer.cursor = cursor
    return kind === Kind.Ident
  }

  private codePrimary(atomic: boolean, nested: boolean) {
    const m = this.marker()
    const { kind } = this.token
    switch (kind) {
      case Kind.Ident:
        this.eat()
        if (!atomic && this.at(Kind.Arrow)) this.closureBody(m)
        break
      case Kind.LeftBrace:
        this.codeBlock()
        break
      case Kind.LeftBracket:
        this.contentBlock()
        break
      case Kind.LeftParen:
        this.exprWithParen(atomic, nested && this.version <= 10)
        break
      case Kind.Dollar:
        this.equation()
        break
      case Kind.Let:
        this.letBinding()
        break
      case Kind.Set:
        this.setRule()
        break
      case Kind.Show:
        this.showRule()
        break
      case Kind.Context:
        this.eat()
        this.codeExpr(atomic)
        this.wrap(m, Kind.Contextual)
        break
      case Kind.If:
        this.conditional()
        break
      case Kind.While:
        this.eat()
        this.codeExpr()
        this.block()
        this.wrap(m, Kind.WhileLoop)
        break
      case Kind.For:
        this.forLoop()
        break
      case Kind.Import:
        this.moduleImport()
        break
      case Kind.Include:
        this.eat()
        this.codeExpr()
        this.wrap(m, Kind.ModuleInclude)
        break
      case Kind.Break:
        this.eat()
        this.wrap(m, Kind.LoopBreak)
        break
      case Kind.Continue:
        this.eat()
        this.wrap(m, Kind.LoopContinue)
        break
      case Kind.Return:
        this.eat()
        if (this.atSet(CODE_EXPR)) this.codeExpr()
        this.wrap(m, Kind.FuncReturn)
        break
      case Kind.Raw:
      case Kind.None:
      case Kind.Auto:
      case Kind.Int:
      case Kind.Float:
      case Kind.Bool:
      case Kind.Numeric:
      case Kind.Str:
      case Kind.Label:
        this.eat()
        break
      default:
        if (kind === Kind.Underscore && !atomic) {
          this.eat()
          if (this.at(Kind.Arrow)) {
            this.closureBody(m)
          } else if (this.eatIf(Kind.Eq)) {
            this.codeExpr()
            this.wrap(m, Kind.DestructAssignment)
          } else {
            this.expectedInstead(m, 'expression')
          }
        } else if (atomic) {
          this.unexpected()
        } else {
          this.expected('expression')
        }
    }
  }

  private closureBody(m: number) {
    this.wrap(m, Kind.Params)
    this.eat()
    this.codeExpr()
    this.wrap(m, Kind.Closure)
  }

  private block() {
    if (this.at(Kind.LeftBracket)) this.contentBlock()
    else if (this.at(Kind.LeftBrace)) this.codeBlock()
    else this.expected('block')
  }

  private codeBlock() {
    const m = this.marker()
    this.withModes('code', 'continue', () => {
      this.eat()
      this.codeExprs(CODE_BLOCK_END)
      this.expectClosingDelimiter(m, Kind.RightBrace)
    })
    this.wrap(m, Kind.CodeBlock)
  }

  private contentBlock() {
    const m = this.marker()
    this.withModes('markup', 'continue', () => {
      this.eat()
      this.markup(true, true, CONTENT_END)
      this.expectClosingDelimiter(m, Kind.RightBracket)
    })
    this.wrap(m, Kind.ContentBlock)
  }

  private letBinding() {
    const m = this.marker()
    this.eat()

    const m2 = this.marker()
    let closure = false
    let needsValue = false
    if (this.eatIf(Kind.Ident)) {
      if (this.directlyAt(Kind.LeftParen)) {
        this.params()
        closure = needsValue = true
      }
    } else {
      this.pattern(false, new Set(), 'binding', false)
      needsValue = true
      if (this.version <= 10) {
        const kind = this.nodes[m2]?.kind
        if (kind === Kind.Underscore) needsValue = false
        if (kind === Kind.Parenthesized) {
          needsValue = closure = this.directlyAt(Kind.LeftParen)
          if (closure) this.params()
        }
      }
    }

    if (needsValue ? this.expect(Kind.Eq) : this.eatIf(Kind.Eq)) {
      this.codeExpr()
    }
    if (closure) this.wrap(m2, Kind.Closure)
    this.wrap(m, Kind.LetBinding)
  }

  private setRule() {
    const m = this.marker()
    this.eat()

    const m2 = this.marker()
    this.expect(Kind.Ident)
    while (this.eatIf(Kind.Dot)) {
      this.expect(Kind.Ident)
      this.wrap(m2, Kind.FieldAccess)
    }

    this.args()
    if (this.eatIf(Kind.If)) this.codeExpr()
    this.wrap(m, Kind.SetRule)
  }

  private showRule() {
    const m = this.marker()
    this.eat()
    const m2 = this.beforeTrivia()
    if (!this.at(Kind.Colon)) this.codeExpr()
    if (this.eatIf(Kind.Colon)) this.codeExpr()
    else this.expectedAt(m2, 'colon')
    this.wrap(m, Kind.ShowRule)
  }

  private conditional() {
    const m = this.marker()
    // a loop, as the number of `else if` has no limit
    do {
      this.eat()
      this.codeExpr()
      this.block()
      if (!this.eatIf(Kind.Else)) break
      if (!this.at(Kind.If)) {
        this.block()
        break
      }
    } while (this.at(Kind.If))
    this.wrap(m, Kind.Conditional)
  }

  private forLoop() {
    const m = this.marker()
    this.eat()

    const seen: Seen = new Set()
    this.pattern(false, seen, 'binding', false)
    if (this.at(Kind.Comma)) {
      const comma = this.marker()
      this.eat()
      this.convertToError(comma, 'unexpected comma', [
        'destructuring patterns must be wrapped in parentheses',
      ])
      if (this.atSet(PATTERN)) this.pattern(false, seen)
    }

    this.expect(Kind.In)
    this.codeExpr()
    this.block()
    this.wrap(m, Kind.ForLoop)
  }

  private moduleImport() {
    const m = this.marker()
    this.eat()
    this.codeExpr()
    if (this.eatIf(Kind.As)) this.expect(Kind.Ident)

    if (this.eatIf(Kind.Colon)) {
      if (this.at(Kind.LeftParen)) {
        this.withNewlines('continue', () => {
          const m2 = this.marker()
          this.eat()
          this.importItems()
          this.expectClosingDelimiter(m2, Kind.RightParen)
        })
      } else if (!this.eatIf(Kind.Star)) {
        this.importItems()
      }
    }
    this.wrap(m, Kind.ModuleImport)
  }

  private importItems() {
    const m = this.marker()
    while (!isTerminator(this.token.kind)) {
      const item = this.marker()
      if (!this.eatIf(Kind.Ident)) this.unexpected()
      while (this.eatIf(Kind.Dot)) this.expect(Kind.Ident)
      this.wrap(item, Kind.ImportItemPath)
      if (this.eatIf(Kind.As)) {
        this.expect(Kind.Ident)
        this.wrap(item, Kind.RenamedImportItem)
      }
      if (!isTerminator(this.token.kind)) this.expect(Kind.Comma)
    }
    this.wrap(m, Kind.ImportItems)
  }

  private exprWithParen(atomic: boolean, lenient: boolean) {
    if (atomic) {
      this.parenthesizedOrArrayOrDict(lenient)
      return
    }

    // What starts with a paren is read as an expression first. When `=>` or `=`
    // follows, it was a list of parameters or a pattern, and is read again. The
    // result of that is kept, as nested ones would take exponential time
    const key = this.token.node.from * 2 + (lenient ? 1 : 0)
    const known = this.memo.get(key)
    if (known) {
      for (const node of known.nodes) this.nodes.push(node)
      this.restore(known.state)
      return
    }
    const length = this.nodes.length
    const state = this.state()

    const kind = this.parenthesizedOrArrayOrDict(lenient)
    if (this.at(Kind.Arrow)) {
      this.restore(state, length)
      const m = this.marker()
      this.params()
      if (!this.expect(Kind.Arrow)) return
      this.codeExpr()
      this.wrap(m, Kind.Closure)
    } else if (this.at(Kind.Eq) && kind !== Kind.Parenthesized) {
      this.restore(state, length)
      const m = this.marker()
      this.pattern(true, new Set())
      if (!this.expect(Kind.Eq)) return
      this.codeExpr()
      this.wrap(m, Kind.DestructAssignment)
    } else {
      return
    }
    this.memo.set(key, {
      nodes: this.nodes.slice(length),
      state: this.state(),
    })
  }

  /**
   * Up to 0.10 a list within a list was `lenient`: a pattern could have all that
   * an array or a dictionary has, and the other way round.
   */
  private parenthesizedOrArrayOrDict(lenient: boolean) {
    const seen: Seen = new Set()
    let count = 0
    let justParens = true
    let kind: Kind.Array | Kind.Dict | undefined

    const item = () => {
      const m = this.marker()
      if (this.eatIf(Kind.Dots)) {
        this.spreadValue()
        this.wrap(m, Kind.Spread)
        justParens = false
        return
      }

      this.codeExpr(false, 0, true)
      if (lenient && this.nodes[m].message === PLACEHOLDER) {
        this.nodes[m].kind = Kind.Underscore
        this.nodes[m].message = undefined
      }
      if (this.eatIf(Kind.Colon)) {
        this.namedValue()
        const { kind: keyKind, from, to } = this.nodes[m]
        const text = this.text.slice(from, to)
        if (keyKind === Kind.Ident || keyKind === Kind.Str) {
          const key = keyKind === Kind.Str ? stringValue(text) : text
          if (seen.has(key) && !lenient) {
            this.convertToError(m, `duplicate key: ${key}`)
          }
          seen.add(key)
        }
        this.wrap(m, keyKind === Kind.Ident ? Kind.Named : Kind.Keyed)
        justParens = false
        if (kind !== Kind.Array) kind = Kind.Dict
        else if (!lenient) this.expectedInstead(m, 'expression')
      } else if (kind === Kind.Dict) {
        if (!lenient) this.expectedInstead(m, 'named or keyed pair')
      } else {
        kind = Kind.Array
      }
    }

    const m = this.marker()
    this.withNewlines('continue', () => {
      this.eat()
      if (this.eatIf(Kind.Colon)) {
        kind = Kind.Dict
        lenient ||= this.version <= 10
      }
      while (!isTerminator(this.token.kind)) {
        if (!this.atSet(ITEM)) {
          this.unexpected()
          continue
        }
        item()
        count++
        if (!isTerminator(this.token.kind) && this.expect(Kind.Comma)) {
          justParens = false
        }
      }
      this.expectClosingDelimiter(m, Kind.RightParen)
    })

    const result: Kind =
      justParens && count === 1 ? Kind.Parenthesized : (kind ?? Kind.Array)
    this.wrap(m, result)
    return result
  }

  private args() {
    const atArgs = () => this.at(Kind.LeftParen) || this.at(Kind.LeftBracket)
    // blanks before the arguments are an error since 0.13
    if (!atArgs() || (this.hadTrivia() && this.version > 12)) {
      this.expected('argument list')
      if (atArgs()) {
        this.hint('there may not be any spaces before the argument list')
      }
    }

    const m = this.marker()
    if (this.at(Kind.LeftParen)) {
      this.withNewlines('continue', () => {
        this.eat()
        const seen: Seen = new Set()
        while (!isTerminator(this.token.kind)) {
          if (!this.atSet(ITEM)) {
            this.unexpected()
            continue
          }
          this.arg(seen)
          if (!isTerminator(this.token.kind)) this.expect(Kind.Comma)
        }
        this.expectClosingDelimiter(m, Kind.RightParen)
      })
    }
    while (this.directlyAt(Kind.LeftBracket)) this.contentBlock()
    this.wrap(m, Kind.Args)
  }

  private arg(seen: Seen) {
    const m = this.marker()
    if (this.eatIf(Kind.Dots)) {
      this.spreadValue()
      this.wrap(m, Kind.Spread)
      return
    }

    const text = this.currentText()
    this.codeExpr(false, 0, true)
    if (this.eatIf(Kind.Colon)) {
      if (this.nodes[m].kind !== Kind.Ident) {
        this.expectedInstead(m, 'identifier')
      } else {
        if (seen.has(text)) {
          this.convertToError(m, `duplicate argument: ${text}`)
        }
        seen.add(text)
      }
      this.namedValue()
      this.wrap(m, Kind.Named)
    }
  }

  /** What follows the dots of a spread: up to 0.10 this could be nothing. */
  private spreadValue() {
    const atEnd = this.at(Kind.Comma) || this.at(Kind.RightParen)
    if (this.version > 10 || !atEnd) this.codeExpr()
  }

  /** What follows a name and a colon: up to 0.10 this could be `_`. */
  private namedValue() {
    if (this.version > 10 || !this.eatIf(Kind.Underscore)) this.codeExpr()
  }

  private params() {
    const m = this.marker()
    this.withNewlines('continue', () => {
      this.eat()
      const seen: Seen = new Set()
      let sink = false
      while (!isTerminator(this.token.kind)) {
        if (!this.atSet(PATTERN_ITEM)) {
          this.unexpected()
          continue
        }
        sink = this.param(seen, sink)
        if (!isTerminator(this.token.kind)) this.expect(Kind.Comma)
      }
      this.expectClosingDelimiter(m, Kind.RightParen)
    })
    this.wrap(m, Kind.Params)
  }

  /** Returns whether there was a sink, which `sink` tells of the ones before. */
  private param(seen: Seen, sink: boolean) {
    const m = this.marker()
    if (this.eatIf(Kind.Dots)) {
      if (this.atSet(PATTERN_LEAF)) this.patternLeaf(false, seen, 'parameter')
      this.wrap(m, Kind.Spread)
      if (sink) this.convertToError(m, 'only one argument sink is allowed')
      return true
    }

    this.pattern(false, seen, 'parameter')
    if (this.eatIf(Kind.Colon)) {
      if (this.nodes[m].kind !== Kind.Ident) {
        this.expectedInstead(m, 'identifier')
      }
      this.namedValue()
      this.wrap(m, Kind.Named)
    }
    return sink
  }

  private pattern(
    reassignment: boolean,
    seen: Seen,
    duplicate = 'binding',
    nested = true
  ) {
    if (this.isTooDeep()) return
    this.depth++
    if (this.at(Kind.Underscore)) {
      this.eat()
    } else if (this.at(Kind.LeftParen)) {
      if (nested && this.version <= 10) this.parenthesizedOrArrayOrDict(true)
      else this.destructuringOrParenthesized(reassignment, seen)
    } else {
      this.patternLeaf(reassignment, seen, duplicate)
    }
    this.depth--
  }

  private destructuringOrParenthesized(reassignment: boolean, seen: Seen) {
    let sink = false
    let count = 0
    let justParens = true

    const item = () => {
      const m = this.marker()
      if (this.eatIf(Kind.Dots)) {
        if (this.atSet(PATTERN_LEAF)) this.patternLeaf(reassignment, seen)
        this.wrap(m, Kind.Spread)
        if (sink) {
          this.convertToError(m, 'only one destructuring sink is allowed')
        }
        sink = true
        return
      }

      const length = this.nodes.length
      const state = this.state()
      if (!(this.eatIf(Kind.Ident) && this.at(Kind.Colon))) {
        this.restore(state, length)
        this.pattern(reassignment, seen)
      }

      if (this.eatIf(Kind.Colon)) {
        if (this.nodes[m].kind !== Kind.Ident) {
          this.expectedInstead(m, 'identifier')
        }
        this.pattern(reassignment, seen)
        this.wrap(m, Kind.Named)
        justParens = false
      }
    }

    const m = this.marker()
    this.withNewlines('continue', () => {
      this.eat()
      while (!isTerminator(this.token.kind)) {
        if (!this.atSet(PATTERN_ITEM)) {
          this.unexpected()
          continue
        }
        item()
        count++
        if (!isTerminator(this.token.kind) && this.expect(Kind.Comma)) {
          justParens = false
        }
      }
      this.expectClosingDelimiter(m, Kind.RightParen)
    })
    this.wrap(
      m,
      justParens && count === 1 && !sink
        ? Kind.Parenthesized
        : Kind.Destructuring
    )
  }

  private patternLeaf(
    reassignment: boolean,
    seen: Seen,
    duplicate = 'binding'
  ) {
    const m = this.marker()
    if (isKeyword(this.token.kind)) {
      this.eat()
      this.expectedInstead(m, 'pattern')
      return
    }
    if (!this.atSet(PATTERN_LEAF)) {
      this.expected('pattern')
      return
    }

    const text = this.currentText()
    // the whole expression is the error, not each of its parts
    this.codeExpr(true)
    if (reassignment) return
    if (this.nodes[m].kind !== Kind.Ident) {
      this.expectedInstead(m, 'pattern')
      return
    }
    if (seen.has(text)) this.convertToError(m, `duplicate ${duplicate}: ${text}`)
    seen.add(text)
  }

  // The current token

  private at(kind: Kind) {
    return this.token.kind === kind
  }

  private atSet(set: ReadonlySet<Kind>) {
    return set.has(this.token.kind)
  }

  /** At `kind`, with no blanks or comments before it. */
  private directlyAt(kind: Kind) {
    return this.token.kind === kind && !this.hadTrivia()
  }

  private hadTrivia() {
    return this.token.trivia > 0
  }

  private hadNewline() {
    return this.token.newline !== undefined
  }

  private currentColumn() {
    const { newline, node } = this.token
    return newline?.column ?? this.lexer.column(node.from)
  }

  private currentText() {
    const { from, to } = this.token.node
    return this.text.slice(from, to)
  }

  // Building the nodes. A marker is the index of a node

  private marker() {
    return this.nodes.length
  }

  private beforeTrivia() {
    return this.nodes.length - this.token.trivia
  }

  private eat() {
    this.nodes.push(this.token.node)
    this.token = this.lex()
  }

  private eatIf(kind: Kind) {
    if (!this.at(kind)) return false
    this.eat()
    return true
  }

  /** Makes the blanks before the token part of the next `wrap`. */
  private flushTrivia() {
    this.token.trivia = 0
    this.token.prevEnd = this.token.node.from
  }

  /** Puts the nodes from `m` to the current token into one. */
  private wrap(m: number, kind: Kind) {
    const end = this.beforeTrivia()
    const start = Math.min(m, end)
    const at = start === end ? this.endOf(start) : this.nodes[start].from
    const node: SyntaxNode = {
      kind,
      from: at,
      to: start === end ? at : this.nodes[end - 1].to,
    }
    const erroneous = this.nodes.slice(start, end).filter(isErroneous)
    if (erroneous.length > 0) node.erroneous = erroneous
    this.nodes.splice(start, end - start, node)
  }

  /** Where the text of the nodes before `m` ends. */
  private endOf(m: number) {
    return m > 0 ? this.nodes[m - 1].to : 0
  }

  /** Reads within another mode. The token after it is read again. */
  private withModes(mode: Mode, atNewline: AtNewline, read: () => void) {
    const previous = this.lexer.mode
    this.lexer.mode = mode
    this.withNewlines(atNewline, read)
    if (mode !== previous) {
      this.lexer.mode = previous
      this.lexer.cursor = this.token.prevEnd
      this.nodes.length -= this.token.trivia
      this.token = this.lex()
    }
  }

  private withNewlines(atNewline: AtNewline, read: () => void) {
    const previous = this.atNewline
    this.atNewline = atNewline
    read()
    this.atNewline = previous
    const { newline, node } = this.token
    if (newline && atNewline !== previous) {
      this.token.kind = this.stopsAt(newline, node.kind) ? Kind.End : node.kind
    }
  }

  private stopsAt({ column, parbreak }: Newline, kind: Kind) {
    switch (this.atNewline) {
      case 'continue':
        return false
      case 'stop':
        return true
      case 'contextual':
        return kind !== Kind.Else && kind !== Kind.Dot
      case 'parbreak':
        return parbreak
      default:
        return column !== undefined && column <= this.atNewline
    }
  }

  private lex(): Token {
    const { lexer } = this
    const prevEnd = lexer.cursor
    let trivia = 0
    let hadNewline = false
    let parbreak = false
    let node = lexer.next()
    while (isTrivia(node.kind)) {
      hadNewline ||= lexer.newline
      parbreak ||= node.kind === Kind.Parbreak
      trivia++
      this.nodes.push(node)
      node = lexer.next()
    }

    const token: Token = { kind: node.kind, node, trivia, prevEnd }
    if (hadNewline) {
      const column =
        lexer.mode === 'markup' ? lexer.column(node.from) : undefined
      token.newline = { column, parbreak }
      if (this.stopsAt(token.newline, node.kind)) token.kind = Kind.End
    }
    return token
  }

  private state(): State {
    const { cursor, mode } = this.lexer
    return { cursor, mode, token: { ...this.token } }
  }

  private restore({ cursor, mode, token }: State, length?: number) {
    if (length !== undefined) this.nodes.length = length
    this.lexer.cursor = cursor
    this.lexer.mode = mode
    this.token = { ...token }
  }

  // Errors

  private expect(kind: Kind) {
    if (this.eatIf(kind)) return true
    if (kind === Kind.Ident && isKeyword(this.token.kind)) {
      this.trimErrors()
      const m = this.marker()
      this.eat()
      this.expectedInstead(m, kind)
    } else {
      this.expected(kind)
    }
    return false
  }

  private expectClosingDelimiter(open: number, kind: Kind) {
    if (!this.eatIf(kind)) this.convertToError(open, 'unclosed delimiter')
  }

  /** Something is missing before the token, unless that is an error itself. */
  private expected(thing: string) {
    if (this.token.kind === Kind.Error) {
      this.trimErrors()
      this.eat()
      return
    }
    const m = this.beforeTrivia()
    if (this.nodes[m - 1]?.kind !== Kind.Error) this.expectedAt(m, thing)
  }

  private expectedAt(m: number, thing: string) {
    const at = this.endOf(m)
    const message = `expected ${thing}`
    this.nodes.splice(m, 0, { kind: Kind.Error, from: at, to: at, message })
  }

  /** The node at `m` is there instead of `thing`. */
  private expectedInstead(m: number, thing: string) {
    const { kind, from, to } = this.nodes[m]
    const hints = []
    if (isKeyword(kind) && (thing === 'identifier' || thing === 'pattern')) {
      const text = this.text.slice(from, to)
      hints.push(
        `keyword \`${text}\` is not allowed as an identifier; try \`${text}_\` instead`
      )
    }
    this.convertToError(m, `expected ${thing}, found ${kind}`, hints)
  }

  private unexpected() {
    this.trimErrors()
    const m = this.marker()
    this.eat()
    this.convertToError(m, `unexpected ${this.nodes[m].kind}`)
  }

  private convertToError(m: number, message: string, hints: string[] = []) {
    const { kind, from, to } = this.nodes[m]
    if (kind === Kind.Error) return
    this.nodes[m] = { kind: Kind.Error, from, to, message, hints }
  }

  /** Adds a hint to the error before the token. */
  private hint(hint: string) {
    const m = this.beforeTrivia() - 1
    const node = this.nodes[m]
    if (node?.kind !== Kind.Error) return
    this.nodes[m] = { ...node, hints: [...(node.hints ?? []), hint] }
  }

  /** Removes the errors about missing things right before the token. */
  private trimErrors() {
    const end = this.beforeTrivia()
    let start = end
    while (start > 0) {
      const { kind, from, to } = this.nodes[start - 1]
      if (kind !== Kind.Error || from !== to) break
      start--
    }
    this.nodes.splice(start, end - start)
  }

  /**
   * Whether the nesting is at its limit, so that the functions that call each
   * other must stop. Everything up to a token of `stop`, or at least the current
   * token with what is between its delimiters, becomes one error.
   */
  private isTooDeep(stop?: ReadonlySet<Kind>) {
    if (this.depth < MAX_DEPTH) return false
    const m = this.marker()
    let balance = 0
    this.withNewlines('continue', () => {
      do {
        if (this.atSet(OPENING)) balance++
        else if (this.atSet(CLOSING) && balance > 0) balance--
        this.eat()
      } while (
        !(balance === 0 && (!stop || this.atSet(stop))) &&
        !this.at(Kind.End)
      )
    })
    this.wrap(m, Kind.Error)
    const node = this.nodes[m]
    node.message = TOO_DEEP
    node.erroneous = undefined
    return true
  }
}

const isErroneous = (node: SyntaxNode) =>
  node.kind === Kind.Error || node.erroneous !== undefined

const without = (set: ReadonlySet<Kind>, kind: Kind) => {
  const result = new Set(set)
  result.delete(kind)
  return result
}
