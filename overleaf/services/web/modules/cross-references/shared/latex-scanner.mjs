// Finds names and their exact offsets in LaTeX and BibTeX text, for the server
// and the browser. The text is untrusted and scanned on the web process's main
// thread, so every pass here is linear and every argument has a length limit.
import { KERNEL_COMMANDS } from './kernel-commands.mjs'

const LATEX_FILE =
  /\.(tex|latex|ltx|sty|cls|clo|def|lco|ldf|bbx|cbx|lbx|inc|tikz|rnw|rtex|rmd)$/i
const BIB_FILE = /\.(bib|bibtex)$/i
const AT_LETTER_FILE = /\.(sty|cls|clo|def|lco|ldf|bbx|cbx|lbx)$/i

const MAX_NAME = 200
const MAX_LIST = 20_000
const MAX_OPTIONS = 1000
const MAX_BODY = 20_000
// The longest macro whose text is searched for names it passes on
const MAX_WRAPPER = 1000
const MAX_PASSED = 10
const MAX_INCLUDES = 1000
// Groups without an end that are looked at before giving up on finding ends
const MAX_OPEN_GROUPS = 1000

const words = text => new Set(text.trim().split(/\s+/))

// The names in lezer-latex/tokens.mjs, which does not export them, and some that
// the editor does not know
export const REF_COMMANDS = words(`
  fullref Vref autopageref autoref eqref labelcpageref labelcref lcnamecref
  lcnamecrefs namecref nameCref namecrefs nameCrefs thnameref thref titleref
  vrefrange Crefrange Crefrang fref pref tref Aref Bref Pref Sref vref nameref
  vpageref zcpageref zcref zfullref zref zvpageref zvref cref Cref pageref ref
  Ref subref zpageref ztitleref vpagerefrange zvpagerefrange zvrefrange
  crefrange cpageref Cpageref cpagerefrange Cpagerefrange Autoref subcaptionref
  Fref againframe getrefnumber getpagerefnumber prettyref refeq hyperlink
`)

const RANGE_COMMANDS = words(`
  vrefrange Crefrange Crefrang crefrange vpagerefrange zvpagerefrange
  zvrefrange cpagerefrange Cpagerefrange
`)

export const CITE_COMMANDS = words(`
  autocites Autocites Cite citeA citealp Citealp citealt Citealt citeauthorNP
  citeauthorp Citeauthorp citeauthort Citeauthort citeNP citenum citen
  citeonline cites Cites citeurl citeyearpar defcitealias fnotecite footcite
  footcitetext footfullcite footnotecites Footnotecites fullcite fullciteA
  fullciteauthor fullciteauthorNP maskcite maskciteA maskcitealp maskCitealp
  maskcitealt maskCitealt maskciteauthor maskciteauthorNP maskciteauthorp
  maskCiteauthorp maskciteauthort maskCiteauthort maskciteNP maskcitenum
  maskcitep maskCitep maskcitepalias maskcitet maskCitet maskcitetalias
  maskciteyear maskciteyearNP maskciteyearpar maskfullcite maskfullciteA
  maskfullciteauthor maskfullciteauthorNP masknocite maskshortcite
  maskshortciteA maskshortciteauthor maskshortciteauthorNP maskshortciteNP
  mautocite Mautocite mcite Mcite mfootcite mfootcitetext mparencite
  Mparencite msupercite mtextcite Mtextcite nocite nocitemeta notecite
  Parencite parencites Parencites pnotecite shortcite shortciteA
  shortciteauthor shortciteauthorNP shortciteNP smartcite Smartcite
  smartcites Smartcites supercite supercites textcite Textcite textcites
  Textcites cite citeauthor Citeauthor citedate citep citepalias Citep
  citetitle citeyear parencite citet citetalias autocite Autocite footcites
  footcitetexts citefield citelist citename Citet onlinecite bibentry
  citeasnoun citeN shortciteN citeR citeyearNP
`)

// \volcite[pre]{volume}[page]{key}
const VOLUME_CITE = /^(?:[pfsta]|ft)?volcites?$/i

export const LABEL_COMMANDS = words('label thlabel zlabel linelabel nllabel')

const DEF_COMMANDS = words('def gdef edef xdef')
const NEW_COMMANDS = words(`
  newcommand renewcommand providecommand DeclareRobustCommand
  DeclareMathOperator newrobustcmd renewrobustcmd providerobustcmd
`)
// These define a macro too, but not with text that could pass a name on
const OTHER_DEFINERS = words(`
  newcommandx renewcommandx providecommandx DeclarePairedDelimiter
  DeclarePairedDelimiterX DeclarePairedDelimiterXPP DeclareMathSymbol
  DeclareTextFontCommand newlength newsavebox newdimen newcount newskip newbox
  newtoks
`)
const DOCUMENT_COMMAND =
  /^(New|Renew|Provide|Declare)(Expandable)?DocumentCommand$/
