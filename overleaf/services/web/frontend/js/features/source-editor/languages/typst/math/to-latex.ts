// Typst math written as TeX, for the MathJax preview. The grammar is that of
// crates/typst-syntax/src/parser.rs
import { symbols } from '../completions/data/symbols'
import { library } from '../completions/data/library'
import { mathLibrary } from '../completions/data/math'
import {
  type CodeValue,
  delimiters,
  Lexer,
  type Token,
  Unsupported,
} from './lexer'
import {
  accents,
  charTex,
  delimiterTex,
  integrals,
  invisible,
  isRelation,
  largeOperators,
  operator,
  spaces,
  textTex,
} from './tex'

// bounds the recursion here and in MathJax
const maxDepth = 64
const maxLength = 20000

type Node = {
  tex: string
  height: number
  /** The items of a sequence, or what is between delimiters. */
  items?: Node[]
  type?: 'seq' | 'align' | 'break' | 'code' | 'string'
  /** A single TeX atom, attachments need no braces around it. */
  atom?: boolean
  /** Delimiters around it grow with \left and \right. */
  tall?: boolean
  /** The character of a symbol. */
  char?: string
  /** Where attachments go: `large` leaves it to TeX. */
  limits?: 'large' | 'relation' | 'always'
  fence?: { open: string; close: string; syntactic: boolean }
  /** `mid(..)`: what goes between delimiters. */
  mid?: string
  code?: CodeValue
  /** The text of a string. */
  value?: string
  /** A line break between delimiters, which only `/`, `^` and `_` remove. */
  broken?: boolean
  /** White space comes before it. */
  trivia?: boolean
}

const node = (tex: string, props: Partial<Node> = {}): Node => ({
  tex,
  height: 1,
  ...props,
})

// a node that holds other ones
const around = (
  tex: string,
  children: (Node | undefined)[],
  props: Partial<Node> = {}
): Node => {
  let height = 0
  let tall = false
  for (const child of children) {
    if (!child) continue
    height = Math.max(height, child.height)
    tall ||= Boolean(child.tall)
  }
  if (++height > maxDepth) throw new Unsupported()
  return { tex, height, tall, ...props }
}

const flatten = (items: Node[], into: Node[] = []) => {
  for (const item of items) {
    if (item.type === 'seq') flatten(item.items!, into)
    else into.push(item)
  }
  return into
}

// \left..\right would otherwise get the spacing of an inner atom
const spacedFence = (item: Node): Node =>
  item.fence && item.tall
    ? { ...item, tex: `\\mathopen{}${item.tex}\\mathclose{}` }
    : item

// Typst keeps a space of the source next to text and fences, unless the other
// side has a spacing of its own
const spaceBetween = (left: Node, right: Node) => {
  const spaced = (item: Node) =>
    item.type === 'string' || /^[|‖⦀]$/.test(item.char ?? '')
  const own = (item: Node) =>
    item.limits === 'relation' || /^[+−±∓×⋅÷,;:.]$/.test(item.char ?? '')
  return (spaced(left) || spaced(right)) && !own(left) && !own(right)
}

const join = (items: Node[]) => {
  const parts: string[] = []
  let previous: Node | undefined
  for (const item of items) {
    if (item.type === 'align' || item.type === 'break' || item.broken) {
      throw new Unsupported()
    }
    if (item.trivia && previous && spaceBetween(previous, item)) {
      parts.push('\\ ')
    }
    parts.push(spacedFence(item).tex)
    previous = item
  }
  return parts.join(' ')
}

const group = (items: Node[]): Node => {
  const flat = flatten(items)
  if (flat.some(item => item.type === 'align' || item.type === 'break')) {
    return around(layout(flat), flat, { atom: true, tall: true })
  }
  return flat.length === 1 ? flat[0] : around(join(flat), flat)
}

const braced = (item: Node) =>
  item.atom || item.fence ? item.tex : `{${item.tex}}`

const symbol = (char: string): Node => {
  const value = char.replace(invisible, '')
  if (Object.hasOwn(largeOperators, value)) {
    return node(largeOperators[value], {
      atom: true,
      tall: true,
      limits: 'large',
      char: value,
    })
  }
  if (Object.hasOwn(integrals, value)) {
    return node(integrals[value], { atom: true, tall: true, char: value })
  }
  return node(charTex(value), {
    atom: Array.from(value).length === 1,
    limits: isRelation(value) ? 'relation' : undefined,
    char: value,
  })
}

// `arrow.long.r` is `arrow.r.long`: the first name with all the modifiers
let symbolIndex: Map<string, [string[], string][]> | undefined

