/**
 * The kinds of `SyntaxKind` in Typst (typst-syntax/src/kind.rs) that the parser
 * needs, each with the name that Typst uses for it in messages.
 */
export enum Kind {
  End = 'end of tokens',
  Error = 'syntax error',

  Shebang = 'shebang',
  LineComment = 'line comment',
  BlockComment = 'block comment',

  Markup = 'markup',
  Text = 'text',
  Space = 'space',
  Linebreak = 'line break',
  Parbreak = 'paragraph break',
  Escape = 'escape sequence',
  Shorthand = 'shorthand',
  SmartQuote = 'smart quote',
  Strong = 'strong content',
  Emph = 'emphasized content',
  Raw = 'raw block',
  Link = 'link',
  Label = 'label',
  Ref = 'reference',
  RefMarker = 'reference marker',
  Heading = 'heading',
  HeadingMarker = 'heading marker',
  ListItem = 'list item',
  ListMarker = 'list marker',
  EnumItem = 'enum item',
  EnumMarker = 'enum marker',
  TermItem = 'term list item',
  TermMarker = 'term marker',
  Equation = 'equation',

  Math = 'math',
  MathText = 'math text',
  MathIdent = 'math identifier',
  MathFieldAccess = 'math field access',
  MathShorthand = 'math shorthand',
  MathAlignPoint = 'math alignment point',
  MathCall = 'math function call',
  MathArgs = 'math call arguments',
  MathDelimited = 'delimited math',
  MathAttach = 'math attachments',
  MathFrac = 'math fraction',
  MathRoot = 'math root',
  MathPrimes = 'math primes',

  Hash = 'hash',
  LeftBrace = 'opening brace',
  RightBrace = 'closing brace',
  LeftBracket = 'opening bracket',
  RightBracket = 'closing bracket',
  LeftParen = 'opening paren',
  RightParen = 'closing paren',
  Comma = 'comma',
  Semicolon = 'semicolon',
  Colon = 'colon',
  Star = 'star',
  Underscore = 'underscore',
  Dollar = 'dollar sign',
  Plus = 'plus',
  Minus = 'minus',
  Slash = 'slash',
  Hat = 'hat',
  Dot = 'dot',
  Eq = 'equals sign',
  EqEq = 'equality operator',
  ExclEq = 'inequality operator',
  Lt = 'less-than operator',
  LtEq = 'less-than or equal operator',
  Gt = 'greater-than operator',
  GtEq = 'greater-than or equal operator',
  PlusEq = 'add-assign operator',
  HyphEq = 'subtract-assign operator',
  StarEq = 'multiply-assign operator',
  SlashEq = 'divide-assign operator',
  Dots = 'dots',
  Arrow = 'arrow',
  Root = 'root',
  Bang = 'exclamation mark',

  Not = 'operator `not`',
  And = 'operator `and`',
  Or = 'operator `or`',
  None = '`none`',
  Auto = '`auto`',
  Let = 'keyword `let`',
  Set = 'keyword `set`',
  Show = 'keyword `show`',
  Context = 'keyword `context`',
  If = 'keyword `if`',
  Else = 'keyword `else`',
  For = 'keyword `for`',
  In = 'keyword `in`',
  While = 'keyword `while`',
  Break = 'keyword `break`',
  Continue = 'keyword `continue`',
  Return = 'keyword `return`',
  Import = 'keyword `import`',
  Include = 'keyword `include`',
  As = 'keyword `as`',

  Code = 'code',
  Ident = 'identifier',
  Bool = 'boolean',
  Int = 'integer',
  Float = 'float',
  Numeric = 'numeric value',
  Str = 'string',
  CodeBlock = 'code block',
  ContentBlock = 'content block',
  Parenthesized = 'group',
  Array = 'array',
  Dict = 'dictionary',
  Named = 'named pair',
  Keyed = 'keyed pair',
  Unary = 'unary expression',
  Binary = 'binary expression',
  FieldAccess = 'field access',
  FuncCall = 'function call',
  Args = 'call arguments',
  Spread = 'spread',
  Closure = 'closure',
  Params = 'closure parameters',
  LetBinding = '`let` expression',
  SetRule = '`set` expression',
  ShowRule = '`show` expression',
  Contextual = '`context` expression',
  Conditional = '`if` expression',
  WhileLoop = 'while-loop expression',
  ForLoop = 'for-loop expression',
  ModuleImport = '`import` expression',
  ImportItems = 'import items',
  ImportItemPath = 'imported item path',
  RenamedImportItem = 'renamed import item',
  ModuleInclude = '`include` expression',
  LoopBreak = '`break` expression',
  LoopContinue = '`continue` expression',
  FuncReturn = '`return` expression',
  Destructuring = 'destructuring pattern',
  DestructAssignment = 'destructuring assignment expression',
}

