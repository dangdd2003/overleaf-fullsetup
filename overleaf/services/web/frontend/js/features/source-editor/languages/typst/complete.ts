import {
  Completion,
  CompletionContext,
  CompletionResult,
  CompletionSource,
  insertCompletionText,
  pickedCompletion,
} from '@codemirror/autocomplete'
import { syntaxTree } from '@codemirror/language'
import { EditorState } from '@codemirror/state'
import { Folder } from '../../../../../../types/folder'
import { docFolderFacet } from '../../extensions/doc-folder'
import { metadataState } from '../../extensions/language'
import { typstPath } from './commands'
import {
  canSet,
  codeOptions,
  elseOptions,
  fontOptions,
  hasChoice,
  hashOptions,
  importAsOptions,
  languageOptions,
  mathOptions,
  nameOption,
  operatorOptions,
  ownOption,
  packageOptions,
  paramOptions,
  recipeOptions,
  setIfOptions,
  setOptions,
  showOptions,
  symbolOptions,
  valueOptions,
} from './completions/options'
import { TypstName, TypstParam } from './completions/data/types'
import {
  Argument,
  Before,
  evaluate,
  expressionStart,
  mathNames,
  membersOf,
  Names,
  namesAfter,
  parseDefinition,
  readArgument,
  readBefore,
  Token,
  visibleNames,
} from './definitions'

const validName = /^[\p{L}\p{N}_-]*$/u
const validLabel = /^[\p{L}\p{N}_\-.:]*$/u

/**
 * Lets the options replace the rest of the word too, when the cursor is in the
 * middle of one: `rest` is what follows the cursor. With `isWhole`, it belongs
 * to what is replaced for sure, and else only where the option goes on with it.
 */
const withRest = (
  _context: CompletionContext,
  result: CompletionResult | null,
  rest: string | undefined,
  isWhole = false
): CompletionResult | null => {
  if (!result || !rest) return result
  const options = result.options.map(
    (option): Completion => ({
      ...option,
      apply(view, completion, from, to) {
        const typed = view.state.sliceDoc(from, to)
        const isSame = isWhole || option.label.startsWith(typed + rest)
        const end = isSame ? to + rest.length : to
        const { apply = option.label } = option
        if (typeof apply === 'string') {
          view.dispatch({
            ...insertCompletionText(view.state, apply, from, end),
            annotations: pickedCompletion.of(completion),
          })
        } else {
          apply(view, completion, from, end)
        }
      },
    })
  )
  return { ...result, options }
}

/** What follows the cursor, as far as `pattern` goes. */
const after = ({ state, pos }: CompletionContext, pattern: RegExp) =>
  pattern.exec(state.sliceDoc(pos, pos + 250))?.[0]

const wordRest = /^[\p{L}\p{N}_-]+/u

/** After `@`: the labels of the project and the keys of its .bib files. */
export const referenceCompletions: CompletionSource = context => {
  const typed = context.matchBefore(/(?<![\p{L}\p{N}])@[\p{L}\p{N}_\-.:]*/u)
  const metadata = context.state.field(metadataState, false)
  const { name } = syntaxTree(context.state).resolveInner(context.pos, -1)
  if (!typed || !metadata || /^(string|comment)$/.test(name)) return null
  return withRest(
    context,
    {
      from: typed.from + 1,
      options: [...labels(context.state), ...keys(context.state)],
      validFor: validLabel,
    },
    after(context, /^[\p{L}\p{N}_\-.:]*[\p{L}\p{N}_-]/u)
  )
}

const labels = (state: EditorState): Completion[] =>
  [...(state.field(metadataState, false)?.labels ?? [])].map(label => ({
    type: 'label',
    label,
  }))

const keys = (state: EditorState): Completion[] =>
  [...(state.field(metadataState, false)?.referenceKeys ?? [])].map(label => ({
    type: 'reference',
    label,
  }))