const findSymbol = (name: string): string | null => {
  if (Object.hasOwn(symbols, name)) return symbols[name]
  if (!symbolIndex) {
    symbolIndex = new Map()
    for (const [key, char] of Object.entries(symbols)) {
      const [base, ...modifiers] = key.split('.')
      const list = symbolIndex.get(base)
      if (list) list.push([modifiers, char])
      else symbolIndex.set(base, [[modifiers, char]])
    }
  }
  const [base, ...wanted] = name.split('.')
  if (wanted.length > 4) return null
  let best: [string[], string] | undefined
  for (const variant of symbolIndex.get(base) ?? []) {
    if (
      wanted.every(modifier => variant[0].includes(modifier)) &&
      (!best || variant[0].length < best[0].length)
    ) {
      best = variant
    }
  }
  return best?.[1] ?? null
}

let libraryNames: Set<string> | undefined

/**
 * Whether math knows `name`: a symbol, function, operator or spacing word, or
 * from the standard library, with any field of it.
 */
export function isMathName(name: string): boolean {
  const short = name.startsWith('math.') ? name.slice(5) : name
  if (short.startsWith('sym.')) return findSymbol(short.slice(4)) !== null
  libraryNames ??= new Set(
    [...mathLibrary, ...library].map(entry => entry.name)
  )
  return (
    libraryNames.has(short.split('.')[0]) ||
    Object.hasOwn(spaces, short) ||
    operator(short) !== null ||
    findSymbol(short) !== null
  )
}

// a name that is not called
const named = (name: string): Node => {
  const short = name.startsWith('math.') ? name.slice(5) : name
  if (short.startsWith('sym.')) {
    const char = findSymbol(short.slice(4))
    if (char === null) throw new Unsupported()
    return symbol(char)
  }
  if (Object.hasOwn(spaces, short)) return node(spaces[short], { atom: true })
  if (short === 'dif' || short === 'Dif') {
    return node(`\\mathop{}\\!\\mathrm{${short === 'dif' ? 'd' : 'D'}}`)
  }
  const op = operator(short)
  if (op) {
    return node(op.tex, {
      atom: true,
      limits: op.limits ? 'large' : undefined,
    })
  }
  const char = findSymbol(short)
  if (char === null) throw new Unsupported()
  return symbol(char)
}

// MathJax draws some delimiters badly as characters
const plain = (char: string) =>
  char && '⌊⌋⌈⌉'.includes(char) ? delimiterTex(char)! : charTex(char)

const fence = (
  open: string,
  close: string,
  items: Node[],
  { syntactic = false, scaled = false, small = false } = {}
): Node => {
  const flat = flatten(items)
  const stretched = [open, close].map(char => (char ? delimiterTex(char) : '.'))
  const tall =
    !small &&
    !stretched.includes(null) &&
    (scaled || flat.some(item => item.tall || item.mid))
  const inner = layout(
    tall
      ? flat.map(item => (item.mid ? { ...item, tex: item.mid } : item))
      : flat
  )
  const tex = tall
    ? `\\left${stretched[0]} ${inner} \\right${stretched[1]}`
    : `${plain(open)} ${inner} ${plain(close)}`
  return around(tex, flat, {
    tall,
    broken: flat.some(item => item.type === 'break' || item.broken),
    items: flat,
    fence: { open, close, syntactic },
  })
}

// `/`, `^`, `_` and roots drop the parentheses around their operands
const unparen = (item: Node) =>
  item.fence?.syntactic && item.fence.open === '(' && item.fence.close === ')'
    ? group(item.items!)
    : item

type Attachments = Partial<
  Record<'t' | 'b' | 'tl' | 'bl' | 'tr' | 'br', Node>
> & { primes?: number }

