import {
  Completion,
  snippet,
  snippetCompletion,
} from '@codemirror/autocomplete'
import { constantTypes, Definition } from '../definitions'
import { fonts } from './data/fonts'
import { library } from './data/library'
import { mathLibrary } from './data/math'
import { packages } from './data/packages'
import { rawLanguages } from './data/raw-languages'
import { symbols } from './data/symbols'
import { TypstName, TypstParam } from './data/types'
import { translatedInfo, translatedPackageInfo } from './translated-info'

// The options that are the same in every document

/** What follows `name` in an option, unless the text has it already. */
type Tail = '()' | '(#{})' | '[#{}]' | ''

/** Snippets with `#{…}` for the fields. The label is the first word. */
const labelOf = (template: string) => /^[\p{L}\p{N}_-]+/u.exec(template)![0]

const keywords = [
  'let #{name} = #{value}',
  'set #{text}(#{})',
  'show #{heading}: #{}',
  'import "#{}": #{}',
  'include "#{}"',
  'if #{condition} [#{}]',
  'for #{item} in #{items} [#{}]',
  'while #{condition} [#{}]',
  'context #{}',
  'return #{}',
  'break',
  'continue',
].map(template =>
  snippetCompletion(template, {
    label: labelOf(template),
    type: 'keyword',
    boost: 10,
  })
)

const figure = 'figure(\n\timage("#{}"),\n\tcaption: [#{Caption}],\n)'

const templates = new Map(
  [
    'align(#{center})[#{}]',
    'bibliography("#{}")',
    'block[#{}]',
    'box[#{}]',
    'cite(<#{}>)',
    'colbreak()',
    'columns(#{1:2})[#{}]',
    'emph[#{}]',
    'enum([#{}], [#{}])',
    `${figure} <#{fig:placeholder}>`,
    'footnote[#{}]',
    'grid(\n\tcolumns: #{1:2},\n\t[#{}], [#{}],\n)',
    'h(#{1em})',
    'heading(level: #{1:1})[#{}]',
    'highlight[#{}]',
    'image("#{}")',
    'line(length: #{100%})',
    'link("#{}")[#{}]',
    'list([#{}], [#{}])',
    'lorem(#{1:50})',
    'outline()',
    'pagebreak()',
    'place(#{top + right})[#{}]',
    'quote(block: true)[#{}]',
    'raw("#{}")',
    'rect[#{}]',
    'ref(<#{}>)',
    'smallcaps[#{}]',
    'strike[#{}]',
    'strong[#{}]',
    'sub[#{}]',
    'super[#{}]',
    'table(\n\tcolumns: #{1:2},\n\t[#{}], [#{}],\n)',
    'text(#{size: 11pt})[#{}]',
    'underline[#{}]',
    'v(#{1em})',
  ].map(template => [labelOf(template), template])
)

// functions that take a path, a pattern... as text
const takesText =
  /^(read|csv|json|toml|yaml|cbor|xml|plugin|regex|label|embed|attach)$/

const tailOf = ({ name, kind, params }: Definition): Tail | '("#{}")' => {
  if (kind !== 'function') return ''
  // the one of math takes content
  const isContent = params?.[0]?.types?.[0] === 'content'
  if (takesText.test(name!) && !isContent) return '("#{}")'
  return params?.length ? '(#{})' : '()'
}

const types = {
  function: 'cmd',
  type: 'type',
  module: 'module',
  constant: 'constant',
}

const signature = ({ params }: Definition) =>
  params &&
  `(${params.map(({ name, positional }) => (positional ? name : `${name}: …`)).join(', ')})`

/** An option for a name, with the brackets of a call or without. */
export const nameOption = (
  definition: Definition & { name: string },
  call: boolean,
  rest: Partial<Completion> = {}
): Completion => {
  const { name, kind, info } = definition
  const option = {
    label: name,
    type: types[kind],
    info: translatedInfo(info),
    ...rest,
  }
  const tail = call && tailOf(definition)
  return {
    ...option,
    // read when it is used, as there may be many names
    apply: tail
      ? (view, completion, from, to) =>
          snippet(name + tail)(view, completion, from, to)
      : name,
  }
}

