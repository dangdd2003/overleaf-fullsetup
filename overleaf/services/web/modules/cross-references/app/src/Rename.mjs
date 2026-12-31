import logger from '@overleaf/logger'
import DocumentUpdaterHandler from '../../../../app/src/Features/DocumentUpdater/DocumentUpdaterHandler.mjs'
import EditorRealTimeController from '../../../../app/src/Features/Editor/EditorRealTimeController.mjs'
import MetaHandler from '../../../../app/src/Features/Metadata/MetaHandler.mjs'
import packageMapping from '../../../../app/src/Features/Metadata/packageMapping.mjs'
import {
  definitionsOf,
  lineCounter,
  mask,
  occurrencesOf,
} from '../../shared/latex-scanner.mjs'
import { isHayagrivaKey, languageOf, scan } from '../../shared/scanner.mjs'
import {
  GLOBALS,
  isTypstLabel,
  isTypstName,
} from '../../shared/typst-scanner.mjs'
import { KERNEL_COMMANDS } from '../../shared/kernel-commands.mjs'
import {
  getIndex,
  makePause,
  readDocs,
  sharesNames,
  toPath,
} from './ProjectIndex.mjs'
import { scopeOf } from './Scope.mjs'

// What a new name may be. The old one can be anything that was found.
const NAME = /^[^\s{}[\],%#~\\"'`]{1,200}$/
const KEY = /^[^\s{}[\],%#~\\"'`()=]{1,200}$/
const MACRO_NAME = /^\\[a-zA-Z]{1,100}$/
const PACKAGE_MACRO_NAME = /^\\[a-zA-Z@]{1,100}$/
const SNIPPET = 200
// Editors apply a write from this source without the "updated externally"
// dialog, and its author can undo it
const SOURCE = 'ai-assist'

// Other classes load packages that can't be known here
const STANDARD_CLASSES = new Set(
  'article report book letter slides proc minimal extarticle extreport extbook standalone'.split(
    ' '
  )
)
// Those that many other packages load
const COMMON_PACKAGES =
  'amsmath amssymb amsfonts amsthm graphicx xcolor color hyperref url'.split(
    ' '
  )

let commandsByPackage

/** Whether one of the packages, or of all when none are given, has a macro. */
function isPackageCommand(name, packages) {
  commandsByPackage ??= new Map(
    Object.entries(packageMapping).map(([item, commands]) => [
      item,
      new Set(commands.map(({ caption }) => /^\\[a-zA-Z]+/.exec(caption)?.[0])),
    ])
  )
  const known = packages
    ? packages.map(item => commandsByPackage.get(item))
    : [...commandsByPackage.values()]
  return known.some(commands => commands?.has(name))
}

/** Whether LaTeX, or a package that the project may load, has the macro. */
function belongsToLatex(name, results, docs) {
  const classes = results.flatMap(result => result.classes)
  const own = new Set(docs.map(doc => toPath(doc.path)))
  const isKnown =
    classes.length > 0 &&
    classes.every(item => STANDARD_CLASSES.has(item) || own.has(`${item}.cls`))
  const packages = isKnown
    ? [...COMMON_PACKAGES, ...results.flatMap(result => result.packages)]
    : undefined
  return KERNEL_COMMANDS.has(name) || isPackageCommand(name, packages)
}

/** An environment `x` is made of `\x` and `\endx`, and a counter of `\thex`. */
function belongsToEnvironment(name, results) {
  if (KERNEL_COMMANDS.has(name.replace(/^\\end/, '\\'))) return true
  return results.some(({ environments }) =>
    environments.some(environment =>
      ['', 'end', 'the'].some(part => name === `\\${part}${environment}`)
    )
  )
}

function isValid(type, from, to, language) {
  if (language === 'typst' && type !== 'citation') {
    return type === 'macro' ? isTypstName(to) : isTypstLabel(to)
  }
  if (type !== 'macro') return (type === 'label' ? NAME : KEY).test(to)
  // Only the text of a package can hold a name with an @
  return (
    PACKAGE_MACRO_NAME.test(from) &&
    (from.includes('@') ? PACKAGE_MACRO_NAME : MACRO_NAME).test(to)
  )
}

export class RenameError extends Error {
  constructor(status, code, path) {
    super(code)
    this.status = status
    this.code = code
    this.path = path
  }
}

/** What to rename. A \hyperlink stays when it points to a \hypertarget. */
const renamedIn = (result, docId, scope, hasAnchor) =>
  scope.find(result, docId).filter(({ unsure }) => !unsure || !hasAnchor)

/** Whether Typst would take `to` for something else than the new name. */
function isTakenInTypst(result, type, to) {
  if (type === 'macro') return GLOBALS.has(to) || result.mentions.has(to)
  // An @name is either a label or a citation key
  return (
    occurrencesOf(result, 'label', to).length > 0 ||
    occurrencesOf(result, 'citation', to).length > 0
  )
}

/** Checks the rename against the whole project and finds the files to change. */
async function plan(projectId, { type: asked, from, to, docId, module }) {
  const index = await getIndex(projectId, { force: true })
  const scope = scopeOf(
    index,
    { type: asked, name: from, docId, module },
    // What Typst itself defines isn't left behind by a rename
    GLOBALS.has(from) ? undefined : { from, to }
  )
  const { type, language } = scope
  const isTypstMacro = type === 'macro' && language === 'typst'
  if (!isValid(type, from, to, language)) {
    throw new RenameError(400, 'invalid_name')
  }
  let taken = false
  for (const file of index.files) {
    if (scope.includes(file.path) && file.names[type].has(from)) {
      throw new RenameError(409, 'read_only_file', toPath(file.path))
    }
    taken ||= scope.includes(file.path) && file.names[type].has(to)
    taken ||=
      language === 'typst' &&
      sharesNames(file, 'citation', language) &&
      file.names.citation.has(to)
  }

  const { wrappers } = index
  const docs = (await readDocs(projectId)).filter(({ path }) =>
    scope.includes(path)
  )
  const macros = type === 'macro' ? new Set([from, to]) : undefined
  const anchor = `\\hypertarget{${from}}`
  const hasAnchor =
    type === 'label' &&
    language !== 'typst' &&
    docs.some(({ lines }) => {
      const text = lines.join('\n')
      return text.includes(anchor) && mask(text).includes(anchor)
    })
  const matching = []
  const results = []
  let defined = false
  let toDefined = taken
  // Whether the macro `to` is made with `from`, and is not its new name
  let isBuiltFrom = false
  // For a key of LaTeX, Typst files only matter when they use it as well
  let isInTypst = language === 'typst'
  let isTakenThere = false
  // Typst's label() can make the name from a text
  let hasBuiltLabels = false
  let textPath
  // `lib.name` can't be followed when a file is given to `lib`
  let hasModuleValue = false
  let fieldPath
  const pause = makePause()
  for (const { docId, path, lines } of docs) {
    const text = lines.join('\n')
    const result = scan(text, path, { macros, wrappers })
    const { classes, packages, environments } = result
    results.push({ classes, packages, environments })
    const found = renamedIn(result, docId, scope, hasAnchor)
    const isTypst = languageOf(path) === 'typst'
    let defines =
      type === 'label' &&
      found.some(({ mayDefine, name }) => mayDefine && name === from)
    // Such as `*key`, which YAML takes for something else
    const isYaml = languageOf(path) === 'hayagriva'
    if (isYaml && found.length > 0 && !isHayagrivaKey(to)) {
      throw new RenameError(400, 'invalid_name')
    }
    if (isTypst) {
      if (
        type === 'macro'
          ? found.some(({ inMath }) => inMath) && !isTypstName(to, true)
          : found.length > 0 && !isTypstLabel(to)
      ) {
        throw new RenameError(400, 'invalid_name')
      }
      isInTypst ||= found.length > 0
      isTakenThere ||= isTakenInTypst(result, type, to)
      hasBuiltLabels ||= result.hasBuiltLabels
      if (isTypstMacro) {
        hasModuleValue ||= scope.hasModuleValue(result, docId)
        if (result.hasUnknownField) fieldPath ??= path
      }
      if (text.includes(`"${from}"`)) textPath ??= path
    }
    for (const { name, renews, defStart, defEnd } of definitionsOf(
      result,
      type
    )) {
      if (isTypstMacro && docId !== scope.target?.docId) continue
      if (name === to) {
        toDefined = true
        isBuiltFrom ||= found.some(
          ({ start }) => start > defStart && start < defEnd
        )
      }
      // A command that is only redefined belongs to LaTeX or a package
      if (name === from && !renews) defines = true
    }
    defined ||= defines
    taken ||= !isTypst && occurrencesOf(result, type, to).length > 0
    if (type === 'label') {
      taken ||= Boolean(index.docs.get(docId)?.hiddenLabels.has(to))
    }
    if (found.some(item => replacement(item, to) === null)) {
      throw new RenameError(409, 'built_by_macro', toPath(path))
    }
    if (found.length > 0) matching.push({ docId, path, defines })
    await pause()
  }
  taken ||= isInTypst && isTakenThere
  if (type !== 'macro' && hasBuiltLabels && textPath) {
    throw new RenameError(409, 'built_by_macro', toPath(textPath))
  }
  if (hasModuleValue && fieldPath) {
    throw new RenameError(409, 'built_by_macro', toPath(fieldPath))
  }
  // Uses left behind by a rename that skipped their file can still follow it
  const isLeftBehind =
    toDefined &&
    matching.length > 0 &&
    !isBuiltFrom &&
    !(
      type === 'macro' &&
      !isTypstMacro &&
      (KERNEL_COMMANDS.has(from) || isPackageCommand(from))
    )
  if (!defined && !isLeftBehind) throw new RenameError(404, 'not_found')
  if (type === 'macro' && !isTypstMacro) {
    taken ||=
      belongsToLatex(to, results, docs) || belongsToEnvironment(to, results)
  }
  if (defined && taken) throw new RenameError(409, 'name_taken')
  return { type, matching, scope, wrappers, hasAnchor }
}

/**
 * What to write for a name. A macro that builds `fig:x` from `x` keeps its part
 * of the name: null when it can't, or when it uses `x` for something else too.
 */
function replacement({ passed, fixed: isKey }, to) {
  // In Typst's `(a, b) = c`, the names are also those of the values
  if (isKey) return null
  if (!passed) return to
  const { prefix, suffix, fixed } = passed
  const length = to.length - prefix.length - suffix.length
  return !fixed && length > 0 && to.startsWith(prefix) && to.endsWith(suffix)
    ? to.slice(prefix.length, prefix.length + length)
    : null
}

async function readLive(
  projectId,
  { docId, path },
  from,
  { type, scope, wrappers, hasAnchor }
) {
  const { lines, version } = await DocumentUpdaterHandler.promises.getDocument(
    projectId,
    docId
  )
  const text = lines.join('\n')
  const macros = type === 'macro' ? new Set([from]) : undefined
  const found = renamedIn(
    scan(text, path, { macros, wrappers }),
    docId,
    scope,
    hasAnchor
  )
  return { text, version, found }
}

/** `text`, which starts at `offset` in the document, with the names changed. */
function replace(text, found, to, offset = 0) {
  let out = ''
  let kept = 0
  for (const item of found) {
    out += text.slice(kept, item.start - offset) + replacement(item, to)
    kept = item.end - offset
  }
  return out + text.slice(kept)
}

/** Where the part that is shown of a line starts. */
export const clipStart = (line, column) =>
  line.length > SNIPPET ? Math.max(0, column - SNIPPET / 2) : 0

/** The part of a long line that is around `column`. */
export function clip(line, column) {
  const start = clipStart(line, column)
  return line.slice(start, start + SNIPPET)
}

function lineEdits(text, found, to) {
  const at = lineCounter(text)
  const lines = new Map()
  for (const item of found) {
    const { line, column } = at(item.start)
    if (!lines.has(line)) {
      lines.set(line, { offset: item.start - column, found: [] })
    }
    lines.get(line).found.push(item)
  }
  return [...lines].flatMap(([line, { offset, found }]) => {
    const end = text.indexOf('\n', offset)
    const whole = text.slice(offset, end < 0 ? text.length : end)
    // A long line is shown in parts, each around the changes in it
    const edits = []
    let next = 0
    while (next < found.length) {
      const column = found[next].start - offset
      const shownTo = next > 0 ? found[next - 1].end - offset : 0
      const from = Math.max(clipStart(whole, column), shownTo)
      const before = whole.slice(from, from + SNIPPET)
      const first = next
      while (found[next]?.start < offset + from + before.length) next++
      const after = replace(before, found.slice(first, next), to, offset + from)
      edits.push({ line, before, after })
    }
    return edits
  })
}

/** `withText` adds the whole text of each file, before and after the rename. */
export async function preview(projectId, change, { withText = false } = {}) {
  const { matching, ...scope } = await plan(projectId, change)
  const { from, to } = change
  const files = []
  let total = 0
  const pause = makePause()
  for (const doc of matching) {
    const { text, version, found } = await readLive(projectId, doc, from, scope)
    if (found.length === 0) continue
    total += found.length
    files.push({
      docId: doc.docId,
      path: toPath(doc.path),
      version,
      count: found.length,
      edits: lineEdits(text, found, to),
      ...(withText && { text, after: replace(text, found, to) }),
    })
    await pause()
  }
  return { files, total }
}

/** So that the editors that are open complete the new name, not the old one. */
async function updateEditors(projectId, type, docIds) {
  if (docIds.length === 0) return
  if (type === 'citation') {
    EditorRealTimeController.emitToRoom(
      projectId,
      'references:keys:updated',
      [],
      true
    )
  } else if (type === 'label') {
    const meta = await MetaHandler.promises.getAllMetaForProject(projectId)
    for (const docId of docIds) {
      if (!meta[docId]) continue
      EditorRealTimeController.emitToRoom(projectId, 'broadcastDocMeta', {
        docId,
        meta: meta[docId],
      })
    }
  }
}

/** Undoes renames, and returns those that can't be undone. */
async function putBack(renamed, write, projectId, skipped) {
  const kept = []
  for (const doc of renamed) {
    let done = false
    try {
      const { lines, version } =
        await DocumentUpdaterHandler.promises.getDocument(projectId, doc.docId)
      // Not when someone has typed in it since
      done =
        lines.join('\n') === doc.after && (await write(doc, doc.text, version, true))
    } catch (err) {
      logger.warn(
        { err, projectId, docId: doc.docId },
        'could not undo a rename'
      )
    }
    if (done) skipped.push({ path: doc.path })
    else kept.push(doc)
  }
  return kept
}

/**
 * Renames in the files of the preview. A file that changed since then, or that
 * the preview did not have, is skipped. The definitions go first, and when one
 * can't be changed the others are put back: the uses never lose what they point
 * to, and renaming again finishes the files that were skipped.
 */
export async function apply(
  projectId,
  userId,
  { files, trackChanges, ...change }
) {
  const { from, to } = change
  // Only documents of this project, whatever ids were sent
  const { matching, ...scope } = await plan(projectId, change)
  const versions = new Map(files.map(file => [file.docId, file.version]))
  const definitions = matching.filter(doc => doc.defines)
  const uses = matching.filter(doc => !doc.defines)
  let renamed = []
  const skipped = []

  const attempt = async (doc, change) => {
    try {
      const live = await readLive(projectId, doc, from, scope)
      return live.version === versions.get(doc.docId) && (await change(live))
    } catch (err) {
      // The files already renamed must still be reported
      logger.warn(
        { err, projectId, docId: doc.docId },
        'could not rename in a document'
      )
      return false
    }
  }

  const write = async ({ docId }, text, version, undoing = false) => {
    try {
      const result = await DocumentUpdaterHandler.promises.setDocument(
        projectId,
        docId,
        userId,
        text.split('\n'),
        SOURCE,
        trackChanges,
        version,
        undoing
      )
      return !result?.versionConflict
    } catch (err) {
      // The live text is changed before it is saved, and saved again later
      const { lines } = await DocumentUpdaterHandler.promises.getDocument(
        projectId,
        docId
      )
      if (lines.join('\n') !== text) throw err
      logger.warn({ err, projectId, docId }, 'document renamed but not saved yet')
      return true
    }
  }

  let blocked = false
  for (const doc of definitions) {
    blocked ||= !(await attempt(doc, () => true))
  }
  const pause = makePause()
  for (const doc of [...definitions, ...uses]) {
    const path = toPath(doc.path)
    const done =
      !blocked &&
      (await attempt(doc, async ({ text, version, found }) => {
        const after = replace(text, found, to)
        if (!(await write(doc, after, version))) return false
        renamed.push({ ...doc, path, count: found.length, text, after })
        return true
      }))
    if (!done) {
      skipped.push({ path })
      if (doc.defines && !blocked) {
        blocked = true
        renamed = await putBack(renamed, write, projectId, skipped)
      }
    }
    await pause()
  }
  // So that the new name is found at once
  await getIndex(projectId, { force: true }).catch(err =>
    logger.warn({ err, projectId }, 'could not refresh after a rename')
  )
  const changedIds = renamed.map(({ docId }) => docId)
  await updateEditors(projectId, scope.type, changedIds).catch(err =>
    logger.warn(
      { err, projectId },
      'could not update the editors after a rename'
    )
  )
  const byPath = (a, b) => a.path.localeCompare(b.path)
  return {
    renamed: renamed.map(({ path, count }) => ({ path, count })).sort(byPath),
    skipped: skipped.sort(byPath),
  }
}