const attach = (base: Node, parts: Attachments): Node => {
  const { t, b, tl, bl, tr, br, primes = 0 } = parts
  if (primes > 20) throw new Unsupported()
  const prime = Array(primes).fill('\\prime').join(' ')
  const scripts = (sub?: string, sup?: string) =>
    (sub ? `_{${sub}}` : '') + (sup ? `^{${sup}}` : '')
  const above = (...list: (string | undefined)[]) =>
    list.filter(Boolean).join(' ')

  let tex = braced(base)
  // with something at the top right, `t` and `b` stay above and below
  const over = !base.limits && t && tr
  const under = !base.limits && b && br
  if (over) tex = `\\overset{${t.tex}}{${tex}}`
  if (under) tex = `\\underset{${b.tex}}{${tex}}`
  if (over || under) tex = `{${tex}}`
  if (base.limits === 'relation' || base.limits === 'always') {
    if (t || b) {
      // a relation has limits in display equations only
      const limits = base.limits === 'always' ? '\\limits' : ''
      tex = `\\mathop{${base.tex}}${limits}${scripts(b?.tex, t?.tex)}`
      if (base.limits === 'relation') tex = `\\mathrel{${tex}}`
      if (br || prime || tr) tex = `{${tex}}`
    }
    tex += scripts(br?.tex, above(prime, tr?.tex))
  } else if (base.limits === 'large' && (tr || br)) {
    tex += scripts(b?.tex, t?.tex)
    tex = `{${tex}}${scripts(br?.tex, above(prime, tr?.tex))}`
  } else {
    tex += scripts(
      above(under ? undefined : b?.tex, br?.tex),
      above(prime, tr?.tex, over ? undefined : t?.tex)
    )
  }
  if (tl || bl) tex = `{}${scripts(bl?.tex, tl?.tex)} ${tex}`

  return around(tex, [base, t, b, tl, bl, tr, br], { tall: true })
}

type Arg = { items: Node[]; code?: CodeValue }

type Args = {
  positional: Arg[]
  /** Set when there are semicolons. */
  rows: Arg[][] | null
  named: Map<string, Arg>
}

const content = (arg: Arg | undefined) => {
  if (!arg) throw new Unsupported()
  return arg.code ? embedded(arg.code) : group(arg.items)
}

// the value of an argument as code: `#"["`, `"["`, `#none`, `#1`
const value = (arg: Arg | undefined): CodeValue | undefined => {
  if (!arg) return undefined
  if (arg.code) return arg.code
  if (arg.items.length !== 1) return undefined
  const [first] = arg.items
  if (first.type === 'string') return { type: 'string', value: first.value! }
  if (first.char) return { type: 'string', value: first.char }
  return undefined
}

// the positional arguments, when there are `min` to `max` of them, and only
// the given named ones
const take = (args: Args, min: number, max = min, names: string[] = []) => {
  if (
    args.rows ||
    args.positional.length < min ||
    args.positional.length > max
  ) {
    throw new Unsupported()
  }
  for (const name of args.named.keys()) {
    if (!names.includes(name)) throw new Unsupported()
  }
  return args.positional.map(content)
}

const boolean = (arg: Arg | undefined, fallback: boolean) => {
  if (!arg) return fallback
  const code = value(arg)
  if (code?.type !== 'bool') throw new Unsupported()
  return code.value
}

// alignment points line up across the rows, which an `aligned` per cell cannot
const cell = (arg: Arg) => {
  if (arg.items.some(item => item.type === 'align')) throw new Unsupported()
  return content(arg)
}

const separated = (items: Node[]) =>
  items.flatMap((item, i) => (i ? [node(','), item] : [item]))

const command = (name: string, body: Node, props: Partial<Node> = {}) =>
  around(`${name}{${body.tex}}`, [body], { atom: true, ...props })

const pairs: Record<string, string> = {
  ...delimiters,
  '|': '|',
  '‖': '‖',
  '⦀': '⦀',
  '⦙': '⦙',
  '⦚': '⦚',
}

// the `delim` of vec, mat and cases
const delimiterPair = (
  arg: Arg | undefined,
  fallback: [string, string]
): [string, string] => {
  if (!arg) return fallback
  const code = value(arg)
  if (code?.type === 'none') return ['', '']
  if (code?.type === 'array' && code.value.length === 2) {
    const [open, close] = code.value.map(item => {
      if (item.type === 'none') return ''
      if (item.type !== 'string') throw new Unsupported()
      return item.value
    })
    return [open, close]
  }
  if (code?.type !== 'string') throw new Unsupported()
  const char = code.value
  if (Object.hasOwn(pairs, char)) return [char, pairs[char]]
  const open = Object.keys(pairs).find(key => pairs[key] === char)
  if (!open) throw new Unsupported()
  return [char, open]
}

const columnAlign = (arg: Arg | undefined, fallback: string) => {
  if (!arg) return fallback
  const code = value(arg)
  const align =
    code?.type === 'name' &&
    { left: 'l', center: 'c', right: 'r', start: 'l', end: 'r' }[code.value]
  if (!align) throw new Unsupported()
  return align
}

// column numbers of `augment`, counted from the end when negative
const lines = (code: CodeValue | undefined, count: number) => {
  if (!code || code.type === 'none') return []
  const list = code.type === 'array' ? code.value : [code]
  return list.map(item => {
    if (item.type !== 'number' || item.unit || Math.abs(item.value) > count) {
      throw new Unsupported()
    }
    return item.value < 0 ? count + item.value : item.value
  })
}