/** The definitions of another file, by its path in an import. */
const definitionsIn =
  (state: EditorState) =>
  (path: string): TypstName[] | undefined => {
    const metadata = state.field(metadataState, false)
    const folders = path.startsWith('/')
      ? []
      : (state.facet(docFolderFacet) ?? '').split('/').filter(Boolean)
    for (const part of path.split('/')) {
      if (part === '..') folders.pop()
      else if (part && part !== '.') folders.push(part)
    }
    const name = folders.pop()
    let folder: Folder | undefined = metadata?.fileTreeData
    for (const part of folders) {
      folder = folder?.folders.find(({ name }) => name === part)
    }
    const doc = folder?.docs.find(doc => doc.name === name)
    return doc && metadata?.typstDefinitions?.[doc._id]?.map(parseDefinition)
  }

type Files = (path: string) => TypstName[] | undefined

type Place = {
  context: CompletionContext
  before: Before
  files: Files
  /** The names of the user that can be used here. */
  names: Names
}

const readPlace = (context: CompletionContext, before: Before): Place => {
  const files = definitionsIn(context.state)
  return { context, before, files, names: visibleNames(before, files) }
}

/** Whether brackets follow, so that only the name of a function is needed. */
const hasBrackets = (context: CompletionContext) =>
  after(context, /^[\p{L}\p{N}_-]*[([]/u) !== undefined

const forCall = (
  { context }: Place,
  { calls, names }: { calls: Completion[]; names: Completion[] }
) => (hasBrackets(context) ? names : calls)

/** The names of the user, and those of the library that they leave. */
const withNames = ({ names, context }: Place, options: Completion[]) => {
  const call = !hasBrackets(context)
  return [
    ...[...names].map(([name, definition]) =>
      ownOption({ ...definition, name }, call)
    ),
    ...(names.size
      ? options.filter(({ label }) => !names.has(label))
      : options),
  ]
}

/** Whether nothing is left to complete, so that Enter starts a new line. */
const isDone = (options: readonly Completion[], word: string) =>
  options.some(({ label, apply = label }) => label === word && apply === word)

// these don't give a value
const isJump = ({ label }: Completion) =>
  /^(let|set|show|import|include|return|break|continue)$/.test(label)

/** In code, and after `#`: names, keywords and what the place takes. */
export const codeCompletions: CompletionSource = context => {
  const { state, pos, explicit } = context
  const before = readBefore(state.doc, pos)
  const { mode, text, word, hash, tokens } = before
  const last = tokens[tokens.length - 1]
  const isNext =
    last?.to === before.from && before.lines[tokens.length - 1] === before.line
  const isCode = /^(code|line|chain)$/.test(mode)
  const isMember = last?.value === '.' && isNext
  if (!hash && !isMember && !isCode) return null
  if (/^(comment|raw|string)$/.test(mode)) return null

  const from = pos - word.length
  const result = (options: Completion[] | undefined) => {
    if (!options?.length || (!explicit && isDone(options, word))) return null
    // with the first letter, there is more to choose from
    const validFor = (text: string) =>
      word ? validName.test(text) && !isDone(options, text) : !text
    return withRest(
      context,
      { from, options, validFor },
      after(context, wordRest)
    )
  }
  const place = readPlace(context, before)

  const symbol = /(?<![\p{L}\p{N}_.-])sym\.([\p{L}\p{N}.]*)$/u.exec(
    text.slice(-250)
  )
  if (symbol && !place.names.has('sym')) {
    return {
      from: pos - symbol[1].length,
      options: symbolOptions,
      validFor: /^[\p{L}\p{N}.]*$/u,
    }
  }
  if (isMember) return result(memberOptions(place))
  if (hash) return result(withNames(place, forCall(place, hashOptions)))

  const label = /<[\p{L}\p{N}_\-.:]*$/u.exec(text.slice(-250))?.[0]
  if (label) return labelCompletions(place, label.length)
  // not right behind a keyword, a colon or a comma
  const canOpen = !!word || explicit || !isNext || last.value === '('
  if (!canOpen || isPattern(before)) return null

  const start = statementStart(before)
  const first = tokens[start]
  const general = () => withNames(place, forCall(place, codeOptions))
  if (last?.value === 'set') return result(forCall(place, setOptions))
  if (last?.value === 'show') return result(selectorOptions(place))
  if (first?.value === 'show' && colonAfter(before, start) === last) {
    return result([...functionsOf(place), ...recipeOptions])
  }
  // `import "x.typ": a` or `import "x.typ": (a)`
  const inList = tokens[before.open[before.open.length - 1] - 1]?.value === ':'
  const importStart = inList ? outerStart(before) : start
  if (
    tokens[importStart]?.value === 'import' &&
    colonAfter(before, importStart)
  ) {
    return result(importOptions(place, importStart))
  }

  const argument = readArgument(before, place.names)
  if (argument) {
    const options = argumentOptions(place, argument)
    if (word || explicit) {
      const taken = new Set(
        options.filter(({ type }) => type !== 'param').map(({ label }) => label)
      )
      return result([
        ...options,
        ...general().filter(({ label }) => !taken.has(label)),
      ])
    }
    if (hasChoice(options)) return result(options)
  }
  if (first && isValue(last)) {
    const isAfterIf =
      last.kind === 'close' &&
      tokens.slice(start).some(({ value }) => value === 'if')
    return word
      ? result([
          ...operatorOptions,
          ...(first.value === 'import' ? importAsOptions : []),
          ...(first.value === 'set' ? setIfOptions : []),
          ...(isAfterIf ? elseOptions : []),
        ])
      : null
  }
  const starts =
    (first?.value === 'let' && last.value === '=') || last?.value === 'context'
  if (starts) return result(general().filter(option => !isJump(option)))
  return word || explicit ? result(general()) : null
}

const isValue = ({ kind, value }: Token) =>
  /^(name|string|number|close)$/.test(kind) || /^([$`]|<.+>)$/.test(value)

/** Where the statement or the argument at the cursor starts. */
const statementStart = ({ tokens, lines, line, match, open }: Before) => {
  const region = open[open.length - 1] ?? -1
  const isList = tokens[region]?.value === '('
  let index = tokens.length
  while (index - 1 > region) {
    const { value, kind } = tokens[index - 1]
    if (value === ';' || (isList && value === ',')) break
    if (!isList && lines[index - 1] !== (lines[index] ?? line)) break
    index = kind === 'close' ? (match[index - 1] ?? index - 1) : index - 1
    if (tokens[index].hash) break
  }
  return index
}

/** Where the statement starts that the innermost bracket is in. */
const outerStart = (before: Before) => {
  const { tokens, lines, open } = before
  const region = open[open.length - 1]
  return statementStart({
    ...before,
    tokens: tokens.slice(0, region),
    line: lines[region],
    open: open.slice(0, -1),
  })
}

/** The first colon of a statement that is not in brackets. */
const colonAfter = ({ tokens, match }: Before, start: number) => {
  for (let index = start; index < tokens.length; index++) {
    if (tokens[index].value === ':') return tokens[index]
    index = match[index] ?? index
  }
}

/** Whether a new name is typed: `let a`, `for (a, b`, `let f(a, b`. */
const isPattern = ({ tokens, open }: Before) => {
  const isStart = ({ value }: Token) => /^(let|for|as)$/.test(value)
  const last = tokens[tokens.length - 1]
  if (!last || isStart(last)) return !!last
  const from = open[open.length - 1]
  if (tokens[from]?.value !== '(' || !/^(\(|,|\.\.)$/.test(last.value)) {
    return false
  }
  const previous = tokens[from - 1]
  return (
    !!previous &&
    (isStart(previous) ||
      (previous.to === tokens[from].from && tokens[from - 2]?.value === 'let'))
  )
}

const memberOptions = ({ before, names, context }: Place) => {
  const { tokens, mode, word } = before
  const dot = tokens.length - 1
  const start = expressionStart(before, dot)
  // in text, only what starts with `#` is code
  const isCode = /^(code|line)$/.test(mode)
  if (!isCode && !tokens[start].hash) return undefined
  const definition = evaluate(before, start, dot, names)
  // the dot of `This is #title.` ends the sentence
  if (!isCode && !word && !context.explicit && !definition?.members?.length) {
    return undefined
  }
  const call = !hasBrackets(context)
  const isSet = tokens[start - 1]?.value === 'set'
  return (
    definition &&
    membersOf(definition)
      .filter(entry => !isSet || canSet(entry))
      .map(entry => nameOption(entry, call, { boost: entry.element ? 5 : 0 }))
  )
}

const functionsOf = ({ names }: Place) =>
  [...names]
    .filter(([, { kind }]) => kind === 'function')
    .map(([name, definition]) => ownOption({ ...definition, name }, false))

const selectorOptions = ({ context: { state, pos } }: Place) => {
  const hasColon = state.sliceDoc(pos, pos + 1) === ':'
  return [
    ...(hasColon ? showOptions.names : showOptions.calls),
    ...labels(state).map(({ type, label }) => ({
      type,
      label: `<${label}>`,
      apply: hasColon ? undefined : `<${label}>: `,
    })),
  ]
}

const importOptions = ({ before, files, names }: Place, start: number) => {
  const { tokens } = before
  const colon = tokens.indexOf(colonAfter(before, start)!)
  const { value } = tokens[tokens.length - 1]
  if (!/^[:,(]$/.test(value)) return undefined
  const source = tokens[start + 1]
  const entries =
    source.kind === 'string'
      ? files(source.value.slice(1, -1))
      : evaluate(before, start + 1, colon, names)?.members
  if (!entries?.length) return undefined
  const used = new Set(tokens.slice(colon).map(({ value }) => value))
  const star = { label: '*', type: 'keyword', boost: 50 }
  return [
    ...(value === ':' ? [star] : []),
    ...entries
      .filter(({ name }) => !used.has(name))
      .map(entry => nameOption(entry, false)),
  ]
}

/** What the argument at the cursor may be: its values, or other names. */
const argumentOptions = (
  { context: { state, pos } }: Place,
  { name, definition, param, named, start }: Argument
) => {
  const options = param ? valueOptions(param) : []
  if (param?.types?.includes('label')) {
    for (const option of (name === 'cite' ? keys : labels)(state)) {
      options.push({ ...option, label: `<${option.label}>` })
    }
  }
  if (param?.name === 'font') {
    options.push(
      ...fontOptions.map(option => ({
        ...option,
        label: JSON.stringify(option.label),
      }))
    )
  }
  if (start && definition?.params) {
    const used = new Set([...named, ...namesAfter(state.doc, pos)])
    options.push(
      ...paramOptions(
        definition.params.filter(({ name }) => !used.has(name)),
        state.sliceDoc(pos, pos + 1) !== ':'
      )
    )
  }
  return options
}

/** `length` is that of what is typed, with the `<`. */
const labelCompletions = (
  { context, before }: Place,
  length: number
): CompletionResult | null => {
  const { state, pos } = context
  const { tokens, open, text, line, lines } = before
  let index = tokens.length - 1
  while (tokens[index].from > text.length - length) index--
  // `a < b` is not a label
  if (
    lines[index] !== line ||
    !tokens[index - 1] ||
    isValue(tokens[index - 1])
  ) {
    return null
  }
  const isCite = tokens[open[open.length - 1] - 1]?.value === 'cite'
  const rest = after(context, /^[\p{L}\p{N}_\-.:]*(?=>)/u)
  const close = rest === undefined ? '>' : ''
  const options = (isCite ? keys : labels)(state).map(option => ({
    ...option,
    apply: option.label + close,
  }))
  return withRest(
    context,
    { from: pos - length + 1, options, validFor: validLabel },
    rest,
    true
  )
}

/** After three backticks: the languages. */
export const rawCompletions: CompletionSource = ({ state, pos }) => {
  const { fence, text } = readBefore(state.doc, pos)
  const typed = /(`{3,})([\w+#-]*)$/.exec(text.slice(-250))
  return fence && typed?.[1] === fence && languageOptions.length
    ? {
        from: pos - typed[2].length,
        options: languageOptions,
        validFor: /^[\w+#-]*$/,
      }
    : null
}

/** The call around the end of the text in math, and its last argument. */
const readMathCall = (line: string, names: Names) => {
  const text = line.slice(line.lastIndexOf('$') + 1)
  let depth = 0
  for (let index = text.length - 1; index >= 0; index--) {
    if (text[index] === ')') depth++
    if (text[index] !== '(' || depth-- > 0) continue
    const before = text.slice(Math.max(index - 50, 0), index)
    const name = /\p{L}[\p{L}\p{N}]*$/u.exec(before)?.[0] ?? ''
    const definition = names.get(name) ?? mathNames.get(name)
    const typed = text
      .slice(index + 1)
      .split(/[,;]/)
      .pop()!
      .trimStart()
    const param = /^([\p{L}_-]+):\s*$/u.exec(typed)?.[1]
    return {
      params: definition?.params ?? [],
      start: !typed,
      param: definition?.params?.find(({ name }) => name === param),
    }
  }
}

/** In math: symbols and functions, from the second letter on. */
export const mathCompletions: CompletionSource = context => {
  const { state, pos, explicit } = context
  const before = readBefore(state.doc, pos)
  if (before.mode !== 'math' || before.hash) return null
  const { text } = before
  const word =
    /(?<![\\\p{L}])\p{L}[\p{L}\p{N}.]*$/u.exec(text.slice(-250))?.[0] ?? ''
  const from = pos - word.length
  const { names } = readPlace(context, before)
  const argument = readMathCall(text.slice(0, text.length - word.length), names)
  if (!word && argument?.param && /\s$/.test(text)) {
    // other values need a `#` in math
    const options = valueOptions(argument.param).filter(({ label }) =>
      label.startsWith('"')
    )
    if (options.length) return { from, options, validFor: /^$/ }
  }
  if (word.length < 2 && !explicit) return null
  const call = !hasBrackets(context)
  const hasColon = state.sliceDoc(pos, pos + 1) === ':'
  const options = [
    ...(argument?.start ? paramOptions(argument.params, !hasColon) : []),
    ...[...names]
      .filter(([name]) => !/[-_]/.test(name))
      .map(([name, definition]) => ownOption({ ...definition, name }, call)),
    ...mathOptions[call ? 'calls' : 'names'].filter(
      ({ label }) => !names.has(label)
    ),
  ].filter(({ label }) => label.startsWith(word))
  // nothing is left to complete
  if (options.every(({ label }) => label === word)) return null
  return withRest(
    context,
    { from, options },
    after(context, /^[\p{L}\p{N}.]*[\p{L}\p{N}]/u)
  )
}

const filesFor: Record<string, RegExp> = {
  image: /\.(png|jpe?g|gif|svg|pdf|webp)$/i,
  bibliography: /\.(bib|ya?ml)$/i,
  include: /\.typ$/i,
  import: /\.typ$/i,
  read: /./,
  csv: /\.csv$/i,
  json: /\.json$/i,
  yaml: /\.ya?ml$/i,
  toml: /\.toml$/i,
  xml: /\.xml$/i,
  cbor: /\.cbor$/i,
  plugin: /\.wasm$/i,
  'pdf.attach': /./,
  // for arguments with a name
  style: /\.csl$/i,
  theme: /\.tmtheme$/i,
  syntaxes: /\.sublime-syntax$/i,
}

const fileOptions = (
  state: EditorState,
  files: RegExp,
  hasSlash: boolean
): Completion[] => {
  const root = state.field(metadataState, false)?.fileTreeData
  const options: Completion[] = []
  const addFolder = ({ docs, fileRefs, folders }: Folder, path = '') => {
    for (const { name } of [...docs, ...fileRefs]) {
      if (!files.test(name)) continue
      const label = `${path}${name}`
      options.push({
        type: 'file',
        label,
        apply: typstPath(label).slice(hasSlash ? 2 : 1, -1),
      })
    }
    for (const folder of folders) addFolder(folder, `${path}${folder.name}/`)
  }
  if (root) addFolder(root)
  return options
}

/** In a string: the files of the project, or the values the place takes. */
export const pathCompletions: CompletionSource = context =>
  withRest(
    context,
    stringCompletions(context),
    after(context, /^[^"\n(),]+(?=")/),
    true
  )

const stringCompletions = (
  context: CompletionContext
): CompletionResult | null => {
  const { state, pos } = context
  const before = readBefore(state.doc, pos)
  if (before.mode !== 'string') return null
  const { tokens, lines, line, text } = before
  const string = tokens[tokens.length - 1]
  const isWhole =
    string?.kind === 'string' && string.to === text.length && !string.hash
  const place = readPlace(context, before)
  if (!isWhole || lines[tokens.length - 1] !== line) {
    return mathStringCompletions(place)
  }

  const typed = string.value.slice(1)
  const result = (options: Completion[], from = pos - typed.length) =>
    options.length ? { from, options, validFor: /^[^"]*$/ } : null
  const paths = (files: RegExp) => {
    const hasSlash = typed.startsWith('/')
    return result(
      fileOptions(state, files, hasSlash),
      pos - typed.length + (hasSlash ? 1 : 0)
    )
  }

  // the place of the string itself
  const outside = { ...before, tokens: tokens.slice(0, -1) }
  const previous = outside.tokens[outside.tokens.length - 1]
  if (previous?.kind === 'keyword') {
    if (previous.value === 'import' && typed.startsWith('@')) {
      return result(packageOptions)
    }
    if (!/^(import|include)$/.test(previous.value)) return null
    // `@` starts a package
    const found = paths(filesFor[previous.value])
    return found && { ...found, validFor: /^(?!@)[^"]*$/ }
  }
  const argument = readArgument(outside, place.names)
  if (!argument) return null
  const { name, param, position } = argument
  if (name === 'label' && position === 0) {
    return result([...labels(state), ...keys(state)])
  }
  if (param?.name === 'font') return result(fontOptions)
  if (name === 'raw' && param?.name === 'lang') return result(languageOptions)
  if (param && !param.positional) {
    const values = stringValues(param)
    if (!Object.hasOwn(filesFor, param.name)) return result(values)
    const found = paths(filesFor[param.name])
    return values.length && !typed.startsWith('/')
      ? result([...values, ...(found?.options ?? [])])
      : found
  }
  // a list of files is one argument
  if (
    Object.hasOwn(filesFor, name) &&
    (position === 0 || name === 'bibliography')
  ) {
    return position >= 0 ? paths(filesFor[name]) : null
  }
  return param ? result(stringValues(param)) : null
}

/** The strings that an argument takes, without their quotes. */
const stringValues = (param: TypstParam): Completion[] =>
  valueOptions(param)
    .filter(({ label }) => /^".+"$/.test(label))
    .map(option => ({ ...option, label: option.label.slice(1, -1) }))

/** `mat(delim: "|` */
const mathStringCompletions = ({
  context: { pos },
  before: { text },
  names,
}: Place): CompletionResult | null => {
  const from = text.lastIndexOf('"')
  const param =
    from >= 0 && /\$/.test(text.slice(0, from))
      ? readMathCall(text.slice(0, from), names)?.param
      : undefined
  const options = param ? stringValues(param) : []
  return options.length
    ? { from: pos - text.length + from + 1, options, validFor: /^[^"]*$/ }
    : null
}
