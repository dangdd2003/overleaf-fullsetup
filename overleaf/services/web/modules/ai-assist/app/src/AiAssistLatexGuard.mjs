// Refuses an agent edit that adds a LaTeX reference outside the project, or a
// command-execution primitive. The edited document is compiled afterwards, so
// the text the agent introduces must not read files outside the project, run
// commands or write outside the project.
//
// Only what the edit introduces is judged: each finding is counted in the text
// before and after the edit, and an extra one is a refusal. A reference the
// document already had is left alone, so users can edit around it.
//
// This is a guard on the common forms, not a TeX parser. Macros that build a
// path (other than \jobname) are refused outright, because they can expand to
// anything; catcode tricks are out of scope.
//
// How much of a file is judged depends on what it is written in (latexPartOf).
//
// Code that packages, R and other programs run when the project compiles is not
// refused here: the user approves a change to it (changesRCode).

import {
  codeLanguageOf,
  formatOf,
  hasRChunks,
} from '../../shared/file-format.mjs'

/** Commands whose arguments are file names, and how many arguments hold them. */
const FILE_COMMANDS = {
  input: 1,
  '@input': 1,
  '@@input': 1,
  '@iinput': 1,
  subfile: 1,
  subfileinclude: 1,
  includestandalone: 1,
  markdownInput: 1,
  include: 1,
  InputIfFileExists: 1,
  IfFileExists: 1,
  includegraphics: 1,
  lstinputlisting: 1,
  verbatiminput: 1,
  VerbatimInput: 1,
  inputminted: 2,
  includepdf: 1,
  includesvg: 1,
  import: 2,
  subimport: 2,
  loadglsentries: 1,
  pdfximage: 1,
  usepackage: 1,
  RequirePackage: 1,
  documentclass: 1,
  LoadClass: 1,
  LoadClassWithOptions: 1,
  bibliography: 1,
  addbibresource: 1,
  addglobalbib: 1,
  addsectionbib: 1,
  graphicspath: 1,
}
/** Comma-separated name lists: each name is a file or package. */
const LIST_COMMANDS = new Set([
  'usepackage',
  'RequirePackage',
  'documentclass',
  'LoadClass',
  'LoadClassWithOptions',
  'bibliography',
  'addbibresource',
  'addglobalbib',
  'addsectionbib',
])
const STREAM_COMMANDS = ['openin', 'openout']
const LUA_COMMANDS = ['directlua', 'luaexec', 'latelua', 'luadirect', 'everylua']
const LUA_DANGER =
  /\b(?:os|io|lfs|package|debug)\s*\.|\b(?:require|dofile|loadfile|loadstring|load)\s*[("'[]/g

/** The text a refused edit is answered with: generic, names no system detail. */
export const LATEX_ESCAPE_MESSAGE =
  'This edit adds a reference to a file outside this project, or to a command-execution primitive, which is not allowed. Use paths relative to the project and remove the reference.'

// Characters one check may read again from inside a command. A document reads a
// small part of this; text built so that every command is read to the end of the
// file would hold up the server.
const MAX_RESCANNED_CHARS = 20_000_000
class RescanLimitError extends Error {}

function spend(budget, chars) {
  budget.left -= chars
  if (budget.left < 0) throw new RescanLimitError()
}

const SPACE = /\s*/y

/** Where the white space at an index ends. */
function afterSpace(text, index) {
  SPACE.lastIndex = index
  SPACE.exec(text)
  return SPACE.lastIndex
}

/** The text as TeX reads it, without comments. "\\%" is a sign, no comment. */
function withoutComments(text) {
  return text.replace(/(?<!\\)((?:\\\\)*)%[^\n]*(?:\n[ \t]*)?/g, '$1')
}

/** Where the [...] at text[start] ends. A "]" inside braces does not end it. */
function optionsEnd(text, start, budget) {
  let depth = 0
  for (let i = start + 1; i < text.length; i++) {
    spend(budget, 1)
    if (text[i] === '\\') i++
    else if (text[i] === '{') depth++
    else if (text[i] === '}') depth--
    else if (text[i] === ']' && depth <= 0) return i + 1
  }
  return -1
}

/** Reads a balanced {...} group starting at text[start]. */
function readGroup(text, start, budget) {
  let depth = 0
  for (let i = start; i < text.length; i++) {
    spend(budget, 1)
    const ch = text[i]
    if (ch === '\\') {
      i++
      continue
    }
    if (ch === '{') depth++
    else if (ch === '}') {
      depth--
      if (depth === 0) return { value: text.slice(start + 1, i), end: i + 1 }
    }
  }
  return null
}

/**
 * Why a file name escapes the project, or null when it stays inside it. The
 * name is what TeX would open: absolute, parent-relative, home-relative, a
 * pipe, a URL scheme, or built from macros.
 */
export function escapingPath(value) {
  // TeX drops the quotes around a name with spaces
  const raw = String(value ?? '').replace(/"/g, '').trim()
  if (!raw) return null
  if (/[\0|]/.test(raw)) return 'pipe'
  // kpathsea expands $VAR and ~ in file names
  if (/[$~]/.test(raw)) return 'expansion'
  // \jobname is the document's own name, so it stays in the project
  const withoutJobname = raw.replace(/\\jobname(?![A-Za-z@])/g, 'JOB')
  if (withoutJobname.includes('\\')) return 'macro'
  if (/^[/\\]/.test(withoutJobname)) return 'absolute'
  if (/^[A-Za-z]:/.test(withoutJobname)) return 'drive'
  if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(withoutJobname)) return 'scheme'
  if (withoutJobname.split(/[\\/]/).includes('..')) return 'parent'
  return null
}

/** Shell-escape spellings, after the TeX noise that can split them is removed. */
function shellFindings(text) {
  const flat = text
    .replace(/\\(?:csname|endcsname|string|relax|noexpand|space|empty)(?![A-Za-z@])/g, '')
    .replace(/\s+/g, '')
  const writes = flat.match(/write18/g)?.length ?? 0
  const escapes = flat.match(/(?:\\|\.)(?:pdf|lua)?shell_?escape/gi)?.length ?? 0
  return [
    ...Array(writes).fill('shell:write18'),
    ...Array(escapes).fill('shell:shellescape'),
  ]
}

const UNBRACED_NAME = /[^\s{}\\%]*/y
// \input also takes the macros after it into the name, save those that end it
const UNBRACED_INPUT =
  /(?:[^\s{}\\%]|\\(?!(?:relax|fi|else|or|par|endgroup|egroup|endinput)(?![A-Za-z@]))[A-Za-z@]+)*/y

/** Labels for every file reference, stream and Lua primitive in `text`. */
export function latexEscapeFindings(text) {
  const src = String(text ?? '')
  // A comment can split a name or hide it, so both readings count
  const read = withoutComments(src)
  const found = escapesIn(src)
  return [...found, ...(read === src ? found : escapesIn(read))]
}

function escapesIn(src) {
  const found = [...shellFindings(src)]
  const budget = { left: MAX_RESCANNED_CHARS }
  const skipSpace = i => {
    const from = i
    while (/\s/.test(src[i] ?? '')) i++
    spend(budget, i - from)
    return i
  }

  for (const cmd of Object.keys(FILE_COMMANDS)) {
    const count = FILE_COMMANDS[cmd]
    const re = new RegExp(`\\\\${cmd}(?![A-Za-z@])`, 'g')
    for (const hit of src.matchAll(re)) {
      let i = hit.index + hit[0].length
      // Optional [...] arguments come first
      for (;;) {
        i = skipSpace(i)
        if (src[i] !== '[') break
        const end = optionsEnd(src, i, budget)
        if (end === -1) break
        i = end
      }
      for (let k = 0; k < count; k++) {
        i = skipSpace(i)
        if (src[i] === '{') {
          const group = readGroup(src, i, budget)
          if (!group) break
          i = group.end
          const values =
            cmd === 'graphicspath'
              ? [...group.value.matchAll(/\{([^{}]*)\}/g)].map(m => m[1])
              : LIST_COMMANDS.has(cmd)
                ? group.value.split(',')
                : [group.value]
          // A name costs more to judge than a character to read
          spend(budget, values.length * 50)
          for (const value of values) {
            const reason = escapingPath(value)
            if (reason) found.push(`path:${cmd}:${reason}:${value.trim()}`)
          }
        } else {
          // An unbraced name runs to the next space or group
          const name = cmd.endsWith('input') ? UNBRACED_INPUT : UNBRACED_NAME
          name.lastIndex = i
          const token = name.exec(src)[0]
          if (!token) break
          i += token.length
          spend(budget, token.length)
          const reason = escapingPath(token)
          if (reason) found.push(`path:${cmd}:${reason}:${token}`)
        }
      }
    }
  }

  for (const cmd of STREAM_COMMANDS) {
    const re = new RegExp(`\\\\${cmd}(?![A-Za-z@])`, 'g')
    for (const hit of src.matchAll(re)) {
      const rest = src.slice(hit.index + hit[0].length)
      const head = /^\s*(?:\d+|\\[A-Za-z@]+)?\s*=?\s*/.exec(rest)
      let i = head[0].length
      let value
      if (rest[i] === '{') {
        value = readGroup(rest, i, budget)?.value
      } else {
        value = /^[^\s{}\\%]+/.exec(rest.slice(i))?.[0]
      }
      const reason = value === undefined ? null : escapingPath(value)
      if (reason) found.push(`path:${cmd}:${reason}:${value.trim()}`)
    }
  }

  // A file command given another name, or spelled out with \csname, is not
  // seen by the path checks above, so the alias itself is the reference
  const FILE_CMD_NAMES =
    'input|include|openin|openout|write|read|@input|includegraphics|usepackage|IfFileExists|InputIfFileExists'
  for (const m of src.matchAll(
    new RegExp(`\\\\(?:let|futurelet)\\s*\\\\[A-Za-z@]+\\s*(?:=\\s*)?\\\\(${FILE_CMD_NAMES})(?![A-Za-z@])`, 'g')
  )) {
    found.push(`alias:${m[1]}`)
  }
  for (const m of src.matchAll(new RegExp(`\\\\csname\\s*(${FILE_CMD_NAMES})(?![A-Za-z@])`, 'g'))) {
    found.push(`csname:${m[1]}`)
  }

  // ^^2f is / and ^^5c is \, in names and commands alike. ^^M and the other
  // control characters are ordinary.
  for (const _ of src.matchAll(/\^\^(?![@-_])/g)) found.push('caret')

  const luaBodies = []
  for (const cmd of LUA_COMMANDS) {
    const re = new RegExp(`\\\\${cmd}\\*?(?![A-Za-z@])`, 'g')
    for (const hit of src.matchAll(re)) {
      const i = skipSpace(hit.index + hit[0].length)
      if (src[i] === '{') luaBodies.push(readGroup(src, i, budget)?.value ?? '')
    }
  }
  // One without an end runs to the end of the text
  for (const m of src.matchAll(/\\begin\{luacode\*?\}((?:(?!\\end\{luacode)[\s\S])*)/g)) {
    luaBodies.push(m[1])
  }
  for (const body of luaBodies) {
    for (const m of body.matchAll(LUA_DANGER)) {
      found.push(`lua:${m[0].replace(/[\s("'[]/g, '')}`)
    }
  }
  return found
}

// Files of these languages are listed in a document, never read by LaTeX as its
// own text. Any other code or text file may be: \input takes every name.
const LISTED_LANGUAGES = new Set([
  'Python',
  'MATLAB',
  'Haskell',
  'Lean',
  'Make',
  'YAML',
])

/** A line of Markdown without its closed code spans. A raw LaTeX span stays. */
function withoutCodeSpans(line) {
  const parts = line.split(/(`+)/)
  const closes = []
  const next = new Map()
  for (let i = parts.length - 2; i > 0; i -= 2) {
    closes[i] = next.get(parts[i].length)
    next.set(parts[i].length, i)
  }
  let out = parts[0]
  for (let i = 1; i < parts.length; i += 2) {
    const close = closes[i]
    if (close && !parts[close + 1].startsWith('{=')) i = close
    else out += parts[i]
    out += ` ${parts[i + 1]}`
  }
  return out
}

/** Markdown without its closed code blocks and code spans. Raw blocks stay. */
function withoutMarkdownCode(text) {
  const out = []
  let block = null
  for (const line of text.split('\n')) {
    if (block) {
      block.lines.push(line)
      const fence = /^ {0,3}(`{3,}|~{3,}(?!~))\s*$/.exec(line)?.[1]
      if (fence?.[0] === block.fence[0] && fence.length >= block.fence.length) {
        block = null
      }
      continue
    }
    const open = /^ {0,3}(`{3,}|~{3,}(?!~))([^`]*)$/.exec(line)
    if (open && !open[2].includes('{=')) {
      block = { fence: open[1], lines: [line] }
    } else {
      out.push(withoutCodeSpans(line))
    }
  }
  // A block that never closes is not one everywhere, so it is judged
  return (block ? out.concat(block.lines) : out).join('\n')
}

/**
 * R Markdown without the code R runs. Any change to that code asks the user
 * (changesRCode). Other code blocks stay: this file is compiled.
 */
function withoutRCode(text) {
  const out = []
  let chunk = null
  for (const line of text.split('\n')) {
    if (chunk) {
      chunk.push(line)
      if (/^[\t >]*`{3,}\s*$/.test(line)) chunk = null
    } else if (/^[\t >]*`{3,}\s*\{[A-Za-z].*\}\s*$/.test(line)) {
      chunk = [line]
    } else {
      out.push(line.replace(/`r[ #][^`]+`/g, ' '))
    }
  }
  return (chunk ? out.concat(chunk) : out).join('\n')
}

/** Whether LaTeX is taken to read only part of the file, or nothing of it. */
export function isPartlyJudged(path) {
  return (
    formatOf(path) === 'markdown' || LISTED_LANGUAGES.has(codeLanguageOf(path))
  )
}

/** The text of a file that LaTeX may run. */
function latexPartOf(path, text) {
  if (!isPartlyJudged(path)) return text
  if (hasRChunks(path)) return withoutRCode(text)
  return formatOf(path) === 'markdown' ? withoutMarkdownCode(text) : ''
}

/**
 * The first reference `after` adds over `before`, as a label, or null when the
 * edit adds none. Pre-existing references are never counted. With `path`, only
 * the part of that file that LaTeX may run is judged.
 */
export function introducedLatexEscape(before, after, path) {
  const partOf = text => (path ? latexPartOf(path, text) : text)
  const counts = new Map()
  try {
    for (const label of latexEscapeFindings(partOf(before))) {
      counts.set(label, (counts.get(label) || 0) + 1)
    }
    for (const label of latexEscapeFindings(partOf(after))) {
      const left = counts.get(label) || 0
      if (left > 0) counts.set(label, left - 1)
      else return label
    }
  } catch (err) {
    // Not judged to the end, so not allowed
    if (err instanceof RescanLimitError) return 'unreadable'
    throw err
  }
  return null
}

// Commands that print a file's name or its text and never run it. A name beside
// any other command in the same group still counts.
const PRINTED_FILE =
  /(\\inputminted\s*(?:\[[^\][]*\]\s*)?\{[^{}\\]*\}|\\(?:lstinputlisting|verbatiminput|VerbatimInput|texttt|path|url)\*?(?:\s*\[[^\][]*\])?)\s*\{[^{}\\]*\}/g

// A document that gives one of these a meaning of its own may run the file
const PRINTING_REDEFINED =
  /\\(?:[egx]?def|let|(?:re)?newcommand|providecommand|DeclareRobustCommand)\*?[\s{]*\\(?:inputminted|lstinputlisting|verbatiminput|VerbatimInput|texttt|path|url)(?![A-Za-z@])/

/**
 * The text with the names in it as TeX opens them, listings aside: without
 * comments, with \jobname as the compile sets it, and in one case, because TeX
 * finds a file by another case too.
 */
function unprinted(text) {
  const read = text => text.replace(/\\jobname(?![A-Za-z@])\s*/g, 'output').toLowerCase()
  const named = PRINTING_REDEFINED.test(text)
    ? text
    : text.replace(PRINTED_FILE, '$1 ')
  return `${read(named)}\n${read(withoutComments(named))}`
}

/** Whether the document names the file anywhere but in a listing. */
export function namesFile(text, path) {
  return unprinted(text).includes(path.split('/').pop().toLowerCase())
}

/**
 * The files LaTeX is not taken to read whole (isPartlyJudged) that `after` names
 * and `before` does not, listings aside, in lower case. A name with signs in it
 * is cut short.
 */
export function newlyNamedFiles(before, after) {
  const wordsIn = text =>
    new Set(unprinted(text).match(/[\p{L}\p{N}_.+-]+/gu) ?? [])
  const named = wordsIn(before)
  return [...wordsIn(after)].filter(
    name => !named.has(name) && isPartlyJudged(name)
  )
}

// The marks knitr looks for, for every kind of file it reads, because it guesses
// the kind from the text. More than it runs is taken as code, never less.
const R_BLOCKS = [
  // Closed only by the fence it opened with
  [/^[\t >]*`{3,}(?=\s*\{)/, (line, open) => line.trimEnd() === open],
  [/^\s*<<.*>>=/, line => /^\s*@\s*(?:%.*)?$/.test(line)],
  [/begin.rcode/, line => /end.rcode/.test(line)],
  [/^\s*\.\.\s+\{r/, line => /^\s*\.\. \.\.\s*$/.test(line)],
]
const R_INLINE =
  /`(?:r[ #]|\{)[^`]*|\\(?:Sexpr|rinline)\{[^}]*|<%[^%]*|rinline.*|:r:`[^`]*|@r [^@]*|\+r [^+]*/g

// The same for LaTeX, where "``r" is an opening quote
const R_INLINE_OF_LATEX = /\\(?:Sexpr|rinline)\{[^}]*/g
// A tag starts a YAML value, so no letter or digit stands before it. R runs the
// values of !r and !expr, also as !!expr, !<expr>, !%72 or with a %TAG of its own
const YAML_TAG = /(?<![\p{L}\p{N}_])![\w%<!-]/u

/** Everything in the text that R may run when the project compiles. */
function rCodeIn(path, text) {
  // R ends a line at a lone carriage return too
  const lines = text.split(/\r\n?|\n/)
  const code = []
  for (const [start, isEnd] of R_BLOCKS) {
    let open = null
    for (const line of lines) {
      if (open === null) {
        open = start.exec(line)?.[0] ?? null
        if (open !== null) code.push(line)
      } else {
        code.push(line)
        if (isEnd(line, open)) open = null
      }
    }
  }
  const from = lines.findIndex(line => /^---\s*$/.test(line))
  if (from !== -1) {
    const end = lines.findIndex(
      (line, i) => i > from && /^(?:---|\.\.\.)\s*$/.test(line)
    )
    const matter = lines.slice(from, end === -1 ? undefined : end).join('\n')
    if (YAML_TAG.test(matter)) code.push(matter)
  }
  const inline = formatOf(path) === 'latex' && !hasRChunks(path)
    ? R_INLINE_OF_LATEX
    : R_INLINE
  return [...code, ...(text.match(inline) ?? [])].join('\n')
}

/**
 * Whether the edit changes R code in a file that has none that runs by itself.
 * It runs when an R document of the project takes the file in as a child.
 */
export function changesChildCode(path, before, after) {
  return (
    ['markdown', 'latex', 'text'].includes(formatOf(path)) &&
    !hasRChunks(path) &&
    rCodeIn(path, before) !== rCodeIn(path, after)
  )
}

// Environments whose text a program runs. latexmk runs the code of pythontex and
// Asymptote by itself, and the other packages do it through the shell, which the
// compile gives them.
const PYTHONTEX =
  '(?:py|pylab|sympy|rb|ruby|jl|julia|oct|sage|bash|rs|rust|R|pl|perl|js)(?:con)?(?:code|console|consolecode|block|sub|verbatim)'
// A name under which a file that LaTeX writes is run later
const RUN_NAME =
  '(?:rc|profile|environ|config|\\.(?:r|rdata|rda|rds|py|lua|asy|mp|epsi?|ps|pro|sh|pl))\\s*'
const RUN_ENVIRONMENT = new RegExp(
  `\\\\(?:begin\\s*\\{\\s*(?:(${PYTHONTEX}|python|pyconsole|sageblock|sagesilent|sageexample|bash|asy|asydef|gnuplot|dot2tex|plantuml|luacode)\\*?\\s*\\}|(filecontents)\\*?\\})|(${PYTHONTEX})(?![A-Za-z@]))`,
  'gi'
)
const RUN_FILE = new RegExp(`\\s*\\{[^{}\\n]*${RUN_NAME}\\}`, 'iy')
const RUN_PACKAGE_NAMES =
  '(?:pythontex|python|sagetex|bashful|gnuplottex|asymptote|dot2texi|graphviz|plantuml|pyluatex|perltex|runcode|iexec|robust-externalize|texsurgery)'
// What is no name of a language, a style or a picture, but means something to
// the shell, or names a file with a lexer in it
const SHELL_SIGNS = /[;&`<>'"$()|]|\.py\b/
const ANY = /^/
/** Commands that run a program: the arguments they take, and when they do. */
const RUN_COMMANDS = [
  ['write\\s*18|ShellEscape|DeclareGraphicsRule|executeiffilenewer|runsystem', 4, ANY],
  // The group takes the text to the first "shell" once, without going back
  ['(?:sys|ior)_(?=(\\w*?shell))\\1\\w*(?::\\w*)?', 3, ANY],
  ['directlua|latelua|luadirect|luaexec|everylua|luafunction', 1, ANY],
  ['(?:py|pylab|sympy)[bcsv]?(?=\\s*[[{|])|sage(?:plot|str)?(?=\\s*[[{])', 1, ANY],
  ['special|pst[Vv]erb', 1, ANY],
  // Their formulas are PostScript
  ['psplot\\w*|parametricplot\\w*', 4, /%|\b(?:file|run|exec|cvx|token)\b/],
  [
    'usepackage|RequirePackage|RequirePackageWithOptions',
    1,
    new RegExp(`(?:^|[,{\\s])${RUN_PACKAGE_NAMES}\\s*(?:$|[,}])`),
  ],
  ['@?@?input', 1, new RegExp(`${RUN_PACKAGE_NAMES}\\.sty`)],
  ['openout', 1, new RegExp(`${RUN_NAME}(?:$|\\})`, 'i')],
  [
    'begin\\s*\\{minted\\*?\\}|mint|mintinline|inputminted|newmint|newminted|newmintinline|newmintedfile|setminted|setmintedinline|usemintedstyle',
    1,
    SHELL_SIGNS,
  ],
  ['includegraphics|includesvg', 1, /[;&`]/],
].map(([names, count, runs]) => [
  new RegExp(`\\\\(?:${names})(?![A-Za-z@])\\*?`, 'g'),
  count,
  runs,
])
const RUN_TEXT = [
  // A stream that is not a plain number can be the shell
  /\\write(?![A-Za-z@])\s*(?:\d+\\|(?!\d|\s|-|\\(?:@auxout|@mainaux|@partaux|@unused)(?![A-Za-z@])))[^\n]*/g,
  // TikZ and pgfplots
  /\bsystem call\s*(?:=|\/\.)[^\n]*/g,
  /(?<![\\\w])(?:gnuplot\s*[[{]|(?:shell|function)\s*\{)[^;]*/g,
  /%pipe%[^\n]*/g,
]
// A name outside the project given to a command that does not print it. The
// commands that read files are refused (latexEscapeFindings), but macros of the
// document and other packages read files too.
const OUTSIDE_NAME =
  /\{(?<!\\(?:texttt|path|url|href|nolinkurl|code|file|filename|verb|lstinline|textit|textbf|emph|text)\*?\{)\s*"?(?:~\/|\.\.\/|\/+(?:etc|proc|home|root|var|usr|tmp|dev|sys|opt|run|srv|mnt|overleaf)\/)[^{}]*\}/g

/**
 * Whether the arguments of a filecontents name a file that is run later: asked
 * with where they start, from the first one on. Any number of them can share the
 * "]" that ends their options, so what follows it is read once.
 */
function runFileTest(text) {
  const next = { ']': -1, '\n': -1 }
  const nextOf = (char, from) => {
    if (next[char] < from) {
      const at = text.indexOf(char, from)
      next[char] = at === -1 ? Infinity : at
    }
    return next[char]
  }
  const namesRunFile = from => {
    RUN_FILE.lastIndex = from
    return RUN_FILE.test(text)
  }
  let read = null
  return from => {
    const at = afterSpace(text, from)
    if (text[at] !== '[') return namesRunFile(at)
    const close = nextOf(']', at)
    if (close === Infinity || nextOf('\n', at) < close) return false
    if (read?.close !== close) read = { close, runs: namesRunFile(close + 1) }
    return read.runs
  }
}

/** Everything in the text that makes LaTeX run a program or read elsewhere. */
function programsIn(text) {
  const budget = { left: MAX_RESCANNED_CHARS }
  const found = []
  const namesRunFile = runFileTest(text)
  RUN_ENVIRONMENT.lastIndex = 0
  for (let hit; (hit = RUN_ENVIRONMENT.exec(text)); ) {
    if (hit[2] && !namesRunFile(RUN_ENVIRONMENT.lastIndex)) continue
    const name = hit[1] ?? hit[2]
    const end = text.indexOf(`\\end${name ? `{${name}` : hit[3]}`, hit.index)
    found.push(text.slice(hit.index, end === -1 ? undefined : end))
    if (end === -1) break
    RUN_ENVIRONMENT.lastIndex = end
  }
  for (const [command, count, runs] of RUN_COMMANDS) {
    for (const hit of text.matchAll(command)) {
      const from = hit.index + hit[0].length
      let end = from
      for (let k = 0; k < count; ) {
        const at = afterSpace(text, end)
        if (text[at] === '[') {
          end = optionsEnd(text, at, budget)
        } else {
          end =
            text[at] === '{'
              ? (readGroup(text, at, budget)?.end ?? -1)
              : k === 0
                ? text.indexOf('\n', at)
                : at
          k++
        }
        if (end === -1) end = text.length
      }
      spend(budget, end - from)
      const args = text.slice(from, end)
      if (runs.test(args)) found.push(hit[0] + args)
    }
  }
  return found.concat(
    ...[...RUN_TEXT, OUTSIDE_NAME].map(pattern => text.match(pattern) ?? [])
  )
}

/** The code in the file that something other than LaTeX runs at a compile. */
function codeRunIn(path, text) {
  if (formatOf(path) === 'typst') return ''
  const latex = latexPartOf(path, text)
  return [
    hasRChunks(path) ? rCodeIn(path, text) : '',
    ...programsIn(latex),
    ...programsIn(withoutComments(latex)),
  ].join('\n')
}

/**
 * Whether the edit changes code that runs when the project compiles: R code, the
 * code of LaTeX packages, or a command that LaTeX hands to the shell.
 */
export function changesRCode(path, before, after) {
  try {
    return codeRunIn(path, before) !== codeRunIn(path, after)
  } catch (err) {
    // Not judged to the end, so the user is asked
    if (err instanceof RescanLimitError) return true
    throw err
  }
}

/** Whether code that runs in the document names the file, as "x.py" or "x". */
export function runsFile(docPath, text, path) {
  const name = path.split('/').pop()
  const names = [name, name.replace(/\.[^.]*$/, '')].filter(Boolean)
  let code
  try {
    code = codeRunIn(docPath, text)
  } catch (err) {
    if (err instanceof RescanLimitError) return true
    throw err
  }
  return names.some(one =>
    new RegExp(
      `(?<![\\p{L}\\p{N}_])${one.replace(/[\\^$.*+?()[\]{}|/-]/g, '\\$&')}(?![\\p{L}\\p{N}_])`,
      'u'
    ).test(code)
  )
}
