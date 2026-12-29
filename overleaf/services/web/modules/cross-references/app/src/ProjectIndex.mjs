// Holds only where each label, bib key and macro of a project is defined, and
// what Typst files import, never the text. Kept in memory for the projects in
// use.
import path from 'node:path'
import logger from '@overleaf/logger'
import DocstoreManager from '../../../../app/src/Features/Docstore/DocstoreManager.mjs'
import DocumentUpdaterHandler from '../../../../app/src/Features/DocumentUpdater/DocumentUpdaterHandler.mjs'
import HistoryManager from '../../../../app/src/Features/History/HistoryManager.mjs'
import ProjectEntityHandler from '../../../../app/src/Features/Project/ProjectEntityHandler.mjs'
import { definitionsOf, isLatexPath } from '../../shared/latex-scanner.mjs'
import { languageOf, scan } from '../../shared/scanner.mjs'

const REFRESH_MS = 2000
const IDLE_MS = 10 * 60 * 1000
const MAX_CACHE_BYTES = 32 * 1024 * 1024
const MAX_BIB_BYTES = 5 * 1024 * 1024

// Least recently used first
const projects = new Map()
let sweeper

export function toPath(path) {
  return path.replace(/^\//, '')
}

/** A path in the Typst file `from`, which starts there or at the project. */
export function resolvePath(from, target) {
  const folder = target.startsWith('/') ? '' : path.posix.dirname(toPath(from))
  return toPath(path.posix.join(folder, target))
}

const isTypst = language => language === 'typst' || language === 'hayagriva'

/**
 * Whether a file can hold names that a document in `language` means. LaTeX and
 * Typst only share the keys of .bib files.
 */
export function sharesNames(file, type, language) {
  if (file.language === 'bib') return type === 'citation' || !isTypst(language)
  return isTypst(file.language) === isTypst(language)
}

/** Lets other requests run once 10 ms have passed. */
export function makePause() {
  let since = performance.now()
  return async () => {
    if (performance.now() - since < 10) return
    await new Promise(resolve => setImmediate(resolve))
    since = performance.now()
  }
}

/** The text of a project's .bib file, or null when it is too large. */
export async function readFile(projectId, hash) {
  const { stream, contentLength } =
    await HistoryManager.promises.requestBlobWithProjectId(projectId, hash)
  const chunks = []
  let size = contentLength || 0
  if (size <= MAX_BIB_BYTES) {
    size = 0
    for await (const chunk of stream) {
      size += chunk.length
      if (size > MAX_BIB_BYTES) break
      chunks.push(chunk)
    }
  }
  if (size > MAX_BIB_BYTES) {
    stream.destroy()
    return null
  }
  return Buffer.concat(chunks).toString('utf8')
}

// The text is kept only while the index is read
function describe(text, path, wrappers) {
  const result = scan(text, path, { wrappers })
  const names = type =>
    new Set(definitionsOf(result, type).map(({ name }) => name))
  const label = names('label')
  // Labels that only some versions of the document have
  const maybeLabels = new Set(label)
  for (const { name, conditional } of result.labelDefs) {
    if (!conditional) maybeLabels.delete(name)
  }
  const hidden = hiddenLabels(text, path, result)
  for (const name of label) hidden.delete(name)
  const uses = result.labelUses.filter(({ unsure }) => !unsure)
  const { imports } = result
  return {
    language: languageOf(path),
    names: {
      label,
      citation: names('citation'),
      macro: names('macro'),
    },
    hiddenLabels: hidden,
    maybeLabels,
    wrappers: result.wrappers,
    includes: result.includes,
    maybeIncludes: result.maybeIncludes,
    bibFiles: result.bibFiles,
    writtenFiles: result.writtenFiles,
    labelPrefixes: result.labelPrefixes,
    isRoot: result.isRoot,
    hasExternal: result.hasExternal,
    hasUnknownKeys: result.hasUnknownKeys,
    // Only for Typst, where a label can be repeated until it is used
    ...(imports && {
      usedLabels: new Set(uses.map(({ name }) => name)),
      importedNames: new Map(imports.names.map(item => [item.name, item])),
      stars: imports.stars,
      importPaths: result.importPaths,
      hasUnknownBib: result.hasUnknownBib,
    }),
  }
}

/**
 * Labels that may exist, which only keep a reference from being called
 * undefined: those in code listings, as a listing may escape to LaTeX, and in
 * Typst those that are given to a function.
 */
export function hiddenLabels(text, path, result) {
  const found = new Set()
  for (const { name, mayDefine } of result.labelUses) {
    if (mayDefine) found.add(name)
  }
  if (!isLatexPath(path) || !text.includes('\\begin{')) return found
  for (const line of text.split('\n')) {
    const at = line.indexOf('\\label{')
    if (at < 0 || line.slice(0, at).includes('%')) continue
    for (const match of line.matchAll(/\\label\{([^{}\\#]{1,200})\}/g)) {
      found.add(match[1].trim())
    }
  }
  return found
}

function sizeOf({ docs, files }) {
  let size = 0
  for (const entry of [...docs.values(), ...files]) {
    size += 200 + entry.path.length * 2
    size += entry.wrappers.length * 500
    for (const list of [
      entry.includes,
      entry.maybeIncludes,
      entry.bibFiles,
      entry.writtenFiles,
      entry.importPaths ?? [],
      entry.stars ?? [],
    ]) {
      size += list.length * 100
    }
    size += (entry.importedNames?.size ?? 0) * 300
    for (const set of [
      ...Object.values(entry.names),
      entry.hiddenLabels,
      entry.maybeLabels,
      entry.usedLabels ?? [],
    ]) {
      for (const name of set) size += 80 + name.length * 2
    }
  }
  return size
}

/** The project's documents that can hold names, by path. */
export async function readDocs(projectId) {
  const all = await ProjectEntityHandler.promises.getAllDocs(projectId)
  return Object.entries(all)
    .map(([path, doc]) => ({ docId: String(doc._id), path, lines: doc.lines }))
    .filter(({ path }) => languageOf(path))
    .sort(byPath)
}

function byPath(a, b) {
  return a.path.localeCompare(b.path)
}

async function read(projectId, state) {
  await DocumentUpdaterHandler.promises.flushProjectToMongo(projectId)
  const [entities, versionList] = await Promise.all([
    ProjectEntityHandler.promises.getAllEntities(projectId),
    // Read before the text, so a change in between is picked up next time
    DocstoreManager.promises.getAllDocVersions(projectId),
  ])
  const versions = new Map(versionList.map(doc => [String(doc._id), doc]))
  const wanted = entities.docs.filter(({ path }) => languageOf(path))
  const isStale = (path, docId) => {
    const current = versions.get(docId)
    const entry = state.docs.get(docId)
    return (
      !entry ||
      entry.rev !== current?.rev ||
      entry.version !== current?.version ||
      // A new extension is read differently
      entry.path.split('.').pop() !== path.split('.').pop()
    )
  }

  const staleWanted = wanted.filter(({ path, doc }) =>
    isStale(path, String(doc._id))
  )

  // Batch fetch all docs on first load or when many docs are stale; otherwise
  // fetch the small stale set concurrently instead of sequentially (N+1).
  const firstLines = new Map()
  const staleLines = new Map()
  if (!state.at || staleWanted.length > 8) {
    for (const { docId, lines } of await readDocs(projectId)) {
      firstLines.set(docId, lines)
    }
  } else if (staleWanted.length > 0) {
    const fetched = await Promise.all(
      staleWanted.map(async ({ doc }) => {
        const docId = String(doc._id)
        const { lines } = await DocstoreManager.promises.getDoc(projectId, docId)
        return [docId, lines]
      })
    )
    for (const [docId, lines] of fetched) {
      staleLines.set(docId, lines)
    }
  }

  const pause = makePause()
  const docs = []
  for (const { path, doc } of wanted) {
    const docId = String(doc._id)
    const current = versions.get(docId)
    let entry = state.docs.get(docId)
    if (isStale(path, docId)) {
      const lines =
        firstLines.get(docId) ??
        staleLines.get(docId) ??
        (await DocstoreManager.promises.getDoc(projectId, docId)).lines
      entry = {
        docId,
        rev: current?.rev,
        version: current?.version,
        ...describe(lines.join('\n'), path, state.wrappers),
      }
    }
    docs.push({ ...entry, path })
    await pause()
  }

  docs.sort(byPath)
  await followWrappers(projectId, state, docs, firstLines, pause)

  // Other YAML files are not a bibliography
  const typstBibFiles = new Set(
    docs
      .filter(({ language }) => language === 'typst')
      .flatMap(({ path, bibFiles }) =>
        bibFiles.map(file => resolvePath(path, file))
      )
  )
  const known = new Map(state.files.map(file => [file.hash, file]))
  const files = []
  let hasUnread = false
  for (const { path, file } of entities.files) {
    const language = languageOf(path)
    const isBibliography =
      language === 'bib' ||
      (language === 'hayagriva' && typstBibFiles.has(toPath(path)))
    if (!isBibliography || !file.hash) continue
    let entry = known.get(file.hash)
    if (!entry) {
      try {
        const text = await readFile(projectId, file.hash)
        entry = { ...describe(text ?? '', path), isUnread: text === null }
      } catch (err) {
        logger.warn({ err, projectId, path }, 'cannot read a bib file')
        hasUnread = true
        continue
      }
      await pause()
    }
    hasUnread ||= entry.isUnread
    files.push({ ...entry, path, hash: file.hash })
  }

  state.docs = new Map(docs.map(entry => [entry.docId, entry]))
  state.files = files.sort(byPath)
  // Some keys may be missing from the index
  state.hasUnread = hasUnread
}

/**
 * A macro in one file can name the labels of all others. When those macros
 * change, which is rare, every document is read again.
 */
async function followWrappers(projectId, state, docs, firstLines, pause) {
  // The first definition of a name wins
  const wrappers = new Map(docs.flatMap(entry => entry.wrappers).toReversed())
  const key = JSON.stringify([...wrappers])
  if (key === state.wrappersKey) return
  let lines = firstLines
  if (!lines.size) {
    lines = new Map(
      (await readDocs(projectId)).map(doc => [doc.docId, doc.lines])
    )
  }
  for (const entry of docs) {
    if (entry.language !== 'latex' || !lines.has(entry.docId)) continue
    const text = lines.get(entry.docId).join('\n')
    Object.assign(entry, describe(text, entry.path, wrappers))
    await pause()
  }
  state.wrappers = wrappers
  state.wrappersKey = key
}

function trim() {
  let total = 0
  for (const state of projects.values()) total += state.size
  for (const [projectId, state] of projects) {
    if (total <= MAX_CACHE_BYTES) break
    projects.delete(projectId)
    total -= state.size
  }
}

function sweep() {
  for (const [projectId, state] of projects) {
    if (Date.now() - state.usedAt >= IDLE_MS) projects.delete(projectId)
  }
}

/**
 * The project's index, at most 2 seconds old. `force` reads the changes made up
 * to this call.
 */
export async function getIndex(projectId, { force = false } = {}) {
  projectId = String(projectId)
  sweeper ??= setInterval(sweep, 60_000).unref()
  const state = projects.get(projectId) ?? {
    docs: new Map(),
    files: [],
    hasUnread: false,
    wrappers: new Map(),
    wrappersKey: '[]',
    at: 0,
    size: 0,
  }
  state.usedAt = Date.now()
  projects.delete(projectId)
  projects.set(projectId, state)

  // A refresh that is already running may have started before the change
  if (force && state.refreshing) await state.refreshing.catch(() => {})
  if (!state.refreshing) {
    if (!force && state.at && Date.now() - state.at < REFRESH_MS) return state
    const startedAt = Date.now()
    state.refreshing = read(projectId, state)
      .then(() => {
        state.at = startedAt
        state.size = sizeOf(state)
        trim()
      })
      .finally(() => {
        state.refreshing = null
      })
  }
  await state.refreshing
  return state
}

/**
 * The documents that are typeset together with this one, itself first. Those
 * that are included on a condition are left out unless they are asked for.
 */
export async function compiledWith(index, docId, { maybe = false } = {}) {
  const byPath = new Map()
  for (const entry of index.docs.values()) {
    byPath.set(toPath(entry.path), entry)
  }
  const isInTypst = index.docs.get(docId)?.language === 'typst'
  const filesOf = entry =>
    maybe ? [...entry.includes, ...entry.maybeIncludes] : entry.includes
  // A Typst document is typeset when no other one includes it
  const included = new Set()
  if (isInTypst) {
    for (const { language, path, ...entry } of index.docs.values()) {
      if (language !== 'typst') continue
      for (const file of [...entry.includes, ...entry.maybeIncludes]) {
        included.add(resolvePath(path, file))
      }
    }
  }
  const isRoot = entry =>
    isInTypst
      ? entry.language === 'typst' && !included.has(toPath(entry.path))
      : entry.isRoot
  const find = (file, folders, from) => {
    if (isInTypst) return byPath.get(resolvePath(from, file))
    for (const folder of folders) {
      const full = path.posix.join(folder, file)
      const entry = byPath.get(`${full}.tex`) ?? byPath.get(full)
      if (entry) return entry
    }
  }
  const together = new Set([docId])
  const pause = makePause()
  for (const root of index.docs.values()) {
    if (!isRoot(root)) continue
    const rootFolder = path.posix.dirname(toPath(root.path))
    const reached = new Set([root.docId])
    // A set also gives the items that are added while it is read
    for (const id of reached) {
      const entry = index.docs.get(id)
      const folder = path.posix.dirname(toPath(entry.path))
      for (const file of filesOf(entry)) {
        const found = find(file, [rootFolder, folder, '.'], entry.path)
        if (found) reached.add(found.docId)
      }
      await pause()
    }
    if (reached.has(docId)) for (const id of reached) together.add(id)
  }
  return together
}

/**
 * The documents and files that define a name. With `docId`, those that are
 * typeset with that document go first, as a project can hold old copies.
 */
export async function findDefinitions(index, type, name, docId) {
  const language = index.docs.get(docId)?.language ?? 'latex'
  const sharing = list =>
    list.filter(entry => sharesNames(entry, type, language))
  const defines = entry => entry.names[type].has(name)
  let docs = sharing([...index.docs.values()]).filter(defines)
  const files = sharing(index.files).filter(defines)
  if (!docs.length && type === 'label' && language === 'typst') {
    // A function that is given the label puts it on something
    docs = sharing([...index.docs.values()]).filter(entry =>
      entry.hiddenLabels.has(name)
    )
  }
  if (docs.length < 2 || !index.docs.has(docId)) return [...docs, ...files]
  const together = await compiledWith(index, docId, { maybe: true })
  const rank = entry =>
    entry.docId === docId ? 0 : together.has(entry.docId) ? 1 : 2
  return [...docs.sort((a, b) => rank(a) - rank(b)), ...files]
}

export function clearCache() {
  projects.clear()
  clearInterval(sweeper)
  sweeper = undefined
}

export function cachedProjectIds() {
  return [...projects.keys()]
}