const splitOn = (items: Node[], type: 'align' | 'break') => {
  const parts: Node[][] = [[]]
  for (const item of items) {
    if (item.type === type) parts.push([])
    else parts[parts.length - 1].push(item)
  }
  return parts
}

// rows with alignment points: the columns are right and left aligned in turn
const aligned = (rows: Node[][]) => {
  const cells = rows.map(row => splitOn(row, 'align'))
  const columns = Math.max(...cells.map(row => row.length))
  if (columns > 20 || rows.length > 100) throw new Unsupported()
  // a space before `&` is one before the next column
  const body = rows
    .map((row, i) => {
      const leading: string[] = []
      let space = false
      let previous: Node | undefined
      let column = 0
      for (const item of row) {
        if (item.type === 'align') {
          space ||= Boolean(item.trivia)
          column++
          continue
        }
        if (space && previous && spaceBetween(previous, item)) {
          leading[column] = '\\ '
        }
        space = false
        previous = item
      }
      return cells[i]
        .map((items, j) => (leading[j] ?? '') + join(items))
        .join(' & ')
    })
    .join(' \\\\ ')
  return `\\begin{alignedat}{${Math.ceil(columns / 2)}} ${body} \\end{alignedat}`
}

// the whole equation, or the lines of an argument
const layout = (items: Node[]) => {
  const flat = flatten(items)
  const rows = splitOn(flat, 'break')
  const hasAlign = flat.some(item => item.type === 'align')
  if (rows.length > 1 && rows[rows.length - 1].length === 0) rows.pop()
  if (hasAlign) return aligned(rows)
  if (rows.length === 1) return join(rows[0])
  return `\\begin{gathered} ${rows.map(join).join(' \\\\ ')} \\end{gathered}`
}

const delimited = (open: string, body: string, close: string) => {
  const left = open ? delimiterTex(open) : '.'
  const right = close ? delimiterTex(close) : '.'
  if (left === null || right === null) throw new Unsupported()
  return `\\left${left} ${body} \\right${right}`
}

const matrix = (
  rows: Node[][],
  [open, close]: [string, string],
  align: string,
  vlines: number[] = [],
  hlines: number[] = []
): Node => {
  const columns = Math.max(0, ...rows.map(row => row.length))
  if (columns > 50 || rows.length > 100) throw new Unsupported()
  const body = rows
    .map((row, i) => {
      const cells = Array.from({ length: columns }, (_, j) => row[j]?.tex ?? '')
      return (hlines.includes(i) ? '\\hline ' : '') + cells.join(' & ')
    })
    .concat(hlines.includes(rows.length) ? ['\\hline'] : [])
    .join(' \\\\ ')
  const gap = (width: string) => `@{\\hspace{${width}}}`
  let spec = '@{}'
  for (let i = 0; i <= columns; i++) {
    const inner = i > 0 && i < columns
    if (vlines.includes(i)) {
      spec += inner ? `${gap('0.25em')}|${gap('0.25em')}` : '|'
    } else if (inner) spec += gap('0.5em')
    if (i < columns) spec += align
  }
  const table = `\\begin{array}{${spec}@{}} ${body} \\end{array}`
  const tex = open || close ? delimited(open, table, close) : table
  return around(tex, rows.flat(), { tall: true, atom: true })
}

// delimiters made no larger than the usual ones: `size: #50%`
const isSmall = (arg: Arg | undefined) => {
  const code = value(arg)
  return code?.type === 'number' && code.unit === '%' && code.value <= 100
}

const sized =
  (open: string, close: string) =>
  (args: Args): Node => {
    const [body] = take(args, 1, 1, ['size'])
    const size = args.named.get('size')
    const small = isSmall(size)
    return fence(open, close, [body], { scaled: Boolean(size), small })
  }

const overUnder =
  (name: string, script: '^' | '_') =>
  (args: Args): Node => {
    const [body, label] = take(args, 1, 2)
    let tex = `${name}{${body.tex}}`
    if (label) tex += `${script}{${label.tex}}`
    return around(tex, [body, label], { tall: true })
  }

const styled =
  (name: string, names: string[] = []) =>
  (args: Args): Node => {
    const [body] = take(args, 1, 1, names)
    return command(name, body, { limits: body.limits && 'large' })
  }

const sizedStyle =
  (name: string) =>
  (args: Args): Node => {
    const [body] = take(args, 1, 1, ['cramped'])
    return around(`{${name} ${body.tex}}`, [body], { atom: true })
  }