const ENVIRONMENT_COMMAND = /^(re)?newenvironment$/
const DOCUMENT_ENVIRONMENT = /^(New|Renew|Provide|Declare)DocumentEnvironment$/

const INCLUDE_COMMANDS = words('input include subfile subfileinclude')
const IMPORT_COMMANDS = words(
  'import subimport inputfrom subinputfrom includefrom subincludefrom'
)

const PACKAGE_COMMANDS = words('usepackage RequirePackage')
const CLASS_COMMANDS = words('documentclass LoadClass')
const BIBLIOGRAPHY_COMMANDS = words(
  'bibliography nobibliography addbibresource addglobalbib addsectionbib'
)
// What they make also has a macro of its name
const ENVIRONMENT_MAKERS =
  /^(newtheorem|newtcbtheorem|newtcolorbox|newtcblisting|newcounter|newlist|newfloat|declaretheorem|DeclareTColorBox|NewTColorBox)$/
// Here `label=` is how items look, or a text above the code
const UNLABELLED =
  /^(enumerate|itemize|description|tasks|inparaenum|compactenum|Verbatim|[BL]Verbatim|minted)\*?$/
// Typeset their arguments on some slides, or in some versions, only
const BRANCH_COMMANDS = words(
  'only onslide uncover visible invisible alt temporal mode'
)

export function isLatexPath(path) {
  return LATEX_FILE.test(path)
}

export function isBibPath(path) {
  return BIB_FILE.test(path)
}

function isLetter(code, atLetter) {
  return (
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    (atLetter && code === 64)
  )
}

const blank = text =>
  text
    .split('\n')
    .map(line => ' '.repeat(line.length))
    .join('\n')

/** Where the text ends that `\iffalse` leaves out, or -1. */
function conditionEnd(text, from) {
  const tokens = /\\(?:(if[a-zA-Z@]*|fi|else)(?![a-zA-Z@])|[\s\S])|%.*/g
  tokens.lastIndex = from
  let depth = 0
  let match
  while ((match = tokens.exec(text))) {
    const name = match[1]
    if (!name || name === 'iff' || name === 'ifthenelse') continue
    if (depth === 0 && !name.startsWith('if')) return match.index
    if (name === 'fi') depth--
    else if (name !== 'else') depth++
  }
  return -1
}

/**
 * Replaces comments, verbatim text and `\iffalse` text with spaces, keeping every offset and
 * line break.
 */
export function mask(text) {
  const tokens =
    /\\(?:begin\{((?:verbatim|[BL]?Verbatim|lstlisting|minted|comment)\*?)\}|([vV]erb|lstinline|mint|mintinline)(?![a-zA-Z])\*?|(url|href|nolinkurl|path)(?![a-zA-Z])|(iffalse)(?![a-zA-Z@])|[\s\S])|%/g
  const parts = []
  let kept = 0
  const hide = (start, end) => {
    if (end <= start) return
    parts.push(text.slice(kept, start), blank(text.slice(start, end)))
    kept = end
  }
  let openGroups = 0
  // The end of a group that opens at `from`, looking only so far
  const groupEnd = (from, open, close) => {
    if (openGroups >= MAX_OPEN_GROUPS) return from
    let depth = 0
    for (let i = from; i < text.length && i < from + MAX_OPTIONS; i++) {
      if (text[i] === '\\') i++
      else if (text[i] === open) depth++
      else if (text[i] === close && --depth === 0) return i + 1
    }
    openGroups++
    return from
  }
  const lineEnd = from => {
    const end = text.indexOf('\n', from)
    return end < 0 ? text.length : end
  }
  // Ends that were searched for and are not there, so are not searched again
  const unclosed = new Set()
  let match
  while ((match = tokens.exec(text))) {
    const [token, environment, verb, url, off] = match
    let next = tokens.lastIndex
    if (token === '%') {
      next = lineEnd(next)
      hide(match.index, next)
    } else if (environment) {
      let from = next
      // Options stay visible: they can define a label
      if (text[from] === '[') from = groupEnd(from, '[', ']')
      if (environment.startsWith('minted') && text[from] === '{') {
        from = groupEnd(from, '{', '}')
      }
      const closing = `\\end{${environment}}`
      let end = unclosed.has(closing) ? -1 : text.indexOf(closing, from)
      if (end < 0) {
        unclosed.add(closing)
        end = text.length
      }
      hide(from, end)
      next = end
    } else if (verb) {
      let from = next
      if (!/^verb$/i.test(verb) && text[from] === '[') {
        from = groupEnd(from, '[', ']')
      }
      // The language
      if (verb.startsWith('mint') && text[from] === '{') {
        from = groupEnd(from, '{', '}')
      }
      const delimiter = text[from]
      if (delimiter && delimiter !== '\n') {
        let end = from + 1
        const last = delimiter === '{' ? '}' : delimiter
        while (end < text.length && text[end] !== last && text[end] !== '\n') {
          end++
        }
        next = text[end] === last ? end + 1 : end
        hide(from, next)
      }
    } else if (url && (text[next] === '{' || text[next] === '[')) {
      if (text[next] === '[') next = groupEnd(next, '[', ']')
      // A % in an address is not a comment
      if (text[next] === '{') next = groupEnd(next, '{', '}')
    } else if (off && !unclosed.has(off)) {
      const end = conditionEnd(text, next)
      if (end < 0) {
        unclosed.add(off)
      } else {
        hide(next, end)
        next = end
      }
    }
    tokens.lastIndex = next
  }
  parts.push(text.slice(kept))
  return parts.join('')
}