export const KEYWORDS = new Map<string, Kind>([
  ['none', Kind.None],
  ['auto', Kind.Auto],
  ['true', Kind.Bool],
  ['false', Kind.Bool],
  ['not', Kind.Not],
  ['and', Kind.And],
  ['or', Kind.Or],
  ['let', Kind.Let],
  ['set', Kind.Set],
  ['show', Kind.Show],
  ['context', Kind.Context],
  ['if', Kind.If],
  ['else', Kind.Else],
  ['for', Kind.For],
  ['in', Kind.In],
  ['while', Kind.While],
  ['break', Kind.Break],
  ['continue', Kind.Continue],
  ['return', Kind.Return],
  ['import', Kind.Import],
  ['include', Kind.Include],
  ['as', Kind.As],
])

const keywordKinds = new Set(KEYWORDS.values())

export const isKeyword = (kind: Kind) =>
  kind !== Kind.Bool && keywordKinds.has(kind)

const TERMINATORS = new Set([
  Kind.End,
  Kind.Semicolon,
  Kind.RightBrace,
  Kind.RightParen,
  Kind.RightBracket,
])

/** Does this kind end the expression before it? */
export const isTerminator = (kind: Kind) => TERMINATORS.has(kind)

const TRIVIA = new Set([
  Kind.Shebang,
  Kind.LineComment,
  Kind.BlockComment,
  Kind.Space,
  Kind.Parbreak,
])

export const isTrivia = (kind: Kind) => TRIVIA.has(kind)

// The sets of typst-syntax/src/set.rs

export const STMT = new Set([
  Kind.Let,
  Kind.Set,
  Kind.Show,
  Kind.Import,
  Kind.Include,
  Kind.Return,
])

export const MATH_EXPR = new Set([
  Kind.Hash,
  Kind.MathIdent,
  Kind.MathFieldAccess,
  Kind.Dot,
  Kind.Comma,
  Kind.Semicolon,
  Kind.LeftBrace,
  Kind.RightBrace,
  Kind.LeftParen,
  Kind.RightParen,
  Kind.MathText,
  Kind.MathShorthand,
  Kind.Linebreak,
  Kind.MathAlignPoint,
  Kind.MathPrimes,
  Kind.Escape,
  Kind.Str,
  Kind.Root,
  Kind.Bang,
])

export const UNARY_OP = new Set([Kind.Plus, Kind.Minus, Kind.Not])

export const ATOMIC_CODE_EXPR = new Set([
  Kind.Ident,
  Kind.LeftBrace,
  Kind.LeftBracket,
  Kind.LeftParen,
  Kind.Dollar,
  Kind.Let,
  Kind.Set,
  Kind.Show,
  Kind.Context,
  Kind.If,
  Kind.While,
  Kind.For,
  Kind.Import,
  Kind.Include,
  Kind.Break,
  Kind.Continue,
  Kind.Return,
  Kind.None,
  Kind.Auto,
  Kind.Int,
  Kind.Float,
  Kind.Bool,
  Kind.Numeric,
  Kind.Str,
  Kind.Label,
  Kind.Raw,
])

export const CODE_EXPR = new Set([
  ...ATOMIC_CODE_EXPR,
  ...UNARY_OP,
  Kind.Underscore,
])

/** An item of an array or a dictionary, or an argument of a call. */
export const ITEM = new Set([...CODE_EXPR, Kind.Dots])

export const PATTERN_LEAF = ATOMIC_CODE_EXPR

export const PATTERN = new Set([
  ...PATTERN_LEAF,
  Kind.LeftParen,
  Kind.Underscore,
])

/** A parameter or an item of a destructuring pattern. */
export const PATTERN_ITEM = new Set([...PATTERN, Kind.Dots])

/** Binary operators: their precedence, and whether they group to the right. */
export const BINARY_OP = new Map<Kind, { precedence: number; right?: true }>([
  [Kind.Star, { precedence: 6 }],
  [Kind.Slash, { precedence: 6 }],
  [Kind.Plus, { precedence: 5 }],
  [Kind.Minus, { precedence: 5 }],
  [Kind.EqEq, { precedence: 4 }],
  [Kind.ExclEq, { precedence: 4 }],
  [Kind.Lt, { precedence: 4 }],
  [Kind.LtEq, { precedence: 4 }],
  [Kind.Gt, { precedence: 4 }],
  [Kind.GtEq, { precedence: 4 }],
  [Kind.In, { precedence: 4 }],
  [Kind.And, { precedence: 3 }],
  [Kind.Or, { precedence: 2 }],
  [Kind.Eq, { precedence: 1, right: true }],
  [Kind.PlusEq, { precedence: 1, right: true }],
  [Kind.HyphEq, { precedence: 1, right: true }],
  [Kind.StarEq, { precedence: 1, right: true }],
  [Kind.SlashEq, { precedence: 1, right: true }],
])