const accented = (body: Node, char: string): Node => {
  if (!Object.hasOwn(accents, char)) throw new Unsupported()
  const [short, wide] = accents[char]
  const single = body.atom && !body.tall
  return command(single ? short : wide, body, { tall: true })
}

const classes: Record<string, string> = {
  normal: '\\mathord',
  alphabetic: '\\mathord',
  unary: '\\mathord',
  vary: '\\mathord',
  fence: '\\mathord',
  special: '\\mathord',
  large: '\\mathop',
  binary: '\\mathbin',
  relation: '\\mathrel',
  opening: '\\mathopen',
  closing: '\\mathclose',
  punctuation: '\\mathpunct',
}

const functions: Record<string, (args: Args) => Node> = {
  frac: args => {
    const [num, denom] = take(args, 2, 2, ['style'])
    const style = value(args.named.get('style'))
    if (style?.type === 'string' && style.value === 'horizontal') {
      return around(`${braced(num)} / ${braced(denom)}`, [num, denom])
    }
    if (args.named.has('style') && style?.type !== 'string') {
      throw new Unsupported()
    }
    if (style?.type === 'string' && style.value !== 'vertical') {
      throw new Unsupported()
    }
    return around(`\\frac{${num.tex}}{${denom.tex}}`, [num, denom], {
      atom: true,
      tall: true,
    })
  },
  binom: args => {
    const [upper, ...lower] = take(args, 2, 20)
    const bottom = group(separated(lower))
    return around(`\\binom{${upper.tex}}{${bottom.tex}}`, [upper, bottom], {
      atom: true,
      tall: true,
    })
  },
  sqrt: args => {
    const [body] = take(args, 1)
    return command('\\sqrt', body, { tall: true })
  },
  root: args => {
    const list = take(args, 1, 2)
    const body = list[list.length - 1]
    const index = list.length === 2 ? list[0] : undefined
    const option = index ? `[{${index.tex}}]` : ''
    const height = Math.max(body.height, index?.height ?? 0) + 1
    if (height > maxDepth) throw new Unsupported()
    return command(`\\sqrt${option}`, body, { tall: true, height })
  },
  abs: sized('|', '|'),
  norm: sized('‖', '‖'),
  floor: sized('⌊', '⌋'),
  ceil: sized('⌈', '⌉'),
  round: sized('⌊', '⌉'),
  lr: args => {
    if (args.rows || args.positional.length === 0) throw new Unsupported()
    for (const name of args.named.keys()) {
      if (name !== 'size') throw new Unsupported()
    }
    const items = args.positional.flatMap((arg, i) => [
      ...(i ? [node(',')] : []),
      ...(arg.code ? [embedded(arg.code)] : flatten(arg.items)),
    ])
    const scaled = true
    const small = isSmall(args.named.get('size'))
    if (items.length === 1 && items[0].fence) {
      const { open, close } = items[0].fence
      return fence(open, close, items[0].items!, { scaled, small })
    }
    const isDelimiter = (item: Node) =>
      item.char &&
      (Object.hasOwn(pairs, item.char) ||
        Object.values(pairs).includes(item.char))
        ? item.char
        : ''
    const open = isDelimiter(items[0])
    const close = items.length > 1 ? isDelimiter(items[items.length - 1]) : ''
    if (!open && !close) return group(items)
    const inner = items.slice(open ? 1 : 0, close ? -1 : undefined)
    return fence(open, close, inner, { scaled, small })
  },
  mid: args => {
    const [body] = take(args, 1)
    if (!body.char) throw new Unsupported()
    const middle = delimiterTex(body.char)
    if (middle === null) return body
    return node(body.tex, { mid: `\\mathrel{}\\middle${middle}\\mathrel{}` })
  },
  vec: args => {
    const names = ['delim', 'align', 'gap']
    take(args, 0, 100, names)
    return matrix(
      args.positional.map(arg => [cell(arg)]),
      delimiterPair(args.named.get('delim'), ['(', ')']),
      columnAlign(args.named.get('align'), 'c')
    )
  },
  mat: args => {
    const names = ['delim', 'align', 'augment', 'gap', 'row-gap', 'column-gap']
    for (const name of args.named.keys()) {
      if (!names.includes(name)) throw new Unsupported()
    }
    const rows = (args.rows ?? [args.positional]).map(row => row.map(cell))
    let vlines: number[] = []
    let hlines: number[] = []
    const augment = args.named.get('augment')
    if (augment) {
      const code = value(augment)
      if (!code) throw new Unsupported()
      const columns = Math.max(0, ...rows.map(row => row.length))
      if (code.type === 'dict') {
        const { hline, vline, stroke, ...rest } = code.value
        if (Object.keys(rest).length) throw new Unsupported()
        vlines = lines(vline, columns)
        hlines = lines(hline, rows.length)
      } else if (code.type === 'number') {
        vlines = lines(code, columns)
      } else if (code.type !== 'none') {
        throw new Unsupported()
      }
    }
    return matrix(
      rows,
      delimiterPair(args.named.get('delim'), ['(', ')']),
      columnAlign(args.named.get('align'), 'c'),
      vlines,
      hlines
    )
  },
  cases: args => {
    if (args.rows) throw new Unsupported()
    for (const name of args.named.keys()) {
      if (!['delim', 'reverse', 'gap'].includes(name)) throw new Unsupported()
    }
    const [open, close] = delimiterPair(args.named.get('delim'), ['{', '}'])
    const reverse = boolean(args.named.get('reverse'), false)
    const rows = args.positional.map(arg => flatten(arg.items))
    let table: string
    if (rows.some(row => row.some(item => item.type === 'align'))) {
      table = aligned(rows)
    } else {
      const body = rows.map(join).join(' \\\\ ')
      table = `\\begin{array}{@{}l@{}} ${body} \\end{array}`
    }
    const tex = delimited(reverse ? '' : open, table, reverse ? close : '')
    return around(tex, rows.flat(), { tall: true, atom: true })
  },
  accent: args => {
    const [body, mark] = take(args, 2, 2, ['size', 'dotless'])
    const char = mark.char ?? mark.value
    if (!char) throw new Unsupported()
    return accented(body, char)
  },
  overline: args => command('\\overline', take(args, 1)[0], { tall: true }),
  underline: args => command('\\underline', take(args, 1)[0], { tall: true }),
  overbrace: overUnder('\\overbrace', '^'),
  underbrace: overUnder('\\underbrace', '_'),
  overparen: overUnder('\\overparen', '^'),
  underparen: overUnder('\\underparen', '_'),
  cancel: args => {
    const names = ['inverted', 'cross', 'length', 'angle', 'stroke']
    const [body] = take(args, 1, 1, names)
    if (args.named.has('angle')) throw new Unsupported()
    const name = boolean(args.named.get('cross'), false)
      ? '\\xcancel'
      : boolean(args.named.get('inverted'), false)
        ? '\\bcancel'
        : '\\cancel'
    return command(name, body, { tall: body.tall })
  },
  attach: args => {
    const names = ['t', 'b', 'tl', 'bl', 'tr', 'br']
    const [base] = take(args, 1, 1, names)
    const parts: Attachments = {}
    for (const [name, arg] of args.named) {
      if (value(arg)?.type !== 'none') {
        parts[name as 't'] = content(arg)
      }
    }
    return attach(base, parts)
  },
  limits: args => {
    const [body] = take(args, 1, 1, ['inline'])
    return { ...body, limits: 'always' }
  },
  scripts: args => {
    const [body] = take(args, 1)
    if (body.limits !== 'large') return { ...body, limits: undefined }
    return { ...body, tex: `${body.tex}\\nolimits`, limits: undefined }
  },
  stretch: args => {
    const [body] = take(args, 1, 1, ['size'])
    const arrows: Record<string, string> = {
      '→': '\\xrightarrow',
      '←': '\\xleftarrow',
      '↔': '\\xleftrightarrow',
      '⇒': '\\xRightarrow',
      '⇐': '\\xLeftarrow',
      '⇔': '\\xLeftrightarrow',
      '↦': '\\xmapsto',
      '↠': '\\xtwoheadrightarrow',
      '=': '\\xlongequal',
    }
    const name = body.char ? arrows[body.char] : undefined
    if (name) {
      return node(`${name}{\\hspace{2em}}`, {
        limits: 'relation',
        char: body.char,
        value: name,
      })
    }
    if (args.named.has('size')) throw new Unsupported()
    return body
  },
  op: args => {
    const [body] = take(args, 1, 1, ['limits'])
    if (body.value === undefined || /[{}$\\%#&^_~]/.test(body.value)) {
      throw new Unsupported()
    }
    const limits = boolean(args.named.get('limits'), false)
    return node(`\\operatorname${limits ? '*' : ''}{${body.value}}`, {
      atom: true,
      limits: limits ? 'large' : undefined,
    })
  },
  class: args => {
    const [name, body] = take(args, 2)
    if (!name.value || !Object.hasOwn(classes, name.value)) {
      throw new Unsupported()
    }
    return command(classes[name.value], body, {
      limits:
        name.value === 'relation'
          ? 'relation'
          : name.value === 'large'
            ? 'large'
            : undefined,
    })
  },
  cal: styled('\\mathcal'),
  scr: styled('\\mathscr'),
  frak: styled('\\mathfrak'),
  bb: styled('\\mathbb'),
  sans: styled('\\mathsf'),
  mono: styled('\\mathtt'),
  serif: styled('\\mathrm'),
  upright: styled('\\mathrm'),
  italic: styled('\\mathit'),
  bold: styled('\\boldsymbol'),
  display: sizedStyle('\\displaystyle'),
  inline: sizedStyle('\\textstyle'),
  script: sizedStyle('\\scriptstyle'),
  sscript: sizedStyle('\\scriptscriptstyle'),
}

// `name(..)`
const call = (name: string, args: Args): Node => {
  const short = name.startsWith('math.') ? name.slice(5) : name
  if (Object.hasOwn(functions, short)) return functions[short](args)
  const callee = named(name)
  const char = callee.char
  if (char && !spaces[short]) {
    // a symbol that is an accent or a delimiter is also a function
    if (Object.hasOwn(accents, char)) {
      const [body] = take(args, 1, 1, ['size', 'dotless'])
      return accented(body, char)
    }
    if (Object.hasOwn(pairs, char)) return sized(char, pairs[char])(args)
  }
  // what is not a function is shown in front of its arguments
  if (args.rows || args.named.size) throw new Unsupported()
  const list = separated(args.positional.map(content))
  return around(`${callee.tex} ${spacedFence(fence('(', ')', list)).tex}`, [
    callee,
    ...list,
  ])
}

// the value of `#...` in the equation
const embedded = (code: CodeValue): Node => {
  switch (code.type) {
    case 'string':
      return node(textTex(code.value), { type: 'string', value: code.value })
    case 'number':
      if (code.unit) break
      return node(`\\text{${code.value}}`)
    case 'none':
      return node('{}')
    case 'name':
      if (code.value.startsWith('sym.')) return named(code.value)
      break
    case 'call': {
      const [amount] = code.args
      if (code.name !== 'h' || amount?.type !== 'number') break
      if (!['pt', 'mm', 'cm', 'in', 'em'].includes(amount.unit)) break
      return node(`\\hspace{${amount.value}${amount.unit}}`)
    }
  }
  throw new Unsupported()
}

const precedence = { '/': 1, _: 2, '^': 2, primes: 2, '!': 3 }

type Stop = (token: Token) => boolean

class Parser {
  private lexer: Lexer
  private token: Token | undefined
  private depth = 0

  constructor(source: string) {
    this.lexer = new Lexer(source)
  }

  private peek() {
    return (this.token ??= this.lexer.next())
  }

  private eat() {
    const token = this.peek()
    this.token = undefined
    return token
  }

  exprs(stop: Stop) {
    const items: Node[] = []
    while (true) {
      const token = this.peek()
      if (token.type === 'end' || stop(token)) return items
      const item = this.expr(0)
      items.push(token.trivia ? { ...item, trivia: true } : item)
    }
  }

  private expr(minPrecedence: number, chain: string[] = []): Node {
    if (++this.depth > maxDepth) throw new Unsupported()
    let [item, continuable] = this.atom(minPrecedence)

    // `a(b)/c` is `(a(b))/c`
    let next = this.peek()
    if (
      continuable &&
      minPrecedence <= 2 &&
      next.type === 'open' &&
      !next.trivia
    ) {
      const group = this.delimited()
      item = around(`${item.tex} ${spacedFence(group).tex}`, [item, group])
    }

    while (true) {
      next = this.peek()
      const type = next.type as keyof typeof precedence
      if (chain.includes(type) || !Object.hasOwn(precedence, type)) break
      if ((type === 'primes' || type === '!') && next.trivia) break
      if (precedence[type] < minPrecedence) break
      this.eat()

      if (type === '!') {
        item = around(`${item.tex} !`, [item])
      } else if (type === '/') {
        const num = unparen(item)
        const denom = unparen(this.expr(2))
        item = around(`\\frac{${num.tex}}{${denom.tex}}`, [num, denom], {
          atom: true,
          tall: true,
        })
      } else {
        item = this.attachments(item, next, chain)
      }
    }
    this.depth--
    return item
  }

  // `_`, `^` and primes, which go together
  private attachments(base: Node, first: Token, stop: string[]): Node {
    const parts: Attachments = {}
    let chain = ['_', '^'].filter(type => type !== first.type)
    const operand = (type: string) => {
      const value = unparen(this.expr(2, chain))
      parts[type === '_' ? 'b' : 't'] = value
    }
    if (first.type === 'primes') parts.primes = first.text.length
    else operand(first.type)

    if (!(first.type === 'primes' && stop.includes(this.peek().type))) {
      while (chain.includes(this.peek().type)) {
        const { type } = this.eat()
        chain = chain.filter(other => other !== type)
        operand(type)
      }
    }

    // primes of a stretched arrow and the like
    if (base.value && base.tex.endsWith('{\\hspace{2em}}')) {
      const { t, b, ...rest } = parts
      if ((t || b) && !Object.values(rest).some(Boolean)) {
        const below = b ? `[{${b.tex}}]` : ''
        const above = t?.tex ?? '\\hspace{2em}'
        return around(`${base.value}${below}{${above}}`, [t, b], {
          tall: true,
        })
      }
    }
    return attach(base, parts)
  }

  private atom(minPrecedence: number): [Node, boolean] {
    if (this.peek().type === 'open') return [this.delimited(), false]
    const token = this.eat()
    const { type, text } = token
    switch (type) {
      case 'ident': {
        const next = this.peek()
        if (
          minPrecedence <= 2 &&
          next.type === 'open' &&
          next.text === '(' &&
          !next.trivia
        ) {
          return [call(text, this.args()), false]
        }
        return [named(text), true]
      }
      case 'text': {
        const item = /^\p{N}/u.test(text)
          ? node(text, { char: undefined })
          : symbol(text)
        return [item, /^\p{Alphabetic}$/u.test(text)]
      }
      case 'shorthand':
        return [symbol(text), false]
      case 'escape':
        return [node(charTex(text), { atom: true, char: text }), true]
      case 'string':
        return [
          node(textTex(text), { type: 'string', value: text, atom: true }),
          true,
        ]
      case 'primes':
        return [attach(node('{}'), { primes: text.length }), true]
      case 'code': {
        const code = token.code!
        return [{ ...embedded(code), code }, false]
      }
      case 'root': {
        const body = unparen(this.expr(2))
        const index = text === '∛' ? '[3]' : text === '∜' ? '[4]' : ''
        return [command(`\\sqrt${index}`, body, { tall: true }), false]
      }
      case '&':
        return [node('&', { type: 'align' }), false]
      case 'break':
        return [node('\\\\', { type: 'break' }), false]
      case 'close':
      case ',':
      case ';':
      case '!':
        return [symbol(text), false]
    }
    throw new Unsupported()
  }

  private delimited(): Node {
    const open = this.eat()
    const items = this.exprs(token => token.type === 'close')
    const next = this.peek()
    if (next.type !== 'close') {
      const all = [symbol(open.text), ...items]
      return around('', all, { type: 'seq', items: all })
    }
    this.eat()
    return fence(open.text, next.text, items, { syntactic: true })
  }

  private args(): Args {
    this.eat()
    const positional: Arg[] = []
    const rows: Arg[][] = []
    const namedArgs = new Map<string, Arg>()
    let row: Arg[] = []
    const closing = (token: Token) =>
      token.type === 'close' && token.text === ')'
    while (true) {
      // before any token is read, `name:` is not made of them
      const name = this.lexer.namedArgument()
      if (name === null && closing(this.peek())) break
      const separator = (token: Token) =>
        token.type === ',' || token.type === ';' || closing(token)
      // the value of a named argument may be code that shows nothing
      let code: CodeValue | undefined
      if (name !== null && this.peek().type === 'code') {
        code = this.eat().code
        if (!separator(this.peek())) throw new Unsupported()
      }
      const items = this.exprs(separator)
      const arg: Arg = { items, code }
      if (name !== null) {
        if ((!code && !items.length) || namedArgs.has(name)) {
          throw new Unsupported()
        }
        namedArgs.set(name, arg)
      } else {
        positional.push(arg)
        row.push(arg)
      }
      const next = this.peek()
      if (next.type === 'end') throw new Unsupported()
      if (closing(next)) break
      this.eat()
      if (next.type === ';') {
        rows.push(row)
        row = []
      }
    }
    this.eat()
    if (rows.length && row.length) rows.push(row)
    return { positional, rows: rows.length ? rows : null, named: namedArgs }
  }
}

/**
 * The TeX for MathJax of `source`, the text between the dollar signs, or `null`
 * when it holds something that cannot be shown faithfully.
 */
export function typstMathToLatex(source: string): string | null {
  if (source.length > maxLength) return null
  try {
    const items = new Parser(source).exprs(() => false)
    return items.length ? layout(items) : null
  } catch {
    // `Unsupported`; the preview never breaks the editor over anything else
    return null
  }
}