/** An option for a name of the user. */
export const ownOption = (
  definition: Definition & { name: string },
  call: boolean
) =>
  nameOption(definition, call, {
    boost: 30,
    detail: definition.kind === 'function' ? signature(definition) : undefined,
  })

const plain = (template: string, type = 'keyword'): Completion => ({
  label: template,
  type,
})

const libraryOptions = (call: boolean) =>
  library.map(entry => {
    const template = call && templates.get(entry.name)
    return template
      ? snippetCompletion(template, {
          label: entry.name,
          type: 'cmd',
          info: translatedInfo(entry.info),
          boost: 5,
        })
      : nameOption(entry, call, { boost: templates.has(entry.name) ? 5 : 0 })
  })

const isConstant = ({ type }: Completion) => type === 'constant'
const bare = (options: Completion[]) =>
  options.map(({ label, type, boost }) => ({ label, type, boost }))

/** `calls` have brackets, `names` are for a place that has them. */
const pair = (make: (call: boolean) => Completion[]) => ({
  calls: make(true),
  names: make(false),
})

const all = pair(libraryOptions)

/** In code, where a label cannot follow a figure. */
export const codeOptions = {
  calls: [
    ...keywords,
    ...all.calls.map(option =>
      option.label === 'figure'
        ? snippetCompletion(figure, { ...option, apply: undefined })
        : option
    ),
    ...['none', 'auto', 'true', 'false', 'not'].map(word => plain(word)),
  ],
  names: [...bare(keywords), ...all.names],
}

/** After `#`: without colors and the like, which show nothing in text. */
export const hashOptions = {
  calls: [
    ...keywords,
    ...all.calls.filter(option => !isConstant(option)),
    ...['none', 'true', 'false'].map(word => plain(word)),
  ],
  names: codeOptions.names.filter(option => !isConstant(option)),
}

const withMembers = (entry: TypstName): TypstName[] => [
  entry,
  ...(entry.members ?? []).flatMap(member =>
    withMembers({ ...member, name: `${entry.name}.${member.name}` })
  ),
]
const elements = library.flatMap(withMembers).filter(({ element }) => element)

const isCommon = ({ name }: TypstName) =>
  /^(page|par|text|heading|figure|table|link|list|enum|raw|math\.equation)$/.test(
    name
  )
const elementOptions = (
  tail: string,
  filter = (_: TypstName): boolean => true
) =>
  elements.filter(filter).map(entry =>
    snippetCompletion(entry.name + tail, {
      label: entry.name,
      type: 'cmd',
      info: translatedInfo(entry.info),
      boost: isCommon(entry) ? 10 : 0,
    })
  )

export const canSet = ({ element, params }: TypstName) =>
  !!element && !!params?.some(({ positional }) => !positional)

/** After `set`. */
export const setOptions = {
  calls: elementOptions('(#{})', canSet),
  names: elementOptions('', canSet),
}

/** After `show`. */
export const showOptions = {
  calls: [
    ...elementOptions(': #{}'),
    snippetCompletion('"#{}": #{}', { label: '"text"', type: 'keyword' }),
    snippetCompletion('regex("#{}"): #{}', { label: 'regex', type: 'cmd' }),
  ],
  names: elementOptions(''),
}

// what cannot show an element with nothing but its content
const notForShow = /^(link|document|terms|curve|measure)$/

/** After `show …:`. */
export const recipeOptions = [
  snippetCompletion('set #{text}(#{})', {
    label: 'set',
    type: 'keyword',
    boost: 40,
  }),
  snippetCompletion('it => #{}', {
    label: 'it =>',
    type: 'keyword',
    boost: 40,
  }),
  snippetCompletion('[#{}]', { label: '[…]', type: 'keyword', boost: 35 }),
  plain('none'),
  ...library
    .filter(
      ({ name, kind, params }) =>
        kind === 'function' &&
        !notForShow.test(name) &&
        params?.some(
          ({ positional, types }) => positional && types?.includes('content')
        )
    )
    .map(entry => nameOption(entry, false)),
]

/** After a value. */
export const operatorOptions = ['and', 'or', 'in', 'not in'].map(word =>
  plain(word)
)

/** After the value of an `import`. */
export const importAsOptions = [plain('as')]