/** For each `{` and `[`, the offset of the bracket that closes it, or -1. */
export function matchPairs(text) {
  const pairs = new Int32Array(text.length).fill(-1)
  const braces = []
  // Square brackets only pair up inside the same braces
  const squares = [[]]
  for (let i = 0; i < text.length; i++) {
    const char = text[i]
    if (char === '\\') {
      i++
    } else if (char === '{') {
      braces.push(i)
      squares.push([])
    } else if (char === '}') {
      if (braces.length) {
        pairs[braces.pop()] = i
        squares.pop()
      }
    } else if (char === '[') {
      squares[squares.length - 1].push(i)
    } else if (char === ']') {
      const open = squares[squares.length - 1].pop()
      if (open !== undefined) pairs[open] = i
    }
  }
  return pairs
}

/** Skips spaces, but not a paragraph break. */
function skipSpace(text, pos) {
  let lines = 0
  const limit = pos + MAX_NAME
  for (; pos < limit; pos++) {
    const char = text[pos]
    if (char === '\n') {
      if (++lines > 1) break
    } else if (char !== ' ' && char !== '\t' && char !== '\r') {
      break
    }
  }
  return pos
}

export function readGroup(text, pairs, pos, open = '{', limit = MAX_BODY) {
  const at = skipSpace(text, pos)
  if (text[at] !== open) return null
  const end = pairs[at]
  if (end < 0 || end - at - 1 > limit) return null
  return { start: at + 1, end, next: end + 1 }
}

/** Past a `(..)` or `<..>` argument, if there is one. */
function skipDelimited(text, pos, open, close) {
  const at = skipSpace(text, pos)
  if (text[at] !== open) return pos
  const length = text.slice(at, at + MAX_NAME).indexOf(close)
  return length < 0 ? pos : at + length + 1
}

function skipOptions(text, pairs, pos, count) {
  for (let i = 0; i < count; i++) {
    const option = readGroup(text, pairs, pos, '[')
    if (!option) break
    pos = option.next
  }
  return pos
}

/** Where the braced arguments at `pos` end. */
function groupsEnd(text, pairs, pos) {
  for (let i = 0; i < 5; i++) {
    const group = readGroup(text, pairs, pos, '{', text.length)
    if (!group) break
    pos = group.next
  }
  return pos
}

/** Every `\name` in masked text. `\\` and other symbols are stepped over. */
export function* commands(
  masked,
  atLetterFile = false,
  from = 0,
  to = masked.length
) {
  let atLetter = atLetterFile
  for (
    let i = masked.indexOf('\\', from);
    i >= 0 && i < to;
    i = masked.indexOf('\\', i)
  ) {
    let end = i + 1
    while (isLetter(masked.charCodeAt(end), atLetter)) end++
    if (end === i + 1) {
      i += 2
      continue
    }
    const name = masked.slice(i + 1, end)
    if (name === 'makeatletter') atLetter = true
    if (name === 'makeatother') atLetter = atLetterFile
    yield { name, start: i, end, atLetter }
    i = end
  }
}

// Names built inside a macro, such as `sec:#1`, are not names
function isBuilt(text, start, end) {
  for (let i = start; i < end; i++) {
    if ('\\{}#'.includes(text[i])) return true
  }
  return false
}

function addName(text, start, end, list) {
  while (start < end && /\s/.test(text[start])) start++
  while (end > start && /\s/.test(text[end - 1])) end--
  if (start === end || end - start > MAX_NAME) return
  const name = text.slice(start, end)
  if (name !== '*' && !name.includes('\n')) list.push({ name, start, end })
}

