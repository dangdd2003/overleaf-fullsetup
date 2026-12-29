// Writes library.ts, math.ts and methods.ts of the Typst completions from the
// source of Typst and its binary. For a new release, from services/web:
//
//   node scripts/typst/generate-completion-data.mjs <typst source> <typst> \
//     0.12.0=<binary> 0.13.1=<binary> 0.14.2=<binary>
//
// and then, from overleaf/:
//
//   yarn prettier --no-config --no-semi --single-quote --arrow-parens avoid \
//     --trailing-comma es5 --write 'services/web/frontend/js/features/source-editor/languages/typst/completions/data/{library,math,methods}.ts'
//
// The older binaries, oldest first, mark what is newer than the first of them.
// All corrections by hand are in this file and in completion-info.json (the
// sentence shown next to each name): change them there, not in the output.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const [source, typst, ...older] = process.argv.slice(2)
const OUT = path.join(
  import.meta.dirname,
  '../../frontend/js/features/source-editor/languages/typst/completions/data'
)
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'typst-data-'))
// Also on a failure half way
process.on('exit', () => fs.rmSync(TMP, { recursive: true, force: true }))
const HTML = ['--features', 'html']

function run(binary, code, args = []) {
  const file = path.join(TMP, 'in.typ')
  fs.writeFileSync(file, `#metadata(${code}) <out>`)
  return execFileSync(
    binary,
    ['query', ...args, file, '<out>', '--field', 'value', '--one'],
    { stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 1 << 24 }
  ).toString()
}

/* The Rust source */

function block(src, from, open, close) {
  let i = src.indexOf(open, from)
  let depth = 0
  const start = i
  for (; i < src.length; i++) {
    if (src.startsWith('//', i)) {
      const end = src.indexOf('\n', i)
      i = end < 0 ? src.length : end
    } else if (src[i] === '"') {
      for (i++; src[i] !== '"'; i++) {
        if (i >= src.length) throw new Error('Unclosed string in the source')
        if (src[i] === '\\') i++
      }
    } else if (src[i] === "'" && src[i + 2] === "'") {
      i += 2
    } else if (src[i] === open) {
      depth++
    } else if (src[i] === close && --depth === 0) {
      break
    }
  }
  return [start + 1, i]
}

// Splits at the commas of the top level
function split(s) {
  const out = []
  let depth = 0
  let current = ''
  for (let i = 0; i < s.length; i++) {
    const c = s[i]
    if (s.startsWith('//', i)) {
      const newline = s.indexOf('\n', i)
      const end = newline < 0 ? s.length : newline
      current += s.slice(i, end + 1)
      i = end
      continue
    }
    if (c === '"') {
      let j = i + 1
      while (s[j] !== '"') {
        if (j >= s.length) throw new Error('Unclosed string in the source')
        j += s[j] === '\\' ? 2 : 1
      }
      current += s.slice(i, j + 1)
      i = j
      continue
    }
    if ('([{<'.includes(c)) depth++
    if (')]}>'.includes(c) && s[i - 1] !== '-' && s[i - 1] !== '=') depth--
    if (c === ',' && depth === 0) {
      out.push(current)
      current = ''
    } else current += c
  }
  out.push(current)
  return out.filter(x => x.trim())
}

const kebab = s =>
  s
    .replace(/_+$/, '')
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .replace(/_/g, '-')
    .toLowerCase()

const definitions = []
// Elements that a scope lists as `type TableCell;`: members, not names of std
const children = new Set()
const enums = {}
const papers = []
for (const crate of ['typst-library', 'typst-html']) {
  const root = path.join(source, 'crates', crate, 'src')
  for (const rel of fs.readdirSync(root, { recursive: true }).sort()) {
    if (!rel.endsWith('.rs')) continue
    const src = fs.readFileSync(path.join(root, rel), 'utf8')
    read(crate === 'typst-html' ? `html/${rel}` : rel, src)
  }
}

