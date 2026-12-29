// Finds references to nothing, and names that are defined twice, in a document.
// It says nothing when it can't be sure: a warning that is wrong is worse than
// one that is missing.
import path from 'node:path'
import DocumentUpdaterHandler from '../../../../app/src/Features/DocumentUpdater/DocumentUpdaterHandler.mjs'
import {
  definitionsOf,
  isBibPath,
  lineCounter,
} from '../../shared/latex-scanner.mjs'
import { scan } from '../../shared/scanner.mjs'
import {
  compiledWith,
  getIndex,
  hiddenLabels,
  resolvePath,
  sharesNames,
  toPath,
} from './ProjectIndex.mjs'

const MAX_PROBLEMS = 200
// Defined by the lastpage and totpages packages
const PACKAGE_LABELS = new Set(['LastPage', 'VeryLastPage', 'TotPages'])
// knitr makes labels from the names of code chunks
const KNITR_FILE = /\.(rnw|rtex|rmd)$/i
const CODE_FILE = /\.(sty|cls|clo|def|lco|ldf|bbx|cbx|lbx)$/i

// They hold abbreviations, and TeX Live has them
const SHARED_BIB_FILES = new Set(['IEEEabrv', 'IEEEfull', 'mrabbrev'])

/** Whether a bibliography of the project can't be read here. */
function missesBibFile(index, entries) {
  const nameOf = file => path.posix.basename(file).replace(/\.bib$/i, '')
  const known = new Set(SHARED_BIB_FILES)
  for (const { path: file } of [...index.docs.values(), ...index.files]) {
    if (isBibPath(file)) known.add(nameOf(file))
  }
  for (const { writtenFiles } of entries) {
    for (const file of writtenFiles) known.add(nameOf(file))
  }
  return entries.some(({ bibFiles }) =>
    bibFiles.some(file => !/[\\#]/.test(file) && !known.has(nameOf(file)))
  )
}

/** Whether a Typst document of the project uses a file that is not there. */
function missesTypstFile(index, listOf) {
  const known = new Set(
    [...index.docs.values(), ...index.files].map(({ path }) => toPath(path))
  )
  return [...index.docs.values()].some(
    entry =>
      entry.language === 'typst' &&
      listOf(entry).some(file => !known.has(resolvePath(entry.path, file)))
  )
}

/** For each type, the test for a defined name, or null when unsure. */
function definedNames(index, result, entry, text) {
  const { language } = entry
  const docs = [...index.docs.values()].filter(
    doc => doc !== entry && sharesNames(doc, 'citation', language)
  )
  const files = index.files.filter(file =>
    sharesNames(file, 'citation', language)
  )
  if (result.hasExternal || docs.some(doc => doc.hasExternal)) return {}
  const own = type => definitionsOf(result, type).map(def => def.name)
  const union = (names, sets) => {
    const all = new Set(names)
    for (const set of sets) for (const name of set) all.add(name)
    return all
  }

  const labels = union(own('label'), [
    PACKAGE_LABELS,
    hiddenLabels(text, entry.path, result),
    ...docs.flatMap(doc => [doc.names.label, doc.hiddenLabels]),
  ])
  const prefixes = [result, ...docs].flatMap(doc => doc.labelPrefixes)
  const keys = union(
    own('citation'),
    [...docs, ...files].map(other => other.names.citation)
  )
  if (language === 'typst') {
    if (missesTypstFile(index, ({ importPaths }) => importPaths)) return {}
    const bibPaths = new Set(
      [entry, ...docs].flatMap(({ path, bibFiles }) =>
        bibFiles.map(file => resolvePath(path, file))
      )
    )
    const isUnsure =
      index.hasUnread ||
      result.hasUnknownBib ||
      docs.some(doc => doc.hasUnknownBib) ||
      [...docs, ...files].some(
        ({ hasUnknownKeys, path }) =>
          hasUnknownKeys && bibPaths.has(toPath(path))
      ) ||
      missesTypstFile(index, ({ bibFiles }) => bibFiles)
    return {
      label: name => labels.has(name),
      citation: isUnsure ? null : name => keys.has(name),
    }
  }
  const usesKnitr = [entry, ...docs].some(doc => KNITR_FILE.test(doc.path))
  return {
    label: usesKnitr
      ? null
      : name =>
          labels.has(name) || prefixes.some(prefix => name.startsWith(prefix)),
    // Without any key, the bibliography comes from somewhere else
    citation:
      keys.size && !index.hasUnread && !missesBibFile(index, [result, ...docs])
        ? name => keys.has(name)
        : null,
  }
}

export async function findProblems(projectId, docId) {
  const index = await getIndex(projectId)
  const entry = index.docs.get(docId)
  if (!entry || CODE_FILE.test(entry.path)) return { length: 0, problems: [] }
  const { lines } = await DocumentUpdaterHandler.promises.getDocument(
    projectId,
    docId
  )
  const text = lines.join('\n')
  const result = scan(text, entry.path, { wrappers: index.wrappers })
  const problems = []
  const add = (type, problem, { name, start, end }, other) =>
    problems.push({ type, problem, name, from: start, to: end, ...other })

  if (entry.language === 'latex' || entry.language === 'typst') {
    const defined = definedNames(index, result, entry, text)
    for (const [type, uses] of [
      ['label', result.labelUses],
      ['citation', result.citeUses],
    ]) {
      for (const use of uses) {
        if (use.unsure) continue
        // Typst's @name can be a citation as well
        if (use.either && defined.citation?.(use.name) !== false) continue
        if (defined[type]?.(use.name) === false) add(type, 'undefined', use)
      }
    }
  }

  const together = result.labelDefs.length
    ? [...(await compiledWith(index, docId))].map(id => index.docs.get(id))
    : []
  // Typst only minds a repeated label when something points to it
  const used = new Set()
  if (entry.language === 'typst') {
    for (const { name, unsure } of result.labelUses) {
      if (!unsure) used.add(name)
    }
    for (const other of together) {
      // The open file's uses are the live ones above; others may not be Typst
      if (other === entry || !other?.usedLabels) continue
      for (const name of other.usedLabels) used.add(name)
    }
  }
  const matters = name => entry.language !== 'typst' || used.has(name)
  const at = lineCounter(text)
  for (const type of ['label', 'citation']) {
    const first = new Map()
    for (const def of definitionsOf(result, type)) {
      // The other one may be in the other branch of an \if
      if (def.conditional) continue
      const other = first.get(def.name)
      if (!other) {
        first.set(def.name, def)
      } else if (other.start !== def.start && matters(def.name)) {
        add(type, 'duplicate', def, {
          path: toPath(entry.path),
          line: at(other.start).line,
        })
      }
    }
  }
  if (!isBibPath(entry.path) && result.labelDefs.length) {
    const defs = definitionsOf(result, 'label').filter(
      def => !def.conditional && matters(def.name)
    )
    const own = new Set(defs.map(def => def.name))
    const elsewhere = new Map()
    for (const other of together) {
      // An included file of another language defines no label of this one
      if (other === entry || !sharesNames(other, 'label', entry.language)) {
        continue
      }
      for (const name of other.names.label) {
        if (other.maybeLabels.has(name)) continue
        if (own.has(name) && !elsewhere.has(name)) {
          elsewhere.set(name, toPath(other.path))
        }
      }
    }
    for (const def of defs) {
      const other = elsewhere.get(def.name)
      if (other) add('label', 'duplicate', def, { path: other })
    }
  }

  problems.sort((a, b) => a.from - b.from)
  return { length: text.length, problems: problems.slice(0, MAX_PROBLEMS) }
}