function addNames(text, group, list) {
  if (!group || group.end - group.start > MAX_LIST) return
  if (isBuilt(text, group.start, group.end)) return
  let from = group.start
  for (let i = group.start; i <= group.end; i++) {
    if (i === group.end || text[i] === ',') {
      addName(text, from, i, list)
      from = i + 1
    }
  }
}

/** A group that is one name. */
function addWhole(text, group, list) {
  if (group && !isBuilt(text, group.start, group.end)) {
    addName(text, group.start, group.end, list)
  }
}

/** `label=x` in the optional argument that starts at `pos`. */
function addOptionLabels(text, pairs, pos, list) {
  pos = skipDelimited(text, pos, '<', '>')
  const option = readGroup(text, pairs, pos, '[', MAX_OPTIONS)
  if (!option) return
  const content = text.slice(option.start, option.end)
  for (const match of content.matchAll(/(?<![a-zA-Z])label\s*=/g)) {
    const at = skipSpace(text, option.start + match.index + match[0].length)
    if (text[at] === '{') {
      addWhole(text, readGroup(text, pairs, at, '{', MAX_NAME), list)
    } else {
      let end = at
      while (end < option.end && text[end] !== ',' && end - at <= MAX_NAME) {
        end++
      }
      addWhole(text, { start: at, end }, list)
    }
  }
}

function citationGroups(text, pairs, command, pos) {
  const groups = []
  const several = /cites$/i.test(command) || command === 'footcitetexts'
  const volume = VOLUME_CITE.test(command)
  if (several) {
    pos = skipDelimited(text, pos, '(', ')')
    pos = skipDelimited(text, pos, '(', ')')
  }
  do {
    pos = skipDelimited(text, pos, '<', '>')
    if (volume) {
      const from = skipOptions(text, pairs, pos, 1)
      const number = readGroup(text, pairs, from, '{', MAX_LIST)
      if (!number) break
      pos = number.next
    }
    pos = skipOptions(text, pairs, pos, 2)
    const group = readGroup(text, pairs, pos, '{', MAX_LIST)
    if (!group) break
    groups.push(group)
    pos = group.next
  } while (several)
  return groups
}

/**
 * The arguments of a command that hold names: the group, the list of the result
 * that its names belong to, and whether it holds several.
 */
function nameGroups(text, pairs, name, pos) {
  const one = (list, group) => (group ? [{ list, group, several: false }] : [])
  if (LABEL_COMMANDS.has(name)) {
    const from = skipDelimited(text, pos, '<', '>')
    const next = skipOptions(text, pairs, from, 1)
    return one('labelDefs', readGroup(text, pairs, next, '{', MAX_NAME))
  }
  if (REF_COMMANDS.has(name)) {
    const found = []
    let from = skipOptions(text, pairs, pos, 3)
    for (let i = RANGE_COMMANDS.has(name) ? 2 : 1; i > 0; i--) {
      const group = readGroup(text, pairs, from, '{', MAX_LIST)
      if (!group) break
      found.push({ list: 'labelUses', group, several: true })
      from = group.next
    }
    return found
  }
  if (name === 'hyperref') {
    return one('labelUses', readGroup(text, pairs, pos, '[', MAX_NAME))
  }
  if (CITE_COMMANDS.has(name) || VOLUME_CITE.test(name)) {
    return citationGroups(text, pairs, name, pos).map(group => ({
      list: 'citeUses',
      group,
      several: true,
    }))
  }
  if (name === 'bibitem') {
    const from = skipOptions(text, pairs, pos, 1)
    return one('bibItems', readGroup(text, pairs, from, '{', MAX_NAME))
  }
  if (name === 'bib') {
    // \bib{key}{type}{fields} of amsrefs
    const key = readGroup(text, pairs, pos, '{', MAX_NAME)
    const type = key && readGroup(text, pairs, key.next, '{', MAX_NAME)
    return one('bibItems', type && readGroup(text, pairs, type.next) && key)
  }
  return []
}

/**
 * The names that a macro builds from its arguments, such as `fig:#1` in
 * `\newcommand{\figref}[1]{Figure~\ref{fig:#1}}`.
 */
