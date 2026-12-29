import DocstoreManager from '../../../../app/src/Features/Docstore/DocstoreManager.mjs'
import { latexToUnicode } from '../../../../shared/bibtex/latex-to-unicode.mts'
import { parseBibtex } from '../../../references/app/src/BibtexCodec.mjs'
import {
  commands,
  definitionsOf,
  isBibPath,
  lineCounter,
  mask,
  matchPairs,
  readGroup,
} from '../../shared/latex-scanner.mjs'
import { languageOf, scan } from '../../shared/scanner.mjs'
import { findDefinitions, getIndex, readFile, toPath } from './ProjectIndex.mjs'
import { scopeOf } from './Scope.mjs'
import { describeHayagriva, describeTypstLabel } from './TypstTarget.mjs'

const MAX_TITLE = 300
const MAX_TEXT = 300
const MAX_MATH = 10_000
const MAX_ENTRY = 20_000
const MAX_DEFINITIONS = 50

const starred = names => names.flatMap(name => [name, `${name}*`])
const KINDS = new Map([
  ...starred([
    'equation',
    'align',
    'gather',
    'multline',
    'eqnarray',
    'flalign',
    'alignat',
    'subequations',
    'displaymath',
    'dmath',
    'IEEEeqnarray',
  ]).map(name => [name, 'equation']),
  ['\\[', 'equation'],
  ...starred([
    'figure',
    'wrapfigure',
    'subfigure',
    'sidewaysfigure',
    'marginfigure',
    'SCfigure',
  ]).map(name => [name, 'figure']),
  ...starred([
    'table',
    'longtable',
    'wraptable',
    'subtable',
    'sidewaystable',
    'margintable',
    'SCtable',
    'longtblr',
    'xltabular',
  ]).map(name => [name, 'table']),
])

// What a label is in, when it is in one of these, is found further out
const LAYOUT = new Set(
  `document center flushleft flushright minipage landscape multicols adjustbox
  appendix appendices spacing singlespace doublespace small footnotesize
  scriptsize tabular tabularx tabulary array tikzpicture axis algorithmic
  split aligned gathered cases abstract subappendices threeparttable
  adjustwidth refsection refsegment filecontents`.split(/\s+/)
)
const LISTS = new Set(['enumerate', 'itemize', 'description'])
// Commands whose argument can hold a label of its own
const PARTS = new Set(
  'footnote footnotetext subfloat subfigure subtable subcaptionbox'.split(' ')
)

const SECTIONS = new Set(
  'part chapter section subsection subsubsection paragraph subparagraph addchap addsec'.split(
    ' '
  )
)

