// Finds names and their exact offsets in Typst text, for the server and the
// browser. It follows Typst's own lexer and parser (crates/typst-syntax), as
// what a `<name>` or a `foo` means depends on what is around it.
//
// The text is untrusted and scanned on the web process's main thread, so this is
// one pass without backtracking, and nesting is limited as in Typst.

const MAX_DEPTH = 256
const MAX_NAME = 200
const MAX_IMPORTS = 1000
const MAX_STARS = 50
const MAX_PATH = 1000
const MAX_FIELDS = 8

const words = text => new Set(text.trim().split(/\s+/))

const SPACE = /[\s\u0085]+/y
const MARKUP_SPACE = /[ \t\n\v\f\r\u0085\u2028\u2029]+/y
const NEWLINE = /\r\n|[\n\v\f\r\u0085\u2028\u2029]/g
const LINE_END = /[\n\v\f\r\u0085\u2028\u2029]/g
const IDENTIFIER = /[\p{XIDS}_][\p{XIDC}_-]*/uy
// All but the underscores that XID_Continue has
const MATH_IDENTIFIER = /\p{XIDS}[\p{L}\p{Nl}\p{M}\p{Nd}\u00b7\u0387]*/uy
const ONE_LETTER = /^.\p{M}*$/u
const NAMED_MATH_ARGUMENT = /[\p{XIDS}_][\p{XIDC}_-]*:(?!=|:=)/uy
const LABEL = /[\p{XIDC}-][\p{XIDC}\-.:]*/uy
const LINK = /https?:\/\//y
const IN_LINK = /[\w!#$%&*+,\-./:;=?@~'[\]()]/
const NUMBER =
  /0[xob][0-9a-zA-Z]*|(?:\d+(?:\.(?![.\p{XIDS}_])\d*)?|\.\d+)(?:(?!em)[eE][+-]?\d*)?[a-zA-Z0-9%]*/uy
const MARKUP_TEXT = /[^\s\u0085\\/[\]*_:h`$<@#]+/y
const MATH_TEXT = /[^\p{L}\p{Nl}\s\u0085\\"#$/,;.()[\]{}⟨⟩⌈⌉⌊⌋⟦⟧]+/uy
const BACKTICKS = /`+/y
const COMMENT_ENDS = /\/\*|\*\//g
const SPACE_OR_END = /[\s\u0085]|\/[/*]|$/y
const WORD = /[\p{Alphabetic}\p{N}]/u
const EAST_ASIAN = /[\p{sc=Han}\p{sc=Hira}\p{sc=Kana}\p{sc=Hang}]/u
const OPERATOR = /==|!=|<=|>=|\+=|[-\u2212]=|\*=|\/=|=>|\.\.|[^]/uy

const KEYWORDS = words(`
  not and or let set show context if else for in while break continue return
  import include as none auto true false
`)
const LITERALS = words('none auto true false number string raw')
const STATEMENTS = words('let set show import include return')
const UNARY = words('+ - \u2212 not')
const BINARY = words(
  '+ - \u2212 * / and or == != < <= > >= = in += -= \u2212= *= /='
)
const EXPRESSION_STARTS = new Set([
  ...LITERALS,
  ...STATEMENTS,
  ...UNARY,
  ...words('ident label { [ ( $ context if while for break continue _'),
])
const TERMINATORS = words('end ; } ) ]')
const MATH_OPEN = new Set('([{⟨⌈⌊⟦')
const MATH_CLOSE = new Set(')]}⟩⌉⌋⟧')

// The names of the standard library, which a new name may not hide
export const GLOBALS = words(`
  std bool int float str label bytes content array dictionary function arguments
  type module regex selector datetime decimal symbol duration version path repr
  panic assert eval plugin target calc sys document par parbreak strong emph
  list enum terms link title heading divider figure quote footnote outline ref
  cite bibliography table numbering text linebreak smartquote sub super
  underline overline strike highlight smallcaps raw lower upper lorem length
  angle ratio relative fraction direction alignment page pagebreak v h box block
  stack grid columns colbreak place align pad repeat move scale rotate skew hide
  measure layout color gradient tiling stroke image line rect square ellipse
  circle polygon curve location counter state metadata here query locate read
  csv json toml yaml cbor xml emoji sym math pdf html black gray silver white
  navy blue aqua teal eastern purple fuchsia maroon red orange yellow olive
  green lime luma oklab oklch rgb cmyk range ltr rtl ttb btt start left center
  right end top horizon bottom
`)

const NAME = /^[\p{XIDS}_][\p{XIDC}_-]*$/u
const MATH_NAME = /^\p{XIDS}[\p{L}\p{Nl}\p{M}\p{Nd}\u00b7\u0387]+$/u
const LABEL_NAME = /^[\p{XIDC}-](?:[\p{XIDC}\-.:]*[\p{XIDC}-])?$/u

export const isTypstPath = path => /\.typ$/i.test(path)

/** Whether `name` can be a variable, or one that is used in maths. */
export const isTypstName = (name, inMath) =>
  name.length <= MAX_NAME &&
  name !== '_' &&
  NAME.test(name) &&
  !KEYWORDS.has(name) &&
  (!inMath || (MATH_NAME.test(name) && !ONE_LETTER.test(name)))

/** Whether both `<name>` and `@name` can write a label. */
export const isTypstLabel = name =>
  name.length <= MAX_NAME && LABEL_NAME.test(name)

/** Nested deeper than Typst reads. */
class TooDeep extends Error {}

/**
 * What a name stands for in the open document.
 * @typedef {{
 *   kind: 'own' | 'local' | 'import' | 'field' | 'module' | 'external',
 *   path?: string,
 *   use?: object,
 *   at?: number
 * }} Binding
 *   `own` is a name at the top level of the document, which others can import;
 *   `import` comes from the file at `path`, and `module` is that file; `field`
 *   is what `use` is, for a name from a file that is in another one; what is
 *   `external` comes from a package or can't be followed
 */

/**
 * @param {string} text the whole document
 * @param {{
 *   macros?: { has: (name: string) => boolean },
 *   spans?: boolean
 * }} [options]
 *   the functions and variables whose uses are wanted, and whether to tell where
 *   each command with names begins and ends
 */
export function scanTypst(text, { macros, spans = false } = {}) {
  const result = {
    labelDefs: [],
    // `either` can be a citation as well, and `unsure` need not exist
    labelUses: [],
    citeUses: [],
    bibKeys: [],
    bibItems: [],
    macroDefs: [],
    // With what each stands for: `binding`, or else a name of `stars`
    macroUses: [],
    // Whether one of `macros` is a field of what can't be followed, and what is
    // used as a value, by its binding: a file could come to that field
    hasUnknownField: false,
    moduleValues: new Map(),
    /** @type {[string, object][]} */
    wrappers: [],
    spans: [],
    includes: [],
    maybeIncludes: [],
    packages: [],
    classes: [],
    environments: [],
    bibFiles: [],
    writtenFiles: [],
    labelPrefixes: [],
    isRoot: false,
    // Labels may exist that can't be seen here
    hasExternal: false,
    hasUnknownBib: false,
    // label() with a name that is made up by code
    hasBuiltLabels: false,
    // Those of `macros` that the document has anywhere, also in a function
    mentions: new Set(),
    // What other files can import: names of other files, and whole files
    imports: { names: [], stars: [] },
    importPaths: [],
  }

  // --- Lexer ---

  let mode = 'markup'
  let cursor = 0
  // The current token: `real` is what it is when a line end made it an `end`
  let kind = 'end'
  let real = 'end'
  let start = 0
  let end = 0
  let trivia = false
  let newlines = 0
  let previousEnd = 0
  let newlineMode = { type: 'continue', column: 0 }

  const match = (pattern, at) => {
    pattern.lastIndex = at
    return pattern.test(text)
  }
  const value = () => text.slice(start, end)

  let lineStarts
  const columnOf = offset => {
    if (!lineStarts) {
      lineStarts = [0]
      NEWLINE.lastIndex = 0
      while (NEWLINE.test(text)) lineStarts.push(NEWLINE.lastIndex)
    }
    let low = 0
    let high = lineStarts.length - 1
    while (low < high) {
      const middle = (low + high + 1) >> 1
      if (lineStarts[middle] <= offset) low = middle
      else high = middle - 1
    }
    return offset - lineStarts[low]
  }

  const lineEnd = from => {
    LINE_END.lastIndex = from
    const found = LINE_END.exec(text)
    return found ? found.index : text.length
  }

  const commentEnd = from => {
    let depth = 1
    COMMENT_ENDS.lastIndex = from
    let found
    while ((found = COMMENT_ENDS.exec(text))) {
      depth += found[0] === '/*' ? 1 : -1
      if (depth === 0) return COMMENT_ENDS.lastIndex
    }
    return text.length
  }

  const stringEnd = from => {
    for (let i = from; i < text.length; i++) {
      const char = text.charCodeAt(i)
      if (char === 92) i++
      else if (char === 34) return i + 1
    }
    return text.length
  }

  // Every run of backticks: a search of the text for one that is long enough
  // would compare the shorter ones again and again
  let runs
  const readRaw = from => {
    runs ??= Array.from(text.matchAll(/`+/g), run => ({
      at: run.index,
      length: run[0].length,
    }))
    match(BACKTICKS, from)
    cursor = BACKTICKS.lastIndex
    const length = cursor - from
    if (length === 2) return 'raw'
    let low = 0
    let high = runs.length
    while (low < high) {
      const middle = (low + high) >> 1
      if (runs[middle].at < cursor) low = middle + 1
      else high = middle
    }
    while (low < runs.length && runs[low].length < length) low++
    cursor = low < runs.length ? runs[low].at + length : text.length
    return low < runs.length ? 'raw' : 'error'
  }

  /** Skips spaces and comments, and says whether it did. */
  const skipTrivia = () => {
    const from = cursor
    newlines = 0
    if (from === 0 && text.startsWith('#!')) cursor = lineEnd(0)
    while (cursor < text.length) {
      const space = mode === 'markup' ? MARKUP_SPACE : SPACE
      if (match(space, cursor)) {
        const next = space.lastIndex
        if (next - cursor > 1 || text[cursor] !== ' ') {
          const found = text.slice(cursor, next).match(NEWLINE)?.length ?? 0
          newlines = Math.max(newlines, Math.min(found, 2))
        }
        cursor = next
      } else if (text[cursor] === '/' && text[cursor + 1] === '/') {
        cursor = lineEnd(cursor)
      } else if (text[cursor] === '/' && text[cursor + 1] === '*') {
        cursor = commentEnd(cursor + 2)
      } else {
        break
      }
    }
    return cursor > from
  }

  const readLabel = () => {
    if (!match(LABEL, start + 1)) return false
    cursor = LABEL.lastIndex
    if (text[cursor] !== '>') return true
    cursor++
    return 'label'
  }

  const isInWord = () => {
    const isWord = char =>
      char !== undefined && WORD.test(char) && !EAST_ASIAN.test(char)
    let before = start - 1
    if (/[\udc00-\udfff]/.test(text[before])) before--
    const next = text.codePointAt(start + 1)
    return (
      before >= 0 &&
      next !== undefined &&
      isWord(String.fromCodePoint(text.codePointAt(before))) &&
      isWord(String.fromCodePoint(next))
    )
  }

  const readMarkup = char => {
    cursor = start + 1
    if (char === '\\') {
      if (cursor < text.length && !/\s/.test(text[cursor])) {
        cursor += text.codePointAt(cursor) > 0xffff ? 2 : 1
      }
      return 'text'
    }
    if ('#$[]:'.includes(char)) return char
    if (char === '`') return readRaw(start)
    if (char === 'h' && match(LINK, start)) {
      cursor = linkEnd(text, LINK.lastIndex)
      return 'text'
    }
    if (char === '<') return readLabel() === 'label' ? 'label' : 'text'
    if (char === '@') {
      if (!match(LABEL, cursor)) return 'text'
      cursor = LABEL.lastIndex
      while ('.:'.includes(text[cursor - 1])) cursor--
      return 'ref'
    }
    if (char === '*' || char === '_') return isInWord() ? 'text' : char
    if (char === '=') {
      while (text[cursor] === '=') cursor++
      return match(SPACE_OR_END, cursor) ? '=' : 'text'
    }
    if ('-+/'.includes(char) && match(SPACE_OR_END, cursor))
      return `item${char}`
    if (char >= '0' && char <= '9') {
      while (text[cursor] >= '0' && text[cursor] <= '9') cursor++
      if (text[cursor] === '.' && match(SPACE_OR_END, cursor + 1)) {
        cursor++
        return 'item+'
      }
    }
    if (match(MARKUP_TEXT, cursor)) cursor = MARKUP_TEXT.lastIndex
    return 'text'
  }

  const readMath = char => {
    cursor = start + 1
    if (char === '\\') {
      cursor = Math.min(cursor + 1, text.length)
      return 'text'
    }
    if (char === '"') {
      cursor = stringEnd(cursor)
      return 'text'
    }
    if (match(MATH_IDENTIFIER, start)) {
      cursor = MATH_IDENTIFIER.lastIndex
      const isName =
        cursor - start > 8 || !ONE_LETTER.test(text.slice(start, cursor))
      return isName ? 'ident' : 'text'
    }
    if (match(MATH_TEXT, start)) {
      cursor = MATH_TEXT.lastIndex
      return 'text'
    }
    return char
  }

  const readCode = char => {
    cursor = start + 1
    if (char === '`') return readRaw(start)
    if (char === '"') {
      cursor = stringEnd(cursor)
      return cursor - start > 1 && text[cursor - 1] === '"' ? 'string' : 'error'
    }
    if (char === '<') {
      const label = readLabel()
      if (label) return label === 'label' ? 'label' : 'error'
      cursor = start + 1
    }
    if (match(NUMBER, start)) {
      cursor = NUMBER.lastIndex
      return 'number'
    }
    if (match(IDENTIFIER, start)) {
      cursor = IDENTIFIER.lastIndex
      if (cursor - start === 1 && char === '_') return '_'
      const before = text[start - 1]
      const isField =
        before === '@' || (before === '.' && text[start - 2] !== '.')
      if (isField || cursor - start > 8) return 'ident'
      const name = text.slice(start, cursor)
      return KEYWORDS.has(name) ? name : 'ident'
    }
    match(OPERATOR, start)
    cursor = OPERATOR.lastIndex
    return text.slice(start, cursor)
  }

  /** Whether the line ends before the token end what is being read. */
  const stops = () => {
    if (!newlines) return false
    switch (newlineMode.type) {
      case 'stop':
        return true
      case 'context':
        return real !== 'else' && real !== '.'
      case 'paragraph':
        return newlines > 1
      case 'column':
        return mode === 'markup' && columnOf(start) <= newlineMode.column
      default:
        return false
    }
  }

  const eat = () => {
    previousEnd = cursor
    trivia = skipTrivia()
    start = cursor
    if (start >= text.length) {
      real = 'end'
    } else {
      const char = text[start]
      if (mode === 'markup') real = readMarkup(char)
      else if (mode === 'math') real = readMath(char)
      else real = readCode(char)
    }
    end = cursor
    kind = stops() ? 'end' : real
  }

  const withNewlines = (type, read, column = 0) => {
    const previous = newlineMode
    newlineMode = { type, column }
    read()
    newlineMode = previous
    if (newlines) kind = stops() ? 'end' : real
  }

  const withMode = (next, type, read) => {
    const previous = mode
    mode = next
    withNewlines(type, read)
    if (previous !== next) {
      mode = previous
      cursor = previousEnd
      eat()
    }
  }

  const at = expected => kind === expected
  const directlyAt = expected => kind === expected && !trivia
  const eatIf = expected => {
    if (kind !== expected) return false
    eat()
    return true
  }
  const expect = expected => {
    if (eatIf(expected)) return true
    if (kind === 'error') eat()
    return false
  }

  // --- Scopes ---

  /** @type {Map<string, Binding[]>} */
  const bindings = new Map()
  /** @type {Set<string>[]} */
  const frames = [new Set()]
  // `import "a.typ": *` binds names that only the other file knows
  let stars = null
  let count = 0

  const inScope = read => {
    const around = stars
    frames.push(new Set())
    read()
    for (const name of frames.pop()) bindings.get(name).pop()
    stars = around
  }

  // Every use of a name in `macros`
  const uses = []

  const bind = (name, binding) => {
    if (macros?.has(name)) result.mentions.add(name)
    const item = { ...binding, at: count++ }
    const frame = frames[frames.length - 1]
    const known = bindings.get(name)
    if (!known) bindings.set(name, [item])
    else if (frame.has(name)) known[known.length - 1] = item
    else known.push(item)
    frame.add(name)
  }

  const lookUp = name => bindings.get(name)?.at(-1)

  /** Notes that a name is used, and what it stands for there. */
  const use = (name, from, extra) => {
    const binding = lookUp(name)
    const found = {
      name,
      start: from,
      end: from + name.length,
      binding,
      // Those that came after the name was bound
      stars: stars && (!binding || stars.at > binding.at) ? stars : null,
      ...extra,
    }
    if (macros?.has(name)) uses.push(found)
    return found
  }

  /** Binds what a `let` or `import .. as` names. */
  const define = ({ name, start, end }, { from, fixed, ...module }) => {
    if (frames.length > 1) {
      bind(
        name,
        module.path ? { kind: 'module', ...module } : { kind: 'local' }
      )
      return
    }
    bind(name, { kind: 'own', ...module })
    const def = { name, start, end, defStart: from, defEnd: previousEnd, fixed }
    result.macroDefs.push(def)
    if (macros?.has(name)) {
      uses.push({ ...def, binding: lookUp(name), stars: null })
    }
  }

  // --- Labels ---

  // More than zero in what may be typeset never, or more than once
  let conditions = 0
  const inCondition = read => {
    conditions++
    read()
    conditions--
  }

  const addSpan = (from, to, items) => {
    if (spans) result.spans.push({ start: from, end: to, items })
  }

  // What each label in code is for is known after the call around it
  const codeLabels = []
  const codeLabel = (name, from) => {
    const item = { name, start: from, end: from + name.length, role: 'value' }
    if (name.length <= MAX_NAME) codeLabels.push(item)
    return item
  }

  const attach = (item, element) => {
    // Typst ignores a label with nothing before it, and all but the last one
    if (!element) item.isLost = true
    else if (element.label) element.label.isLost = true
    if (element) element.label = item
    item.element = element
    item.conditional = conditions > 0
    if (item.name.length <= MAX_NAME) result.labelDefs.push(item)
  }

  // --- Markup ---

  const guard = () => {
    if (++depth > MAX_DEPTH) throw new TooDeep()
  }
  let depth = 0

  const markup = (atStart, ...stopKinds) => {
    guard()
    let nesting = 0
    // The last thing that a label can be put on
    let last = null
    let paragraph = start
    atStart ||= newlines > 0
    while (
      !(at('end') || stopKinds.includes(kind)) ||
      (nesting > 0 && at(']'))
    ) {
      if (newlines > 1) paragraph = start
      const isStart = atStart
      const from = start
      if (at('label')) {
        const name = text.slice(start + 1, end - 1)
        const item = { name, start: start + 1, end: end - 1 }
        eat()
        attach(item, last)
        addSpan(from, item.end + 1, [item])
      } else if (at('ref')) {
        last = reference()
      } else if (at('#')) {
        last = embedded(last)
        if (last?.isStatement !== false) paragraph = start
      } else if (at('$')) {
        last = equation()
      } else if (at('*') || at('_')) {
        const mark = kind
        withNewlines('paragraph', () => {
          eat()
          markup(false, mark, ']')
          eatIf(mark)
        })
        last = { type: 'text', start: paragraph, end: previousEnd }
      } else if (at('=') && isStart) {
        let body
        withNewlines('stop', () => {
          eat()
          body = start
          markup(false, 'label', ']')
        })
        last = { type: 'heading', start: body, end: previousEnd }
        paragraph = start
      } else if (kind.startsWith('item') && isStart) {
        const type = kind
        const column = columnOf(start)
        withNewlines(
          'column',
          () => {
            if (type === 'item/') {
              withNewlines('stop', () => {
                eat()
                markup(false, ':', ']')
              })
              eatIf(':')
            } else {
              eat()
            }
            markup(true, ']')
          },
          column
        )
        last = { type: 'text', start: from + 1, end: previousEnd }
        paragraph = start
      } else {
        if (at('[')) nesting++
        else if (at(']') && nesting > 0) nesting--
        const type = kind === 'raw' ? 'raw' : 'text'
        eat()
        last =
          type === 'raw'
            ? { type, start: from, end: previousEnd }
            : { type, start: paragraph, end: previousEnd }
      }
      atStart = newlines > 0
    }
    depth--
  }

  const reference = () => {
    const from = start
    const name = text.slice(start + 1, end)
    const item = { name, start: start + 1, end, either: true }
    eat()
    if (name.length <= MAX_NAME) result.labelUses.push(item)
    if (directlyAt('[')) contentBlock()
    addSpan(from, previousEnd, [item])
    return { type: 'other', start: from, end: previousEnd }
  }

  /** After a `#`. Returns what a label can now be put on. */
  const embedded = last => {
    const from = start
    let type
    let found
    withMode('code', 'stop', () => {
      eat()
      if (trivia || at('end')) return
      type = kind
      found = expression(true)
      if (STATEMENTS.has(type) || directlyAt(';')) eatIf(';')
    })
    if (!found) return last
    if (found.label) {
      // #<a> or #label("a")
      found.label.role = 'attached'
      attach(found.label, last)
      return last
    }
    // What follows a rule is a sequence of its own
    if (type === 'set' || type === 'show') return null
    found.isStatement = STATEMENTS.has(type)
    return found
  }

  const contentBlock = () => {
    const from = start
    withMode('markup', 'continue', () => {
      eat()
      inScope(() => markup(true, ']'))
      eatIf(']')
    })
    return { type: 'content', start: from, end: previousEnd }
  }

  const equation = () => {
    const from = start
    withMode('math', 'continue', () => {
      eat()
      math()
      eatIf('$')
    })
    return { type: 'equation', start: from, end: previousEnd }
  }

  const math = () => {
    // For each open bracket, whether it holds the arguments of a call
    const open = []
    let atArgument = false
    while (!at('$') && !at('end')) {
      const isNamed = atArgument && match(NAMED_MATH_ARGUMENT, start)
      atArgument = false
      if (isNamed) {
        cursor = NAMED_MATH_ARGUMENT.lastIndex
        eat()
      } else if (at('#')) {
        embedded(null)
      } else if (at('ident')) {
        mathName()
        if (directlyAt('(')) {
          open.push(true)
          atArgument = true
          eat()
        }
      } else {
        if (MATH_OPEN.has(kind)) open.push(false)
        else if (at(')')) open.pop()
        else if (MATH_CLOSE.has(kind) && open.at(-1) === false) open.pop()
        else if (at(',') || at(';')) atArgument = open.at(-1) === true
        eat()
      }
    }
  }

  const mathName = () => {
    let root = use(value(), start, { inMath: true })
    while (text[cursor] === '.' && match(MATH_IDENTIFIER, cursor + 1)) {
      const from = cursor + 1
      cursor = MATH_IDENTIFIER.lastIndex
      root = field(root, text.slice(from, cursor), from, true)
    }
    eat()
  }

  // --- Code ---

  /** A field of a name, which is a name of its own when that is a file. */
  const field = (root, name, from, inMath) => {
    if (!macros) return null
    const depth = (root?.depth ?? 0) + 1
    const binding = root?.binding
    const mayBeFile =
      root?.stars ||
      root?.of ||
      ['import', 'field', 'module'].includes(binding?.kind) ||
      Boolean(binding?.path)
    if (!mayBeFile || depth > MAX_FIELDS) {
      if (macros.has(name)) result.hasUnknownField = true
      return null
    }
    const found = {
      name,
      start: from,
      end: from + name.length,
      of: root,
      depth,
      inMath,
    }
    if (macros.has(name)) uses.push(found)
    return found
  }

  const expression = (atomic = false) => {
    guard()
    let found = operand(atomic)
    while (!atomic) {
      if (at('not')) {
        eat()
        if (!at('in')) break
      } else if (!BINARY.has(kind)) {
        break
      }
      eat()
      const other = operand(false)
      // It is compared to something, and not given to anything
      for (const { label } of [found, other]) if (label) label.role = 'unsure'
      found = { type: 'other', start: found.start, end: previousEnd }
    }
    depth--
    return found
  }

  const operand = atomic => {
    const from = start
    if (UNARY.has(kind)) {
      if (atomic) {
        eat()
      } else {
        while (UNARY.has(kind)) eat()
        operand(false)
      }
      return { type: 'other', start: from, end: previousEnd }
    }
    let found = primary(atomic)
    while (true) {
      if (directlyAt('(') || directlyAt('[')) {
        found = call(found)
        continue
      }
      if (!at('.') || (atomic && (trivia || !match(IDENTIFIER, cursor)))) break
      eat()
      if (!at('ident')) {
        expect('ident')
        continue
      }
      const name = value()
      const root = field(found.type === 'name' ? found.use : null, name, start)
      const path = found.name && `${found.name}.${name}`
      eat()
      found = {
        type: root ? 'name' : 'other',
        start: from,
        end: previousEnd,
        name: path?.length < MAX_NAME ? path : undefined,
        isBuiltIn: found.isBuiltIn,
        use: root,
      }
    }
    const binding = found.type === 'name' && found.use?.binding
    if (macros && (binding?.path || binding?.kind === 'field')) {
      result.moduleValues.set(binding, found.use)
    }
    return found
  }

  const primary = atomic => {
    const from = start
    const done = (type, extra) => ({
      type,
      start: from,
      end: previousEnd,
      ...extra,
    })
    switch (kind) {
      case 'ident': {
        const name = value()
        eat()
        if (!atomic && at('=>')) {
          closure([{ value: { type: 'name', name, start: from } }])
          return done('other')
        }
        const found = use(name, from)
        // `import "a.typ": *` may bring any other name
        const isBuiltIn = !found.binding && (!stars || GLOBALS.has(name))
        return done('name', { name, use: found, isBuiltIn })
      }
      case '_':
        eat()
        if (at('=>')) closure([])
        else if (eatIf('=')) expression()
        return done('other')
      case 'label': {
        const label = codeLabel(text.slice(start + 1, end - 1), start + 1)
        eat()
        addSpan(from, previousEnd, [label])
        return done('label', { label })
      }
      case 'string': {
        const content = text.slice(start + 1, end - 1)
        eat()
        return done('string', { content })
      }
      case '{':
        return codeBlock()
      case '[':
        return contentBlock()
      case '(':
        return parenthesized(atomic)
      case '$':
        return equation()
      case 'let':
        letBinding()
        return done('other')
      case 'set':
        setRule()
        return done('set')
      case 'show':
        showRule()
        return done('other')
      case 'context':
        eat()
        expression(atomic)
        return done('other')
      case 'if':
        conditional()
        return done('other')
      case 'while':
        eat()
        expression()
        inCondition(block)
        return done('other')
      case 'for':
        forLoop()
        return done('other')
      case 'import':
        moduleImport()
        return done('other')
      case 'include':
        eat()
        addInclude(expression())
        return done('other')
      case 'return':
        eat()
        if (EXPRESSION_STARTS.has(kind)) expression()
        return done('other')
      case 'break':
      case 'continue':
        eat()
        return done('other')
      default:
        if (LITERALS.has(kind) || atomic || at('error')) eat()
        return done('other')
    }
  }

  const block = () => {
    if (at('[')) contentBlock()
    else if (at('{')) codeBlock()
    else if (at('error')) eat()
  }

  const codeBlock = () => {
    const from = start
    withMode('code', 'continue', () => {
      eat()
      inScope(() => {
        while (!TERMINATORS.has(kind) || at(';')) {
          withNewlines('context', () => {
            if (!EXPRESSION_STARTS.has(kind)) {
              eat()
              return
            }
            expression()
            if (!TERMINATORS.has(kind)) expect(';')
            else if (at(';')) eat()
          })
        }
      })
      eatIf('}')
    })
    return { type: 'other', start: from, end: previousEnd }
  }

  /** What is between round brackets: `items` with a `key`, `value` or both. */
  const group = () => {
    const from = start
    const items = []
    let isJustParentheses = true
    withNewlines('continue', () => {
      eat()
      if (eatIf(':')) isJustParentheses = false
      while (!TERMINATORS.has(kind)) {
        const isSpread = eatIf('..')
        if (isSpread) {
          isJustParentheses = false
          // `..` alone takes the rest and drops it
          if (at(',') || TERMINATORS.has(kind)) {
            eatIf(',')
            continue
          }
        }
        if (!EXPRESSION_STARTS.has(kind)) {
          eat()
          continue
        }
        let item = { value: expression(), isSpread }
        if (!isSpread && eatIf(':')) {
          forget(item.value)
          item = { key: item.value, value: expression() }
          isJustParentheses = false
        }
        items.push(item)
        if (!TERMINATORS.has(kind) && expect(',')) isJustParentheses = false
      }
      eatIf(')')
    })
    if (items.length !== 1) isJustParentheses = false
    return {
      type: 'group',
      start: from,
      end: previousEnd,
      items,
      isJustParentheses,
      label: isJustParentheses ? items[0].value.label : undefined,
    }
  }

  /** It was a key or a new name, and not a use. */
  const forget = found => {
    if (found.type === 'name' && found.use) found.use.isDropped = true
  }

  const parenthesized = atomic => {
    const found = group()
    if (atomic) return found
    if (at('=>')) {
      closure(found.items)
    } else if (at('=') && !found.isJustParentheses) {
      // `(a, b) = c` can also mean the keys `a` and `b` of `c`
      for (const { value, key } of patternNames(found)) {
        if (value.use && !key) value.use.fixed = true
      }
      eat()
      expression()
    } else {
      return found
    }
    return { type: 'other', start: found.start, end: previousEnd }
  }

  /** The names in a pattern such as `(a, b: c, ..d)`. */
  const patternNames = pattern => {
    const names = []
    const read = ({ items }) => {
      for (const { key, value, isSpread } of items) {
        if (value.type === 'group') read(value)
        else if (value.type === 'name') {
          names.push({ value, key: key || isSpread })
        }
      }
    }
    if (pattern.type === 'group') read(pattern)
    else if (pattern.type === 'name') names.push({ value: pattern, key: true })
    return names
  }

  /** Reads `=> body` after the parameters, which hide outer names in it. */
  const closure = (parameters, read) => {
    inScope(() => {
      for (const { key, value } of parameters) {
        for (const { value: found } of patternNames(key ?? value)) {
          forget(found)
          bind(found.name, { kind: 'local' })
        }
      }
      inCondition(
        read ??
          (() => {
            eat()
            expression()
          })
      )
    })
  }

  const readPattern = () => {
    if (at('(')) return group()
    if (EXPRESSION_STARTS.has(kind)) return expression(true)
    if (at('error')) eat()
  }

  const letBinding = () => {
    const from = start
    eat()
    if (at('ident')) {
      const name = { name: value(), start, end }
      eat()
      if (directlyAt('(')) {
        const { items } = group()
        inScope(() => {
          // It can call itself
          bind(name.name, { kind: 'local' })
          const inner = lookUp(name.name)
          if (frames.length === 2) inner.kind = 'own'
          closure(items, () => {
            if (expect('=')) expression()
          })
        })
      } else if (eatIf('=')) {
        inCondition(() => expression())
      }
      define(name, { from })
      return
    }
    const pattern = readPattern()
    if (expect('=')) inCondition(() => expression())
    if (!pattern) return
    for (const { value, key } of patternNames(pattern)) {
      forget(value)
      const { name, start } = value
      const item = { name, start, end: start + name.length }
      define(item, { from, fixed: !key })
    }
  }

  const setRule = () => {
    eat()
    if (at('ident')) {
      use(value(), start)
      eat()
      while (eatIf('.')) expect('ident')
    } else {
      expect('ident')
    }
    if (at('(') || at('[')) call({ isBuiltIn: true })
    if (eatIf('if')) expression()
  }

  const showRule = () => {
    eat()
    let target
    if (!at(':')) {
      target = expression()
      if (target.label) target.label.role = 'unsure'
    }
    if (eatIf(':')) {
      let found
      inCondition(() => {
        found = expression()
      })
      // It may show something for a label that does not exist
      const name = target?.callee ?? target?.name
      if (/^(std\.)?ref(\.|$)/.test(name) && found.type !== 'set') {
        result.hasExternal = true
      }
    }
  }

  const conditional = () => {
    do {
      if (at('if')) {
        eat()
        expression()
      }
      inCondition(block)
    } while (eatIf('else'))
  }

  const forLoop = () => {
    eat()
    const pattern = readPattern()
    const names = pattern ? patternNames(pattern) : []
    for (const { value } of names) forget(value)
    if (expect('in')) expression()
    inScope(() => {
      for (const { value } of names) bind(value.name, { kind: 'local' })
      inCondition(block)
    })
  }

  /** The file that an import or include names, or null when it is no file. */
  const pathOf = found => {
    if (found.type !== 'string' || /[\\@]/.test(found.content)) {
      result.hasExternal = true
      return null
    }
    if (
      result.importPaths.length >= MAX_IMPORTS ||
      found.content.length > MAX_PATH
    ) {
      result.hasExternal = true
      return null
    }
    result.importPaths.push(found.content)
    return found.content
  }

  const addInclude = found => {
    const path = pathOf(found)
    const list = conditions ? result.maybeIncludes : result.includes
    if (path !== null && list.length < MAX_IMPORTS) list.push(path)
  }

  const moduleImport = () => {
    const from = start
    eat()
    const { size } = result.moduleValues
    const source = expression()
    const isNewValue = result.moduleValues.size > size
    let path = null
    if (source.type === 'name') {
      const { binding } = source.use ?? {}
      if (isNewValue) result.moduleValues.delete(binding)
      if (binding?.path && binding.kind !== 'import') path = binding.path
      else if (!source.isBuiltIn) result.hasExternal = true
    } else {
      path = pathOf(source)
    }
    // Such as `lib` after `let lib = utils`
    const isUnknown = path === null && source.type === 'name'
    const bound = []
    let alias
    if (eatIf('as') && at('ident')) {
      alias = { name: value(), start, end }
      eat()
    }
    let isWhole = true
    if (eatIf(':')) {
      isWhole = false
      const items = () => {
        while (!TERMINATORS.has(kind)) {
          if (at('ident')) bound.push(importItem())
          else eat()
          if (!TERMINATORS.has(kind)) expect(',')
        }
      }
      if (at('(')) {
        withNewlines('continue', () => {
          eat()
          items()
          eatIf(')')
        })
      } else if (at('*')) {
        eat()
        if (isUnknown) result.hasUnknownField = true
        if (path !== null && (stars?.length ?? 0) < MAX_STARS) {
          stars = {
            path,
            at: count++,
            next: stars,
            length: (stars?.length ?? 0) + 1,
          }
          if (frames.length === 1) result.imports.stars.push(path)
        }
      } else {
        items()
      }
    }
    if (alias) define(alias, { from, path: path ?? undefined })
    if (isWhole && !alias && source.type === 'string') {
      const file = source.content.replace(/^@[^/]*\/|:[^:]*$/g, '')
      const name = file
        .split('/')
        .pop()
        .replace(/\.typ$/, '')
      if (NAME.test(name)) {
        bind(
          name,
          path === null ? { kind: 'external' } : { kind: 'module', path }
        )
      }
    }
    for (const { names, as } of bound) {
      const [item] = names
      const binding =
        path === null ? { kind: 'external' } : { kind: 'import', path }
      let root = { ...item, binding, stars: null }
      if (macros?.has(item.name)) {
        uses.push(root)
        if (isUnknown) result.hasUnknownField = true
      }
      for (const next of names.slice(1)) {
        root = field(root, next.name, next.start)
      }
      const last = names.at(-1)
      if (as) define(as, { from })
      else if (names.length === 1) bind(last.name, binding)
      else
        bind(
          last.name,
          root ? { kind: 'field', use: root } : { kind: 'external' }
        )
    }
  }

  const importItem = () => {
    const names = []
    do {
      if (!at('ident')) break
      names.push({ name: value(), start, end })
      eat()
    } while (eatIf('.'))
    let as
    if (eatIf('as') && at('ident')) {
      as = { name: value(), start, end }
      eat()
    }
    return { names, as }
  }

  const call = found => {
    const { name, isBuiltIn } = found
    const items = []
    const contents = []
    const read = () => {
      if (at('(')) items.push(...group().items)
      while (directlyAt('[')) contents.push(contentBlock())
    }
    // A function of the project may drop its content, or repeat it
    if (isBuiltIn || !name) read()
    else inCondition(read)
    const called = {
      type: 'call',
      start: found.start,
      end: previousEnd,
      callee: name,
      items,
      contents,
    }
    if (found.type === undefined) return called
    const own = isBuiltIn ? name.replace(/^std\./, '') : undefined
    if (own === 'label') {
      readLabelCall(called)
    } else {
      giveRoles(own, isBuiltIn || !name, called)
      if (own === 'bibliography' || own === 'bibliography.with') {
        addBibliography(items)
      } else if (own === 'eval') {
        result.hasExternal = true
      }
    }
    return called
  }

  const readLabelCall = called => {
    const [item] = called.items
    if (called.items.length !== 1 || item.value.type !== 'string') {
      result.hasBuiltLabels = true
    } else if (item.value.content.includes('\\')) {
      result.hasBuiltLabels = true
    } else {
      const { content, start: from } = item.value
      if (!content) return
      // It can hold what a `<name>` can't
      called.label = Object.assign(codeLabel(content, from + 1), {
        isString: true,
      })
      addSpan(called.start, called.end, [called.label])
    }
  }

  const giveRoles = (own, isBuiltIn, called) => {
    const role = { ref: 'either', cite: 'cite', link: 'link' }[own]
    const found = []
    called.items.forEach(({ key, value }, index) => {
      const { label } = value
      if (!label || label.role !== 'value') return
      if (role) {
        if (key || index > 0) return
        label.role = role
        found.push(label)
      } else if (isBuiltIn) {
        label.role = 'unsure'
      } else {
        // As in #theorem(label: <a>)[..], for the function to put it on
        label.element = called
        if (key?.name === 'label') label.role = 'given'
      }
    })
    if (found.length) {
      const [first] = called.items
      const to = own === 'link' ? first.value.end + 1 : called.end
      addSpan(called.start, Math.min(to, called.end), found)
    }
  }

  const addBibliography = items => {
    const [first] = items
    if (!first || first.key) return
    const paths = first.value.type === 'group' ? first.value.items : [first]
    for (const { value: found } of paths) {
      const inner =
        found.type === 'call' && /^(read|path)$/.test(found.callee)
          ? found.items[0]?.value
          : found
      if (inner?.type !== 'string' || inner.content.includes('\\')) {
        result.hasUnknownBib = true
      } else if (result.bibFiles.length < MAX_IMPORTS) {
        result.bibFiles.push(inner.content)
      }
    }
  }

  // --- The document ---

  try {
    eat()
    markup(true)
  } catch (error) {
    if (!(error instanceof TooDeep)) throw error
    result.hasExternal = true
  }

  for (const item of codeLabels) {
    const { role, name, start, end, element } = item
    if (role === 'attached') continue
    if (role === 'given') {
      result.labelDefs.push(Object.assign(item, { conditional: true }))
    } else if (role === 'cite') {
      result.citeUses.push(item)
    } else {
      result.labelUses.push(
        Object.assign(item, {
          name,
          start,
          end,
          element,
          either: role === 'either',
          unsure: role === 'unsure' || role === 'value',
          // A function may put it on something
          mayDefine: role === 'value',
        })
      )
    }
  }
  if (result.hasBuiltLabels) result.hasExternal = true
  result.macroUses = uses.filter(({ name, isDropped, binding, stars }) => {
    if (isDropped) return false
    result.mentions.add(name)
    // A file is not a name, unless it was given one
    return stars || !['local', 'module'].includes(binding?.kind)
  })
  // A definition is noted after what is in it, as in `let f(n) = f(n - 1)`
  result.macroUses.sort((a, b) => a.start - b.start)

  // What the names stand for in the end is what other files get
  const isMixed = new Set()
  const own = new Set(result.macroDefs.map(({ name }) => name))
  for (const name of frames[0]) {
    const binding = bindings.get(name)[0]
    if (own.has(name) && binding.kind !== 'own') isMixed.add(name)
    if (binding.path && result.imports.names.length < MAX_IMPORTS) {
      result.imports.names.push({
        name,
        path: binding.path,
        isFile: binding.kind !== 'import',
      })
    }
  }
  if (isMixed.size) {
    result.macroDefs = result.macroDefs.filter(({ name }) => !isMixed.has(name))
    result.macroUses = result.macroUses.filter(
      ({ name, binding }) => !(isMixed.has(name) && binding?.kind === 'own')
    )
  }
  if (spans) {
    result.spans.sort((a, b) => a.start - b.start || b.end - a.end)
  }
  return result
}

/** The brackets of a link must match, and it ends before punctuation. */
function linkEnd(text, from) {
  const open = []
  let end = from
  for (; end < text.length && IN_LINK.test(text[end]); end++) {
    const char = text[end]
    if (char === '[' || char === '(') open.push(char)
    else if (char === ']' && open.pop() !== '[') break
    else if (char === ')' && open.pop() !== '(') break
  }
  while ("!,.:;?'".includes(text[end - 1])) end--
  return end
}