function passedNames(text, pairs, args, bodies) {
  if (!args?.length || !bodies.length) return []
  if (bodies.some(body => body.end - body.start > MAX_WRAPPER)) return []
  const content = bodies
    .map(body => text.slice(body.start, body.end))
    .join('\n')
  if (!content.includes('#')) return []
  const uses = new Map()
  // How often each argument is a name of one kind
  const counts = new Map()
  const inside = bodies.flatMap(body => [
    ...commands(text, true, body.start, body.end),
  ])
  for (const { name, end } of inside) {
    const pos = text[end] === '*' ? end + 1 : end
    for (const { list, group, several } of nameGroups(text, pairs, name, pos)) {
      const value = text.slice(group.start, group.end)
      for (const part of several ? value.split(',') : [value]) {
        const match = /^([^#\\{}]*)#([1-9])([^#\\{}]*)$/.exec(part.trim())
        if (!match || match[2] > args.length) continue
        const [, prefix, number, suffix] = match
        const kind = [number, list.startsWith('label'), prefix, suffix].join()
        counts.set(kind, (counts.get(kind) ?? 0) + 1)
        const key = `${list},${kind}`
        if (!uses.has(key) && uses.size < MAX_PASSED) {
          uses.set(key, {
            kind,
            use: { list, several, arg: number - 1, prefix, suffix },
          })
        }
      }
    }
  }
  return [...uses.values()].map(({ kind, use }) => ({
    ...use,
    // An argument that is also printed, or names a file, can't be renamed
    fixed: content.split(`#${use.arg + 1}`).length - 1 > counts.get(kind),
  }))
}

/** The names in the arguments that a macro passes on. */
function addPassed(text, pairs, { args, uses }, pos, result) {
  const groups = []
  for (const arg of args) {
    if (arg === 's') {
      const at = skipSpace(text, pos)
      if (text[at] === '*') pos = at + 1
      groups.push(null)
      continue
    }
    const open = arg === 'o' ? '[' : '{'
    const group = readGroup(text, pairs, pos, open, MAX_LIST)
    if (!group && arg === 'm') break
    if (group) pos = group.next
    groups.push(group)
  }
  for (const { list, several, arg, prefix, suffix, fixed } of uses) {
    const found = []
    if (several) addNames(text, groups[arg], found)
    else addWhole(text, groups[arg], found)
    found.forEach(({ name, start, end }, i) => {
      // `fig:#1` makes `fig:a,b` of a list: only its ends get what is added
      const passed = {
        prefix: i === 0 ? prefix : '',
        suffix: i === found.length - 1 ? suffix : '',
        fixed,
      }
      result[list].push({
        name: passed.prefix + name + passed.suffix,
        start,
        end,
        passed,
      })
    })
  }
}

/** The `\name` at `pos`, braced or not. */
function readCommandName(text, pos, atLetter) {
  pos = skipSpace(text, pos)
  const braced = text[pos] === '{'
  if (braced) pos = skipSpace(text, pos + 1)
  if (text[pos] !== '\\') return null
  let end = pos + 1
  while (isLetter(text.charCodeAt(end), atLetter)) end++
  if (end === pos + 1 || end - pos > MAX_NAME) return null
  let next = end
  if (braced) {
    next = skipSpace(text, end)
    if (text[next] !== '}') return null
    next++
  }
  return { name: text.slice(pos, end), start: pos, end, next }
}

const plain = count => Array.from({ length: count }, () => 'm')

/** The arguments in `[2][default]`, and where they end. */
function countedArguments(text, pairs, pos) {
  const count = readGroup(text, pairs, pos, '[', 10)
  if (!count) return { args: [], next: pos }
  const args = plain(
    Math.min(Number(text.slice(count.start, count.end)) || 0, 9)
  )
  const first = readGroup(text, pairs, count.next, '[')
  if (first && args.length) args[0] = 'o'
  return { args, next: first ? first.next : count.next }
}

/** The arguments in a specification such as `s O{x} m`, if all are known. */
function specifiedArguments(text, spec) {
  if (spec.end - spec.start > MAX_NAME) return undefined
  const args = text
    .slice(spec.start, spec.end)
    .replace(/O\s*\{[^{}]*\}/g, 'o')
    .replace(/[\s+!]/g, '')
  return /^[mos]{1,9}$/.test(args) ? [...args] : undefined
}

/** What follows the name in a definition: where it ends, and its parts. */
function definitionParts(text, pairs, command, pos) {
  if (OTHER_DEFINERS.has(command)) return {}
  if (command === 'let') {
    pos = skipSpace(text, pos)
    if (text[pos] === '=') pos = skipSpace(text, pos + 1)
    if (text[pos] !== '\\') return { end: pos + 1 }
    let end = pos + 1
    while (isLetter(text.charCodeAt(end), true)) end++
    return { end: Math.max(end, pos + 2) }
  }
  if (DEF_COMMANDS.has(command)) {
    for (let i = pos; i < pos + MAX_NAME && i < text.length; i++) {
      if (text[i] === '\\') i++
      else if (text[i] === '{') {
        const body = readGroup(text, pairs, i)
        const parameters = text.slice(pos, i).trim()
        const args = /^(?:#[1-9])+$/.test(parameters)
          ? plain(parameters.length / 2)
          : undefined
        return { end: body?.next, args, body }
      }
    }
    return {}
  }
  if (DOCUMENT_COMMAND.test(command) || DOCUMENT_ENVIRONMENT.test(command)) {
    const spec = readGroup(text, pairs, pos)
    if (!spec) return {}
    const body = readGroup(text, pairs, spec.next)
    // The end of an environment has the arguments too
    const last =
      body && DOCUMENT_ENVIRONMENT.test(command)
        ? readGroup(text, pairs, body.next)
        : null
    return { end: body?.next, args: specifiedArguments(text, spec), body, last }
  }
  const { args, next } = countedArguments(text, pairs, pos)
  const body = readGroup(text, pairs, next)
  return { end: body?.next, args, body }
}

function addDefinition(text, pairs, command, result) {
  let pos = command.end
  if (text[pos] === '*') pos++
  const target = readCommandName(text, pos, command.atLetter)
  if (!target) return undefined
  const parts = definitionParts(text, pairs, command.name, target.next)
  const provides = /^provide/i.test(command.name)
  result.macroDefs.push({
    name: target.name,
    start: target.start,
    end: target.end,
    defStart: command.start,
    defEnd: parts.end,
    // It belongs to LaTeX or a package
    renews:
      /^renew/i.test(command.name) ||
      (provides && KERNEL_COMMANDS.has(target.name)),
    provides,
  })
  // A \label that is made to do more still defines a label
  if (!LABEL_COMMANDS.has(target.name.slice(1))) {
    addWrapper(text, pairs, target.name, parts, result)
  }
  return target.start
}

function addWrapper(text, pairs, key, { args, body, last }, result) {
  const uses = passedNames(text, pairs, args, [body, last].filter(Boolean))
  if (uses.length) result.wrappers.push([key, { args, uses }])
}

/** What a file includes, and what defines names that can't be seen here. */
function addProjectFacts(text, pairs, name, pos, conditional, result) {
  const read = from => readGroup(text, pairs, from, '{', MAX_NAME)
  const value = group => group && text.slice(group.start, group.end).trim()
  const add = (list, item) => {
    if (item && list.length < MAX_INCLUDES) list.push(item)
  }
  const addAll = (list, from) => {
    const group = readGroup(text, pairs, from, '{', MAX_LIST)
    for (const item of value(group)?.split(',') ?? []) add(list, item.trim())
  }
  const includes = conditional ? result.maybeIncludes : result.includes
  if (INCLUDE_COMMANDS.has(name)) {
    add(includes, value(read(pos)))
  } else if (IMPORT_COMMANDS.has(name)) {
    const folder = read(pos)
    const file = folder && value(read(folder.next))
    add(includes, file && `${value(folder)}/${file}`)
  } else if (PACKAGE_COMMANDS.has(name)) {
    addAll(result.packages, skipOptions(text, pairs, pos, 1))
  } else if (CLASS_COMMANDS.has(name)) {
    if (name === 'documentclass') result.isRoot = true
    addAll(result.classes, skipOptions(text, pairs, pos, 1))
  } else if (BIBLIOGRAPHY_COMMANDS.has(name)) {
    addAll(result.bibFiles, skipOptions(text, pairs, pos, 1))
  } else if (/^z?external(cite)?document$/.test(name)) {
    result.hasExternal = true
  } else if (/^(new|renew)tcbtheorem$/.test(name)) {
    // \newtcbtheorem[init]{name}{title}{options}{prefix} labels prefix:key
    let group
    let next = skipOptions(text, pairs, pos, 1)
    for (let i = 0; i < 4; i++) {
      group = readGroup(text, pairs, next)
      if (!group) return
      next = group.next
    }
    result.labelPrefixes.push(`${value(group)}:`)
  }
}

/** The environment, theorem or counter that a command makes. */
function addEnvironment(text, pairs, pos, result) {
  const from = skipOptions(text, pairs, pos, 1)
  const group = readGroup(text, pairs, from, '{', MAX_NAME)
  if (group && result.environments.length < MAX_INCLUDES) {
    result.environments.push(text.slice(group.start, group.end).trim())
  }
}

/** Bib entry keys, and the keys that fields such as crossref point to. */
function scanBib(text, pairs, offset, result) {
  const entry = /@[ \t]*([a-zA-Z]+)\s*([{(])/g
  const key = /\s*([^\s,{}()"#%\\=]+)\s*(?=[,})])/y
  const first = result.bibKeys.length
  let match
  while ((match = entry.exec(text))) {
    const type = match[1].toLowerCase()
    const open = entry.lastIndex - 1
    if (type === 'comment' && pairs[open] > 0) entry.lastIndex = pairs[open]
    if (['comment', 'preamble', 'string'].includes(type)) continue
    key.lastIndex = entry.lastIndex
    const found = key.exec(text)
    if (!found || found[1].length > MAX_NAME) continue
    const start = offset + found.index + found[0].indexOf(found[1])
    result.bibKeys.push({
      name: found[1],
      start,
      end: start + found[1].length,
      entryStart: offset + match.index,
    })
  }
  const field =
    /(?<![\w-])(crossref|xref|xdata|related|entryset|ids)\s*=\s*[{"]([^{}"\\#]{0,2000})[}"]/gi
  const entries = result.bibKeys.slice(first)
  let current = -1
  while ((match = field.exec(text))) {
    const end = field.lastIndex - 1
    const keys = []
    addNames(text, { start: end - match[2].length, end }, keys)
    while (entries[current + 1]?.start < offset + match.index) current++
    // Other names of the entry
    const isAlias = match[1].toLowerCase() === 'ids'
    if (isAlias && current < 0) continue
    for (const { name, start, end } of keys) {
      const item = { name, start: offset + start, end: offset + end }
      if (isAlias) {
        const { entryStart } = entries[current]
        result.bibKeys.push({ ...item, entryStart })
      } else {
        result.citeUses.push(item)
      }
    }
  }
}

/**
 * @param {string} text the whole document
 * @param {string} path its name, which says how to read it
 * @param {{
 *   macros?: { has: (name: string) => boolean },
 *   wrappers?: Map<string, object>,
 *   spans?: boolean
 * }} [options]
 *   macro names, with the backslash, whose uses are wanted; the `wrappers` of
 *   the project's files, whose arguments hold names; and whether to tell where
 *   each command with names begins and ends
 */
export function scan(text, path, { macros, wrappers, spans = false } = {}) {
  const result = {
    labelDefs: [],
    labelUses: [],
    citeUses: [],
    bibKeys: [],
    bibItems: [],
    macroDefs: [],
    macroUses: [],
    /** @type {[string, object][]} */
    wrappers: [],
    /**
     * The commands with names, up to the end of their last argument.
     * @type {{
     *   start: number,
     *   end: number,
     *   items: { name: string, start: number, end: number }[]
     * }[]}
     */
    spans: [],
    includes: [],
    // Those that depend on a condition
    maybeIncludes: [],
    packages: [],
    classes: [],
    environments: [],
    bibFiles: [],
    // Files that the document writes itself
    writtenFiles: [],
    labelPrefixes: [],
    isRoot: false,
    hasExternal: false,
  }
  const bib = isBibPath(path)
  if (!bib && !isLatexPath(path)) return result
  const masked = bib ? text : mask(text)
  const pairs = matchPairs(masked)
  if (bib) scanBib(text, pairs, 0, result)

  // How many \if..\fi are open, and where the arguments of an \iftoggle end
  let conditions = 0
  let branchesEnd = 0
  let previous = ''
  // The name in \renewcommand\cite[1]{..} is not a use of \cite
  let definedAt = -1
  // Where the text of the last filecontents ends
  let writtenEnd = 0

  const followConditions = ({ name, end }) => {
    if (name === 'fi') {
      conditions = Math.max(0, conditions - 1)
    } else if (/^if/.test(name)) {
      if (name === 'iff' || ['newif', 'let'].includes(previous)) return
      if (name === 'ifthenelse' || masked[end] === '{') {
        branchesEnd = Math.max(branchesEnd, groupsEnd(masked, pairs, end))
      } else {
        conditions++
      }
    } else if (/^If[A-Z]/.test(name) || BRANCH_COMMANDS.has(name)) {
      const from = skipDelimited(masked, end, '<', '>')
      branchesEnd = Math.max(branchesEnd, groupsEnd(masked, pairs, from))
    }
  }

  const readNames = ({ name, start, end }, pos) => {
    const groups = nameGroups(masked, pairs, name, pos).filter(
      ({ list }) => !bib || list === 'labelUses' || list === 'citeUses'
    )
    if (!groups.length) return false
    const items = []
    for (const { list, group, several } of groups) {
      const from = result[list].length
      if (several) addNames(masked, group, result[list])
      else addWhole(masked, group, result[list])
      items.push(...result[list].slice(from))
    }
    // It may point to a \hypertarget
    if (name === 'hyperlink') for (const item of items) item.unsure = true
    if (spans) {
      result.spans.push({
        start,
        end: groups[groups.length - 1].group.next,
        items,
      })
    }
    return true
  }

  const readCommand = (command, conditional) => {
    const { name, start, end } = command
    const pos = masked[end] === '*' ? end + 1 : end
    // A project's own \fref wins over the one of a package
    const wrapper = !bib && wrappers?.get(`\\${name}`)
    if (wrapper) {
      const from = wrapper.args[0] === 's' ? end : pos
      addPassed(masked, pairs, wrapper, from, result)
      return
    }
    if (readNames(command, pos) || bib) return
    if (name === 'begin') {
      const env = readGroup(masked, pairs, pos, '{', MAX_NAME)
      if (!env) return
      const envName = masked.slice(env.start, env.end)
      const passing = wrappers?.get(envName)
      if (passing) addPassed(masked, pairs, passing, env.next, result)
      if (!UNLABELLED.test(envName)) {
        addOptionLabels(masked, pairs, env.next, result.labelDefs)
      }
      if (/^filecontents\*?$/.test(envName)) {
        const from = skipOptions(masked, pairs, env.next, 1)
        const file = readGroup(masked, pairs, from, '{', MAX_NAME)
        if (file) {
          result.writtenFiles.push(masked.slice(file.start, file.end).trim())
        }
        // Not again for a \begin in the text of the file
        if (env.next >= writtenEnd) {
          const stop = masked.indexOf('\\end{filecontents', env.next)
          // Unmasked: a % in a bib field is not a comment
          const body = text.slice(env.next, stop < 0 ? text.length : stop)
          writtenEnd = env.next + body.length
          scanBib(body, matchPairs(body), env.next, result)
        }
      }
    } else if (name === 'lstinputlisting') {
      addOptionLabels(masked, pairs, pos, result.labelDefs)
    } else if (
      NEW_COMMANDS.has(name) ||
      DEF_COMMANDS.has(name) ||
      OTHER_DEFINERS.has(name) ||
      DOCUMENT_COMMAND.test(name) ||
      name === 'let'
    ) {
      definedAt = addDefinition(masked, pairs, command, result) ?? -1
    } else if (
      ENVIRONMENT_COMMAND.test(name) ||
      DOCUMENT_ENVIRONMENT.test(name)
    ) {
      const env = readGroup(masked, pairs, pos, '{', MAX_NAME)
      if (!env) return
      const parts = definitionParts(masked, pairs, name, env.next)
      const key = masked.slice(env.start, env.end)
      addWrapper(masked, pairs, key, parts, result)
      addEnvironment(masked, pairs, pos, result)
    } else {
      if (ENVIRONMENT_MAKERS.test(name)) {
        addEnvironment(masked, pairs, pos, result)
      }
      addProjectFacts(masked, pairs, name, pos, conditional, result)
    }
  }

  for (const command of commands(masked, AT_LETTER_FILE.test(path))) {
    const { name, start, end } = command
    if (macros) {
      const full = masked.slice(start, end)
      if (macros.has(full)) result.macroUses.push({ name: full, start, end })
    }
    if (start === definedAt) continue
    followConditions(command)
    previous = name
    const conditional = conditions > 0 || start < branchesEnd
    const { labelDefs, bibItems } = result
    const counts = [labelDefs.length, bibItems.length]
    readCommand(command, conditional)
    if (!conditional) continue
    for (const item of [
      ...labelDefs.slice(counts[0]),
      ...bibItems.slice(counts[1]),
    ]) {
      item.conditional = true
    }
  }
  return result
}

export function definitionsOf(result, type) {
  if (type === 'label') return result.labelDefs.filter(def => !def.isLost)
  if (type === 'macro') return result.macroDefs
  return [...result.bibKeys, ...result.bibItems]
}

/** Every place a name is written, in order and without repeats. */
export function occurrencesOf(result, type, name) {
  const lists = {
    label: [result.labelDefs, result.labelUses],
    citation: [
      result.bibKeys,
      result.bibItems,
      result.citeUses,
      // Typst's @name, for the caller to know that it is not a label
      result.labelUses.filter(({ either }) => either),
    ],
    macro: [result.macroUses],
  }[type]
  const found = new Map()
  for (const list of lists) {
    for (const item of list) {
      if (item.name === name) found.set(item.start, item)
    }
  }
  return [...found.values()].sort((a, b) => a.start - b.start)
}

/** 1-based line and 0-based column for offsets. */
export function lineCounter(text) {
  const starts = [0]
  for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) {
    starts.push(i + 1)
  }
  return offset => {
    let low = 0
    let high = starts.length - 1
    while (low < high) {
      const middle = (low + high + 1) >> 1
      if (starts[middle] <= offset) low = middle
      else high = middle - 1
    }
    return { line: low + 1, column: offset - starts[low] }
  }
}