/** LaTeX as readable text. */
export function plainText(latex) {
  const text = latex
    .slice(0, 2000)
    .replace(/\\(?:label|index|footnote|cite|ref)\s*\{[^{}]{0,500}\}/g, ' ')
    .replace(/\\\\/g, ' ')
  return (
    latexToUnicode(text)
      .replace(/\\([&%#_$])/g, '$1')
      // \LaTeX, and the usual macros for sets, such as \R
      .replace(/\\((?:La|Bib|Xe|XeLa|Lua|LuaLa)?TeX|[A-Z])(?![a-zA-Z])/g, '$1')
      .replace(/---/g, '—')
      .replace(/--/g, '–')
      .replace(/\\[a-zA-Z]+\*?|\\./g, ' ')
      .replace(/[{}$]/g, '')
      .replace(/~/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, MAX_TITLE)
  )
}

/** The environments that can own a label, and where each begins and ends. */
function environments(masked) {
  const found = []
  // By name, so that finding what an \end closes doesn't search the others
  const open = new Map()
  const tokens = /\\(?:(begin|end)\s*\{([a-zA-Z]{1,30}\*?)\}|[\s\S])/g
  let match
  while ((match = tokens.exec(masked))) {
    const [token, side, env] = match
    const bracket = token === '\\[' || token === '\\]'
    const name = bracket ? '\\[' : env
    if (!name || LAYOUT.has(name.replace('*', ''))) continue
    if (side === 'begin' || token === '\\[') {
      if (!open.has(name)) open.set(name, [])
      open.get(name).push({ name, start: match.index, body: tokens.lastIndex })
    } else {
      const item = open.get(name)?.pop()
      if (!item) continue
      found.push({ ...item, bodyEnd: match.index, end: tokens.lastIndex })
    }
  }
  return found
}

/** The text of a heading or caption command, or its short form. */
function heading(masked, pairs, command) {
  let pos = command.end
  if (masked[pos] === '*') pos++
  if (command.name === 'captionof') {
    pos = readGroup(masked, pairs, pos)?.next ?? pos
  }
  const short = readGroup(masked, pairs, pos, '[')
  const long = readGroup(masked, pairs, short ? short.next : pos)
  const text = group =>
    group ? plainText(masked.slice(group.start, group.end)) : ''
  return text(long) || text(short)
}

/** The caption nearest before `offset`, or else the first after it. */
function captionOf(masked, pairs, around, inner, offset) {
  let caption
  const nested = inner.toSorted((a, b) => a.start - b.start)
  let next = 0
  let nestedEnd = 0
  for (const command of commands(masked.slice(0, around.end))) {
    if (!/^caption(of)?$/.test(command.name)) continue
    if (command.start < around.start) continue
    // A subfigure's caption is not the figure's
    for (; nested[next]?.start < command.start; next++) {
      nestedEnd = Math.max(nestedEnd, nested[next].end)
    }
    if (command.start < nestedEnd) continue
    if (command.start > offset && caption) break
    caption = command
  }
  return caption && heading(masked, pairs, caption)
}

function mathOf(masked, env) {
  const source =
    env.name === 'subequations'
      ? masked.slice(env.body, env.bodyEnd)
      : masked.slice(env.start, env.end)
  const math = source
    .replace(/\\label\s*(?:\[[^\]]{0,100}\]\s*)?\{[^{}]{0,200}\}/g, '')
    .split('\n')
    .map(line => line.trimEnd())
    // A blank line ends the paragraph, which maths cannot hold
    .filter(Boolean)
    .join('\n')
    .trim()
  return math.length <= MAX_MATH ? math : undefined
}

/** The start of the text in an environment or command, for want of a title. */
function excerpt(masked, start, end) {
  const text = plainText(masked.slice(start, Math.min(end, start + 2000)))
  return text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}…` : text
}

/** The footnote or subfigure that a label is an argument of. */
function describePart(masked, pairs, command, offset) {
  let pos = command.end
  const option = readGroup(masked, pairs, pos, '[')
  if (option) pos = option.next
  const group = readGroup(masked, pairs, pos)
  const holds = item => item && item.start <= offset && offset < item.end
  if (!holds(option) && !holds(group)) return null
  if (command.name.startsWith('footnote')) {
    const text = excerpt(masked, group.start, group.end)
    return { kind: 'other', text: text || undefined }
  }
  const caption = command.name === 'subcaptionbox' ? group : option
  const title = caption && excerpt(masked, caption.start, caption.end)
  const kind = command.name === 'subtable' ? 'table' : 'figure'
  return { kind, title: title || undefined }
}

/** The text of the list item that a label is in. */
function itemText(masked, env, offset) {
  let start = env.body
  let end = env.bodyEnd
  for (const command of commands(masked, false, env.body, env.bodyEnd)) {
    if (command.name !== 'item') continue
    if (command.start > offset) {
      end = command.start
      break
    }
    start = command.end
  }
  return excerpt(masked, start, end)
}

/** The title in the options after \begin{..}: `[Title]` or `[caption=Title]`. */
function optionTitle(masked, pairs, env) {
  const option = readGroup(masked, pairs, env.body, '[')
  if (!option) return { next: env.body }
  const content = masked.slice(option.start, option.end)
  const named = /(?<![a-zA-Z])(?:caption|title|name)\s*=\s*/.exec(content)
  if (named) {
    const from = option.start + named.index + named[0].length
    const group = masked[from] === '{' && readGroup(masked, pairs, from)
    const plain = masked.slice(from, option.end).split(',', 1)[0]
    const title = group ? masked.slice(group.start, group.end) : plain
    return { title: plainText(title), next: option.next }
  }
  // Other options, such as the [htbp] of a float, are not a title
  const isTitle = !content.includes('=') && !/^[!htbpH]{1,5}$/.test(content)
  return { title: isTitle ? plainText(content) : '', next: option.next }
}

/** What a label at `offset` belongs to. */
export function describeLabel(text, offset) {
  const masked = mask(text)
  const pairs = matchPairs(masked)
  const around = environments(masked)
  const env = around
    .filter(item => item.start <= offset && offset < item.end)
    .sort((a, b) => b.start - a.start)[0]
  const kind = env && KINDS.get(env.name)
  if (kind === 'equation') return { kind, math: mathOf(masked, env) }

  let section
  let captionof
  let part
  for (const command of commands(masked.slice(0, offset))) {
    if (SECTIONS.has(command.name)) section = command
    else if (command.name === 'captionof') captionof = command
    else if (PARTS.has(command.name)) part = command
  }
  const found = part && describePart(masked, pairs, part, offset)
  if (found) return found

  if (env && !(section?.start > env.start)) {
    const inner = around.filter(
      item => item.start > env.start && item.end < env.end
    )
    const caption = captionOf(masked, pairs, env, inner, offset)
    if (kind || caption) {
      const title = caption || optionTitle(masked, pairs, env).title
      return { kind: kind ?? 'other', title: title || undefined }
    }
    if (LISTS.has(env.name)) {
      return {
        kind: 'other',
        text: itemText(masked, env, offset) || undefined,
      }
    }
    // A theorem, a listing, a frame or an environment of the project's own
    const { title, next } = optionTitle(masked, pairs, env)
    if (env.name === 'frame') {
      const frame = readGroup(masked, pairs, next)
      const name = frame && plainText(masked.slice(frame.start, frame.end))
      if (name) return { kind: 'other', title: name }
    }
    return {
      kind: 'other',
      title: title || undefined,
      text: excerpt(masked, next, env.bodyEnd) || undefined,
    }
  }

  // A figure outside a float: the caption is in the paragraph of the label
  if (
    captionof &&
    captionof.start > (section?.start ?? -1) &&
    !/\n\s*\n/.test(masked.slice(captionof.end, offset))
  ) {
    const type = readGroup(masked, pairs, captionof.end)
    const name = type && masked.slice(type.start, type.end).trim()
    return {
      kind: name === 'table' ? 'table' : 'figure',
      title: heading(masked, pairs, captionof) || undefined,
    }
  }
  if (!section) return { kind: 'other' }
  return {
    kind: 'section',
    title: heading(masked, pairs, section) || undefined,
  }
}

/** The line of a macro that defines a label from its argument. */
function describeCall(text, offset) {
  const start = text.lastIndexOf('\n', offset - 1) + 1
  const end = text.indexOf('\n', offset)
  const line = text.slice(start, end < 0 ? text.length : end).trim()
  return { kind: 'other', text: line.slice(0, MAX_TEXT) }
}

async function readEntry(projectId, entry) {
  if (entry.hash) return (await readFile(projectId, entry.hash)) ?? ''
  const { lines } = await DocstoreManager.promises.getDoc(
    projectId,
    entry.docId
  )
  return lines.join('\n')
}

/** Definitions of the macros used in `math`, and of the macros those use. */
async function definitionsFor(projectId, index, math, docId) {
  const wanted = []
  const seen = new Set()
  const want = latex => {
    for (const { start, end } of commands(latex, true)) {
      const name = latex.slice(start, end)
      if (!seen.has(name)) {
        seen.add(name)
        wanted.push(name)
      }
    }
  }
  want(math)
  const docs = new Map()
  const found = []
  for (let i = 0; i < wanted.length; i++) {
    if (found.length >= MAX_DEFINITIONS) break
    const [entry] = await findDefinitions(index, 'macro', wanted[i], docId)
    if (!entry?.docId) continue
    let doc = docs.get(entry.docId)
    if (!doc) {
      const text = await readEntry(projectId, entry)
      const { macroDefs } = scan(text, entry.path)
      // The last definition of a name wins, unless it only provides one
      const defs = new Map()
      for (const def of macroDefs) {
        if (!def.provides || !defs.has(def.name)) defs.set(def.name, def)
      }
      doc = { text: mask(text), defs }
      docs.set(entry.docId, doc)
    }
    const def = doc.defs.get(wanted[i])
    if (!def?.defEnd) continue
    const source = doc.text.slice(def.defStart, def.defEnd)
    found.push(source)
    want(source)
  }
  // What a definition needs comes before it
  return found.reverse().join('\n') || undefined
}

function citationOf(text, def) {
  // A \bibitem has no fields: what follows it is the reference
  if (def.entryStart === undefined) {
    const rest = mask(text.slice(def.end + 1, def.end + 1 + 2000))
    const stop = rest.search(/\\bibitem|\\end\s*\{thebibliography\}/)
    return { title: plainText(stop < 0 ? rest : rest.slice(0, stop)) }
  }
  const source = text.slice(def.entryStart, def.entryStart + MAX_ENTRY)
  const open = source.indexOf('{')
  const close = open < 0 ? -1 : matchPairs(source)[open]
  const [entry] = parseBibtex(close < 0 ? source : source.slice(0, close + 1))
  const field = name => entry?.fields.find(item => item.name === name)?.value
  const readable = value => (value ? plainText(value) : undefined)
  const authors = field('author') ?? field('editor')
  return {
    author: readable(authors?.replace(/\s+/g, ' ').split(' and ').join('; ')),
    title: readable(field('title')),
    year: readable(field('year') ?? field('date')?.slice(0, 4)),
  }
}

/** Where a name is defined, with the text of that file. */
async function locate(projectId, index, { type, name, docId, module }) {
  const scope = scopeOf(index, { type, name, docId, module })
  type = scope.type
  const entries =
    scope.target === undefined
      ? await findDefinitions(index, type, name, docId)
      : [index.docs.get(scope.target?.docId)].filter(Boolean)
  for (const entry of entries) {
    const text = await readEntry(projectId, entry)
    // The text may have moved on since the index was read
    const result = scan(text, entry.path, { wrappers: index.wrappers })
    // A command that is only redefined belongs to LaTeX or a package
    const def = [
      ...definitionsOf(result, type),
      // In Typst, a label that a function is given to put it on something
      ...(type === 'label' ? result.labelUses : []).filter(
        ({ mayDefine }) => mayDefine
      ),
    ].find(item => item.name === name && !item.renews)
    if (def) return { type, entry, text, def }
  }
  return null
}

/**
 * Where a name is defined and what it stands for. In Typst, `module` is the
 * file that `docId` imports a macro from.
 */
export async function findTarget(projectId, type, name, docId, module) {
  const askedAt = Date.now()
  const wanted = { type, name, docId, module }
  let index = await getIndex(projectId)
  let found = await locate(projectId, index, wanted)
  if (!found && index.at < askedAt) {
    // It may have been written, or moved, a moment ago
    index = await getIndex(projectId, { force: true })
    found = await locate(projectId, index, wanted)
  }
  if (!found) return null
  const { entry, text, def } = found
  const language = languageOf(entry.path)
  const base = {
    type: found.type,
    name,
    path: toPath(entry.path),
    ...lineCounter(text)(def.start),
  }
  if (found.type === 'macro') return base
  if (found.type === 'citation') {
    const cited =
      language === 'hayagriva'
        ? describeHayagriva(text, def)
        : citationOf(text, def)
    return { ...base, ...cited }
  }
  if (language === 'typst') return { ...base, ...describeTypstLabel(text, def) }
  let described = isBibPath(entry.path)
    ? { kind: 'other' }
    : describeLabel(text, def.start)
  // The macro may make a figure or theorem, which can't be seen here
  if (def.passed && described.kind === 'section') {
    described = describeCall(text, def.start)
  }
  if (described.math) {
    described.definitions = await definitionsFor(
      projectId,
      index,
      described.math,
      entry.docId
    )
  }
  return { ...base, ...described }
}