function read(rel, src) {
  const scopes = [
    ...src.matchAll(/^#\[scope\b[^\n]*\]\s*(?:\/\/[^\n]*\n)*\s*impl\s+(\w+)/gm),
  ].map(m => [m.index, block(src, m.index + m[0].length, '{', '}')[1], m[1]])
  for (const [from, to] of scopes) {
    const body = src.slice(from, to)
    for (const m of body.matchAll(/^\s*(?:pub )?type (\w+);/gm)) {
      children.add(m[1])
    }
  }
  for (const m of src.matchAll(/^[ \t]*#\[(func|elem)\b/gm)) {
    const [from, to] = block(src, m.index, '[', ']')
    const attr = src.slice(from, to)
    const rest = src.slice(to + 1)
    // Not the `type TableCell;` of a scope
    const item = rest.match(
      /^(?:\s|\/\/[^\n]*\n|#\[[^\]]*\])*(?:pub(?:\([^)]*\))? )?(fn|struct) +(\w+)/
    )
    if (!item) continue
    const [, what, rustName] = item
    const after = rest.indexOf(item[0]) + item[0].length
    const brackets = what === 'fn' ? ['(', ')'] : ['{', '}']
    const body = rest.slice(...block(rest, after, ...brackets))
    let self = false
    const params = []
    for (const part of split(body)) {
      const attrs = [...part.matchAll(/^\s*#\[(\w+)/gm)].map(a => a[1])
      const code = part
        .replace(/^\s*\/\/.*$/gm, '')
        .replace(/#\[([^[\]]|\[([^[\]]|\[[^\]]*\])*\])*\]/g, '')
        .trim()
        .replace(/\s+/g, ' ')
      if (/^&?(mut )?self(_)?\b/.test(code)) self = true
      else if (
        code &&
        !attrs.includes('internal') &&
        !attrs.includes('synthesized')
      ) {
        const colon = code.indexOf(':')
        const name = code.slice(0, colon).replace(/^pub |^mut /, '')
        const type = code
          .slice(colon + 1)
          .trim()
          .replace(/,$/, '')
        if (/&mut Engine|Tracked|^Span$|&mut Args|StyleChain/.test(type))
          continue
        params.push({ name: kebab(name), type, attrs })
      }
    }
    definitions.push({
      name:
        attr.match(/\bname = "([^"]+)"/)?.[1] ??
        kebab(what === 'struct' ? rustName.replace(/Elem$/, '') : rustName),
      // The functions of Gradient are outside of what the pattern finds
      owner:
        scopes.find(([a, b]) => m.index > a && m.index < b)?.[2] ??
        (rel === 'visualize/gradient.rs' && what === 'fn' ? 'Gradient' : null),
      elem: m[1] === 'elem',
      constructor: /\bconstructor\b/.test(attr),
      rustName,
      rel,
      self,
      params,
    })
  }
  // The strings of enums: derived, or listed in cast!
  for (const m of src.matchAll(
    /derive\([^)]*\bCast\b[^)]*\)\]\s*(?:#\[[^\]]*\]\s*)*pub enum (\w+)\s*/g
  )) {
    const body = src.slice(...block(src, m.index + m[0].length, '{', '}'))
    enums[m[1]] = split(body).flatMap(part => {
      const string = part.match(/#\[string\("([^"]*)"\)\]/)?.[1]
      const variant = part
        .replace(/^\s*(\/\/|#\[).*$/gm, '')
        .trim()
        .match(/^(\w+)$/)?.[1]
      return variant ? [string ?? kebab(variant)] : []
    })
  }
  for (const m of src.matchAll(/^cast! \{\s+(?:type )?(\w+)/gm)) {
    const body = src.slice(...block(src, m.index, '{', '}'))
    const strings = [
      ...body.matchAll(
        /^\s*(?:\/\/\/.*\n\s*)*"([^"]*)"(?:\s*\|\s*"[^"]*")*\s*=>/gm
      ),
    ].map(s => s[1])
    if (strings.length) {
      enums[m[1]] = [...new Set([...(enums[m[1]] ?? []), ...strings])]
    }
  }
  if (rel === 'layout/page.rs') {
    const at = src.indexOf('\npapers! {')
    const table = src.slice(...block(src, at, '{', '}'))
    papers.push(...[...table.matchAll(/"([^"]+)"\)/g)].map(p => p[1]))
  }
}

/* Types and values of parameters */

const q = values => values.map(v => `"${v}"`)
const words = s => s.split(' ').filter(Boolean)
const T = (types, values = []) => [words(types), values]
const S = strings => T('str', q(words(strings)))
const en = name => {
  if (!enums[name]) throw new Error(`no strings for ${name}`)
  return T('str', q(enums[name]))
}

const HORIZONTAL = words('start left center right end')
const VERTICAL = words('top horizon bottom')
const DIRS = words('ltr rtl ttb btt')
const COLORS = words(
  'black gray silver white navy blue aqua teal eastern purple fuchsia maroon red orange yellow olive green lime'
)
const NUMBERINGS = ['1', '1.', '1.1', '1.a', 'a)', '(a)', 'A.', 'i.', '(i)']

// Rust type -> what Typst calls it and what can be written for it
const TYPES = {
  Content: T('content'),
  bool: T('bool', ['true', 'false']),
  ...Object.fromEntries(
    words(
      'i64 i32 u8 u32 u64 usize NonZeroUsize NonZeroU32 NonZeroI64 Base Month'
    ).map(t => [t, T('int')])
  ),
  f64: T('float'),
  Num: T('int float'),
  DecNum: T('int float decimal'),
  ToAbs: T('int float length angle ratio fraction decimal'),
  AngleLike: T('int float angle'),
  Length: T('length'),
  'Rel<Length>': T('relative'),
  Rel: T('relative'),
  Ratio: T('ratio'),
  Angle: T('angle'),
  Spacing: T('relative fraction'),
  Sizing: T('auto relative fraction', ['auto']),
  TrackSizings: T('auto int relative fraction array', ['auto']),
  Value: T('any'),
  ToArray: T('array bytes version'),
  ToDict: T('module'),
  Array: T('array'),
  Dict: T('dictionary'),
  EcoString: T('str'),
  String: T('str'),
  Str: T('str'),
  char: T('str'),
  Func: T('function'),
  Label: T('label'),
  Bytes: T('bytes'),
  Datetime: T('datetime'),
  Selector: T('selector'),
  LocatableSelector: T('label selector location function'),
  Color: T('color'),
  Paint: T('color gradient tiling'),
  ProcessColor: T('color'),
  Stroke: T('length color gradient tiling stroke dictionary'),
  Numbering: T('str function', q([...NUMBERINGS, 'I.', '*'])),
  Alignment: T('alignment', [...HORIZONTAL, ...VERTICAL]),
  HAlignment: T('alignment', HORIZONTAL),
  OuterHAlignment: T('alignment', words('start left right end')),
  VAlignment: T('alignment', VERTICAL),
  OuterVAlignment: T('alignment', ['top', 'bottom']),
  Dir: T('direction', DIRS),
  TextDir: T('auto direction', ['auto', 'ltr', 'rtl']),
  Side: T('alignment', words('left right top bottom start end')),
  PathOrStr: T('str path'),
  DataSource: T('str path bytes'),
  BundlePath: T('str'),
  AssetData: T('str bytes'),
  Paper: () => T('str', q(papers)),
  FontList: T('str array dictionary'),
  FontStyle: () => en('FontStyle'),
  FontWeight: T(
    'int str',
    q(
      words(
        'thin extralight light regular medium semibold bold extrabold black'
      )
    )
  ),
  FontStretch: T('ratio', ['50%', '75%', '100%', '125%', '150%', '200%']),
  TextSize: T('length'),
  TopEdge: T(
    'length str',
    q(words('ascender cap-height x-height baseline bounds'))
  ),
  BottomEdge: T('length str', q(words('baseline descender bounds'))),
  Lang: S(
    'en de fr es it pt nl pl cs da sv no fi tr ru uk el ar he zh ja ko vi'
  ),
  Region: S('US GB DE FR CN TW HK BR PT CH AT'),
  WritingScript: S('latn cyrl grek arab hebr hans hant deva thai'),
  SmartQuoteDict: T('str array dictionary'),
  Costs: T('dictionary'),
  StylisticSets: T('int array'),
  Alternates: T('bool int', ['true', 'false']),
  FontFeatures: T('array dictionary'),
  FontVariations: T('dictionary'),
  NumberType: () => en('NumberType'),
  NumberWidth: () => en('NumberWidth'),
  RawContent: T('str'),
  RawSyntax: T('str path bytes array'),
  RawTheme: T('str path bytes'),
  Binding: T('alignment', ['left', 'right']),
  Parity: S('even odd'),
  PlacementScope: S('column parent'),
  Supplement: T('content function'),
  Attribution: T('content label'),
  FigureKind: T('str function', ['image', 'table', 'raw']),
  FootnoteBody: T('content label'),
  LinkTarget: T('str label location dictionary'),
  ListMarker: T('content array function'),
  OutlineIndent: T('relative function'),
  CitationForm: () => en('CitationForm'),
  CslSource: T(
    'str bytes path',
    q(
      words(
        'ieee apa chicago-author-date chicago-notes mla harvard-cite-them-right alphanumeric american-physics-society nature springer-basic vancouver gb-7714-2015-numeric'
      )
    )
  ),
  DocumentFormat: S('pdf png svg html'),
  RefForm: () => en('RefForm'),
  Linebreaks: () => en('Linebreaks'),
  JustificationLimits: T('dictionary'),
  FirstLineIndent: T('length dictionary'),
  LineNumberingScope: S('document page'),
  ImageFormat: T('str dictionary', q(words('png jpg gif webp svg pdf'))),
  ImageFit: S('cover contain stretch'),
  ImageScaling: S('smooth pixelated'),
  FillRule: () => en('FillRule'),
  CloseMode: () => en('CloseMode'),
  CurveComponent: T('content'),
  LineCap: () => en('LineCap'),
  LineJoin: () => en('LineJoin'),
  DashPattern: T(
    'str array dictionary',
    q(
      words(
        'solid dotted densely-dotted loosely-dotted dashed densely-dashed loosely-dashed dash-dotted densely-dash-dotted loosely-dash-dotted'
      )
    )
  ),
  ScaleAmount: T('ratio length'),
  BaselinePos: T('relative dictionary'),
  BlockBody: T('content function'),
  GridChild: T('content'),
  TableChild: T('content'),
  GridItem: T('content'),
  TableItem: T('content'),
  StackChild: T('relative fraction content'),
  EnumItem: T('content array'),
  ListItem: T('content'),
  TermItem: T('content array'),
  FigureCaption: T('content'),
  FootnoteElem: T('content'),
  TableElem: T('content'),
  TableCell: T('content'),
  GradientStop: T('color array'),
  WeightedColor: T('color array'),
  RatioOrAngle: T('ratio angle'),
  ColorSpace: T(
    'function',
    words('oklab oklch rgb color.linear-rgb color.hsl color.hsv cmyk luma')
  ),
  ProcessColorSpace: T('function', ['oklch', 'color.hsl', 'color.hsv']),
  RelativeTo: S('self parent'),
  Component: T('int ratio'),
  RatioComponent: T('ratio'),
  ChromaComponent: T('float ratio'),
  SpotColorantName: T('str'),
  Accent: T('str content'),
  DelimiterPair: T('str array symbol none', [
    ...q(['(', '[', '{', '|', '‖']),
    'none',
  ]),
  Augment: T('int dictionary'),
  MathClass: () => en('MathClass'),
  FracStyle: () => en('FracStyle'),
  CancelAngle: T('angle function'),
  ArtifactKind: () => en('ArtifactKind'),
  TableHeaderScope: () => en('TableHeaderScope'),
  AttachedFileRelationship: () => en('AttachedFileRelationship'),
  TodayOffset: T('int duration'),
  DisplayPattern: T('str', [
    '"[year]-[month]-[day]"',
    '"[day].[month].[year]"',
    '"[month repr:long] [day], [year]"',
    '"[hour]:[minute]:[second]"',
  ]),
  ArgumentKey: T('int str'),
  ToBytes: T('str array bytes'),
  ToDecimal: T('int float str decimal'),
  ToFloat: T('bool int float ratio str decimal'),
  ToInt: T('bool int float str decimal'),
  ToStr: T('int float str bytes label version type decimal'),
  Endianness: () => en('Endianness'),
  StrPattern: T('str regex'),
  Replacement: T('str function'),
  StrSide: T('alignment', ['start', 'end']),
  UnicodeNormalForm: S('nfc nfd nfkc nfkd'),
  Caseable: T('str content'),
  SyntaxMode: S('code markup math'),
  Delimiter: T('str'),
  RowType: T('type', ['array', 'dictionary']),
  Encoding: S('utf8'),
  PluginFunc: T('function'),
  VersionComponents: T('int array'),
  CounterKey: T('str label selector location function', [
    'page',
    'heading',
    'figure',
    'footnote',
  ]),
  CounterUpdate: T('int array function'),
  StateUpdate: T('any'),
  HtmlTag: T('str'),
  HtmlAttrs: T('dictionary'),
  SymbolVariant: T('str array'),
  Target: T('str'),
  Never: T(''),
  '&str': T('str'),
}

// What a wrapper of Rust adds to the types
const WRAPPERS = {
  Spanned: '',
  Limits: '',
  Packed: '',
  Box: '',
  Arc: '',
  Vec: '',
  Derived: '',
  Option: 'none',
  Smart: 'auto',
  Axes: 'array',
  Celled: 'array function',
  Sides: 'dictionary',
  Corners: 'dictionary',
  Margin: 'dictionary',
  OneOrMultiple: 'array',
  SpecificAlignment: '',
}

function typeOf(rust) {
  if (rust in TYPES) {
    return typeof TYPES[rust] === 'function' ? TYPES[rust]() : TYPES[rust]
  }
  const m = rust.match(/^(\w+)<(.*)>$/)
  if (!m || !(m[1] in WRAPPERS)) throw new Error(`unknown Rust type ${rust}`)
  const [outer, inner] = [m[1], split(m[2])[0].trim()]
  if (outer === 'SpecificAlignment') {
    const both = split(m[2]).flatMap(t => typeOf(t.trim())[1])
    return T('alignment', [...new Set(both)])
  }
  // The inner Option of a side means that the side is left as it is
  const [types, values] = typeOf(
    ['Sides', 'Corners', 'Margin'].includes(outer)
      ? inner.replace(/^Option<(.*)>$/, '$1')
      : inner
  )
  const extra = words(WRAPPERS[outer])
  return [
    [...new Set([...types, ...extra])],
    [
      ...new Set([
        ...values,
        ...extra.filter(t => t === 'none' || t === 'auto'),
      ]),
    ],
  ]
}

// What the source does not say, by "path.parameter". null removes it
const PARAMS = {
  'text.text': null,
  // What these take are any fields, not parameters of these names
  'function.where.fields': null,
  'function.with.arguments': null,
  'arguments.arguments': null,
  'raw.lang': {
    values: [
      ...q(words('typ typc typm py js rust c cpp java sh html css json latex')),
      'none',
    ],
  },
}
// Given by place or by name, against what the attributes say
const POSITIONAL = new Set([])
const NAMED = new Set([
  ...words('paint thickness cap join dash miter-limit').map(p => `stroke.${p}`),
  'gradient.linear.dir',
  'gradient.linear.angle',
])

function paramsOf(definition, at) {
  const params = []
  for (const param of definition.params) {
    const key = `${at}.${param.name}`
    if (PARAMS[key] === null) continue
    // In a function, Option is an argument that may be left out
    const [types, values] = typeOf(
      definition.elem ? param.type : param.type.replace(/^Option<(.*)>$/, '$1')
    )
    let positional = definition.elem
      ? param.attrs.some(a =>
          ['required', 'variadic', 'positional'].includes(a)
        )
      : !param.attrs.includes('named')
    if (POSITIONAL.has(key)) positional = true
    if (NAMED.has(key)) positional = false
    params.push({
      name: param.name,
      types,
      values,
      positional,
      ...PARAMS[key],
    })
  }
  return params
}

/* Names */

const INFO = JSON.parse(
  fs.readFileSync(
    path.join(import.meta.dirname, 'completion-info.json'),
    'utf8'
  )
)

// Rust type of a #[scope] -> the name in Typst
const OWNERS = {
  Args: 'arguments',
  Array: 'array',
  Bytes: 'bytes',
  Content: 'content',
  Datetime: 'datetime',
  Decimal: 'decimal',
  Dict: 'dictionary',
  Duration: 'duration',
  f64: 'float',
  Func: 'function',
  i64: 'int',
  Label: 'label',
  RootedPath: 'path',
  Selector: 'selector',
  Str: 'str',
  Regex: 'regex',
  Symbol: 'symbol',
  Type: 'type',
  Version: 'version',
  Counter: 'counter',
  Location: 'location',
  State: 'state',
  Alignment: 'alignment',
  Angle: 'angle',
  Dir: 'direction',
  Length: 'length',
  Color: 'color',
  Gradient: 'gradient',
  Stroke: 'stroke',
  Tiling: 'tiling',
  SpotColorant: 'color.spot',
  assert: 'assert',
  plugin: 'plugin',
  cbor: 'cbor',
  json: 'json',
  toml: 'toml',
  yaml: 'yaml',
  GridElem: 'grid',
  TableElem: 'table',
  EnumElem: 'enum',
  FigureElem: 'figure',
  FootnoteElem: 'footnote',
  ListElem: 'list',
  OutlineElem: 'outline',
  OutlineEntry: 'outline.entry',
  ParElem: 'par',
  PlaceElem: 'place',
  RawElem: 'raw',
  TermsElem: 'terms',
  CurveElem: 'curve',
  PolygonElem: 'polygon',
}
// What a type has that is no #[func]
const CONSTANTS = {
  float: ['inf', 'nan'],
  int: ['min', 'max'],
  alignment: [...HORIZONTAL, ...VERTICAL],
  direction: DIRS,
  color: [...COLORS, 'map'],
}
// Fields of values, listed with their methods
const FIELDS = {
  length: ['abs', 'em'],
  stroke: words('paint thickness cap join dash miter-limit'),
  alignment: ['x', 'y'],
  relative: ['length', 'ratio'],
}
// Elements among the members of an element
const CHILDREN = {
  grid: words('cell hline vline header footer'),
  table: words('cell hline vline header footer'),
  curve: words('move line quad cubic close'),
  enum: ['item'],
  list: ['item'],
  terms: ['item'],
  figure: ['caption'],
  footnote: ['entry'],
  outline: ['entry'],
  par: ['line'],
  place: ['flush'],
  raw: ['line'],
}

function find(name, at, owner = null) {
  const directory = at.match(/^(math|pdf|html)\./)?.[1]
  return definitions.find(
    d =>
      d.name === name &&
      d.owner === owner &&
      !children.has(d.rustName) &&
      // Elements that only carry a function of the same name
      !['TargetElem', 'LayoutElem'].includes(d.rustName) &&
      (directory
        ? d.rel.startsWith(`${directory}/`)
        : !/^(math|pdf|html)\//.test(d.rel))
  )
}

const newer = new Map()
const missing = new Set()
function info(at) {
  const text = INFO[at]
  if (!text) missing.add(at)
  const since = newer.get(at)
  return [text, since && `Since ${since}.`].filter(Boolean).join(' ')
}

function entry(name, kind, at, definition, members) {
  const params = definition ? paramsOf(definition, at) : []
  return {
    name,
    kind,
    info: info(at),
    params: params.length ? params : undefined,
    element: definition?.elem || undefined,
    members: members?.length === 0 ? undefined : members,
  }
}

function typeMembers(type, at = type) {
  const members = definitions
    .filter(d => OWNERS[d.owner] === type && !d.constructor)
    .map(d => entry(d.name, 'function', `${at}.${d.name}`, d))
  for (const name of CHILDREN[type] ?? []) {
    const { rel } = find(type, type)
    const child = definitions.find(
      d => d.name === name && d.rel === rel && children.has(d.rustName)
    )
    if (!child) throw new Error(`no element ${type}.${name}`)
    const inner =
      child.rustName === 'OutlineEntry'
        ? typeMembers('outline.entry', `${at}.${name}`)
        : []
    members.push(entry(name, 'function', `${at}.${name}`, child, inner))
  }
  for (const name of CONSTANTS[type] ?? []) {
    if (type === 'color' && name === 'map') {
      const maps = JSON.parse(run(typst, 'dictionary(color.map).keys()'))
      members.push(
        entry(
          name,
          'module',
          'color.map',
          null,
          maps.map(m => entry(m, 'constant', `color.map.${m}`))
        )
      )
    } else {
      members.push(entry(name, 'constant', `${at}.${name}`))
    }
  }
  return members
}

// A function of std or of a module
function definitionOf(name, at) {
  if (at === 'range') return find('range', at, 'Array')
  if (words('luma oklab oklch rgb cmyk').includes(at)) {
    return find(name, at, 'Color')
  }
  if (at === 'math.text') return find(name, name)
  return find(name, at)
}

// The elements of html are made from a table outside of Typst: their most used
// attributes
const VOID = words(
  'area base br col embed hr img input link meta source track wbr'
)
const HTML_PARAMS = {
  a: 'href target',
  img: 'src alt width height',
  input: 'type name value',
  link: 'rel href',
  meta: 'name content',
  source: 'src type',
  video: 'src controls',
  audio: 'src controls',
  label: 'for',
  form: 'action method',
  td: 'colspan rowspan',
  th: 'colspan rowspan',
}
function htmlElement(name) {
  const attrs = [...words(HTML_PARAMS[name] ?? ''), 'id', 'class', 'title']
  const params = attrs.map(a => ({
    name: a,
    types: [
      a === 'controls'
        ? 'bool'
        : ['width', 'height', 'colspan', 'rowspan'].includes(a)
          ? 'int'
          : 'str',
    ],
  }))
  if (!VOID.includes(name)) {
    params.push({ name: 'body', types: ['content'], positional: true })
  }
  return {
    name,
    kind: 'function',
    info: `The HTML <${name}> element.`,
    params,
  }
}

function named(name, kind, at) {
  if (kind === 'type') {
    const definition = definitions.find(
      d => d.constructor && OWNERS[d.owner] === name
    )
    return entry(name, 'type', name, definition, typeMembers(name))
  }
  if (kind === 'module') {
    if (name === 'sym' || name === 'emoji') return entry(name, kind, name)
    if (name === 'math') return entry(name, kind, name, null, 'mathLibrary')
    const members = dictionary(at).map(([key, type]) => {
      if (name === 'html' && !['elem', 'frame'].includes(key)) {
        return htmlElement(key)
      }
      if (type === 'function') return named(key, type, `${at}.${key}`)
      return entry(key, 'constant', `${at}.${key}`)
    })
    return entry(name, kind, name, null, members)
  }
  if (kind === 'function') {
    const definition = definitionOf(name, at)
    if (!definition) throw new Error(`no definition of ${at}`)
    const scoped = Object.values(OWNERS).includes(at)
    return entry(name, kind, at, definition, scoped ? typeMembers(at) : [])
  }
  return entry(name, 'constant', at)
}

function dictionary(of) {
  const code = `dictionary(${of}).pairs().map(((k, v)) => (k, str(type(v))))`
  return JSON.parse(run(typst, code, HTML))
}

const std = dictionary('std')
const math = dictionary('math')

function build() {
  const library = std
    .filter(([name]) => name !== 'std')
    .map(([name, type]) =>
      named(
        name,
        ['module', 'type', 'function'].includes(type) ? type : '',
        name
      )
    )
  library.push(entry('std', 'module', 'std'))
  const mathLibrary = math
    .filter(([, type]) => type === 'function' || type === 'content')
    .map(([name, type]) =>
      type === 'function'
        ? named(name, type, `math.${name}`)
        : entry(name, 'constant', `math.${name}`)
    )
  // Symbols of sym that can be called as functions in math
  for (const name of ['floor', 'ceil']) {
    mathLibrary.push(named(name, 'function', `math.${name}`))
  }
  return { library, mathLibrary }
}

/* Since which release */

// Which of the paths a binary does not have, in few runs
function absent(binary, paths) {
  if (!paths.length) return []
  const code = `{ ${paths.map((p, i) => `let v${i} = ${p}`).join('\n')} }`
  const version = binary.version.split('.').map(Number)
  try {
    run(binary.path, code, version[0] > 0 || version[1] >= 13 ? HTML : [])
    return []
  } catch {
    if (paths.length === 1) return paths
    const half = paths.length >> 1
    return [
      ...absent(binary, paths.slice(0, half)),
      ...absent(binary, paths.slice(half)),
    ]
  }
}

function markNewer() {
  const binaries = older.map(o => {
    const [version, file] = o.split('=')
    return { version, path: file }
  })
  if (!binaries.length) return
  const paths = []
  const walk = (entries, prefix) => {
    for (const e of entries) {
      paths.push(prefix + e.name)
      if (Array.isArray(e.members)) walk(e.members, `${prefix}${e.name}.`)
    }
  }
  const { library, mathLibrary } = build()
  walk(library, '')
  walk(mathLibrary, 'math.')

  const current = { version: run(typst, 'str(sys.version)').split('"')[1] }
  let left = absent(binaries[0], paths)
  for (const binary of [...binaries.slice(1), { ...current, path: typst }]) {
    const still = new Set(absent(binary, left))
    for (const p of left) {
      if (!still.has(p)) newer.set(p, binary.version.replace(/\.\d+$/, ''))
    }
    left = [...still]
  }
  // Members of what is new need no word of their own
  for (const p of [...newer.keys()].reverse()) {
    const parent = p.slice(0, p.lastIndexOf('.'))
    if (newer.get(parent) === newer.get(p)) newer.delete(p)
  }
}

markNewer()
missing.clear()
const { library, mathLibrary } = build()

const methods = {}
for (const [rust, type] of Object.entries(OWNERS)) {
  // Other content does not have the methods of an entry
  if (type === 'outline.entry') continue
  const own = definitions.filter(
    d => d.owner === rust && (d.self || (type === 'color' && d.name === 'mix'))
  )
  if (!own.length) continue
  const key = type === 'color.spot' ? 'color' : type
  methods[key] ??= []
  methods[key].push(
    ...own.map(d => entry(d.name, 'function', `${type}.${d.name}`, d))
  )
}
for (const [type, fields] of Object.entries(FIELDS)) {
  methods[type] ??= []
  methods[type].push(...fields.map(f => entry(f, 'constant', `${type}.${f}`)))
}
for (const key of Object.keys(methods)) {
  methods[key] = [...new Map(methods[key].map(m => [m.name, m])).values()]
}

/* Output */

// Lists of values that repeat are written once
const shared = new Map()
// And so are the parameters that several names have, such as those of html
const lists = new Map()
const seen = new Map()
const literal = value => JSON.stringify(value)
function param(p) {
  const parts = [`name: ${literal(p.name)}`]
  if (p.types?.length) parts.push(`types: ${literal(p.types)}`)
  if (p.values?.length) {
    const values = literal(p.values)
    if (p.values.length > 5) {
      if (!shared.has(values)) shared.set(values, `VALUES_${shared.size + 1}`)
      parts.push(`values: ${shared.get(values)}`)
    } else parts.push(`values: ${values}`)
  }
  if (p.positional) parts.push('positional: true')
  return `{ ${parts.join(', ')} }`
}
function item(e) {
  const parts = [`name: ${literal(e.name)}`, `kind: '${e.kind}'`]
  if (e.info) parts.push(`info: ${literal(e.info)}`)
  if (e.params) {
    const list = `[${e.params.map(param)}]`
    if (lists.has(list)) parts.push(`params: ${lists.get(list)}`)
    else parts.push(`params: ${list}`)
    seen.set(list, (seen.get(list) ?? 0) + 1)
  }
  if (e.element) parts.push('element: true')
  if (e.members === 'mathLibrary') parts.push('members: mathLibrary')
  else if (e.members) parts.push(`members: [${e.members.map(item)}]`)
  return `{ ${parts.join(', ')} }`
}

function write(file, imports, body) {
  // A first run finds what repeats
  body()
  for (const [list, count] of seen) {
    if (count > 1 && list.length > 60) {
      lists.set(list, `PARAMS_${lists.size + 1}`)
    }
  }
  const code = body()
  const constants = [
    ...[...shared].map(([v, n]) => `const ${n} = ${v}\n`),
    ...[...lists].map(([v, n]) => `const ${n}: TypstParam[] = ${v}\n`),
  ]
  const types = lists.size ? 'TypstName, TypstParam' : 'TypstName'
  fs.writeFileSync(
    path.join(OUT, file),
    `// Made by scripts/typst/generate-completion-data.mjs: do not edit\n${imports}import type { ${types} } from './types'\n\n${constants.join('')}\n${code}\n`
  )
  shared.clear()
  lists.clear()
  seen.clear()
}
write(
  'math.ts',
  '',
  () => `export const mathLibrary: TypstName[] = [${mathLibrary.map(item)}]`
)
write(
  'library.ts',
  "import { mathLibrary } from './math'\n",
  () => `export const library: TypstName[] = [${library.map(item)}]`
)
write('methods.ts', '', () => {
  const types = Object.entries(methods).map(
    ([type, list]) => `${literal(type)}: [${list.map(item)}]`
  )
  return `export const methods: Record<string, TypstName[]> = {${types}}`
})
if (missing.size)
  console.log(`${missing.size} without info:`, [...missing].join(' '))