/** After the arguments of a `set`. */
export const setIfOptions = [
  snippetCompletion('if #{condition}', { label: 'if', type: 'keyword' }),
]

/** After the block of an `if`. */
export const elseOptions = [
  snippetCompletion('else {\n\t#{}\n}', { label: 'else', type: 'keyword' }),
  snippetCompletion('else if #{condition} {\n\t#{}\n}', {
    label: 'else if',
    type: 'keyword',
  }),
]

/** The symbols by name, the short names first. */
export const symbolOptions: Completion[] = Object.entries(symbols).map(
  ([label, detail]) => ({
    label,
    detail,
    type: 'symbol',
    boost: 1 - label.split('.').length,
  })
)

const mathNamesOptions = (call: boolean) => [
  ...mathLibrary.map(entry => nameOption(entry, call)),
  ...symbolOptions.filter(
    ({ label }) => !mathLibrary.some(({ name }) => name === label)
  ),
]

/** In math. */
export const mathOptions = pair(mathNamesOptions)

const named = (names: string[], boost = 0): Completion[] =>
  names.map(label => ({ label, type: 'constant', boost }))

const constantsOf = (type: string) =>
  named(Object.keys(constantTypes).filter(name => constantTypes[name] === type))

const snippets = (...list: string[]) =>
  list.map(template =>
    snippetCompletion(template, {
      label: template.replace(/#\{[^}]*\}/g, '…'),
      type: 'keyword',
      boost: -10,
    })
  )

const colorFunctions = ['rgb("#{}")', 'luma(#{})', 'cmyk(#{})', 'oklch(#{})']

const byType: Record<string, Completion[]> = {
  auto: named(['auto'], 10),
  none: named(['none'], 10),
  bool: named(['true', 'false'], 10),
  color: [...constantsOf('color'), ...snippets(...colorFunctions)],
  gradient: snippets('gradient.linear(#{})', 'gradient.radial(#{})'),
  alignment: constantsOf('alignment'),
  direction: named(['ltr', 'rtl', 'ttb', 'btt']),
  function: snippets('it => #{}'),
  content: snippets('[#{}]'),
  array: snippets('(#{})'),
  selector: [
    ...elementOptions('').map(option => ({ ...option, boost: 0 })),
    ...snippets('selector(#{})'),
  ],
}

/** The values that an argument takes, as they are written in code. */
export const valueOptions = ({ types = [], values = [] }: TypstParam) => {
  const options = new Map<string, Completion>()
  const add = (option: Completion) => {
    if (!options.has(option.label)) options.set(option.label, option)
  }
  // in the order of the list, as in `"a4"`, `"a5"`
  values.forEach((label, index) =>
    add({ label, type: 'constant', boost: Math.max(20 - index / 10, 1) })
  )
  for (const type of types) {
    // the values are all that it takes of these
    if (values.length && /^(alignment|direction|function)$/.test(type)) continue
    if (Object.hasOwn(byType, type)) byType[type].forEach(add)
  }
  return [...options.values()]
}

/** Whether there is more to choose from than `[…]` or `it => …`. */
export const hasChoice = (options: Completion[]) =>
  options.some(({ boost }) => boost !== -10)

/** `name: ` for the arguments that a function takes by name. */
export const paramOptions = (params: TypstParam[], colon: boolean) =>
  params
    .filter(({ positional }) => !positional)
    .map(({ name, types }) => {
      const option = {
        label: name,
        type: 'param',
        detail: types?.join(' | '),
        boost: 50,
      }
      if (!colon) return option
      const value = name === 'caption' ? '[#{}]' : '#{}'
      return snippetCompletion(`${name}: ${value}`, option)
    })

const plainOptions = (labels: string[], type: string): Completion[] =>
  labels.map(label => ({ label, type }))

/** The font families, without quotes. */
export const fontOptions = plainOptions(fonts, 'font')

/** After three backticks. */
export const languageOptions = plainOptions(rawLanguages, 'keyword')

/** In `import "@preview/…"`. */
export const packageOptions: Completion[] = packages.map(
  ({ name, version, info }) => ({
    label: `@preview/${name}:${version}`,
    type: 'pkg',
    info: translatedPackageInfo(name, info),
  })
)
