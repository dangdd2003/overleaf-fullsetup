// Renaming a symbol, and moving or deleting a file. A call is planned first and
// the plan is what the user approves. The call then plans again, and only runs
// when that gives the same plan.
import Path from 'node:path'
import { formatOf, hasRChunks } from '../../shared/file-format.mjs'
import { languageOf } from '../../../cross-references/shared/scanner.mjs'
import { digestContent, matchTokensOf } from './AgentProjectGateway.mjs'
import {
  isInstructionPath,
  isLoadedByName,
  isProgramPath,
} from './AiAssistModePolicy.mjs'
import { normalizeProjectPath } from './AiAssistProjectPath.mjs'

const SOURCE = 'ai-assist'

// What the approval card and the results show at most
const MAX_SHOWN = 20
const MAX_REFERENCE_CHARS = 200

const MAX_NAME_CHARS = 200
const DEFAULT_LIBRARY_RESULTS = 10
const MAX_LIBRARY_RESULTS = 20
const MAX_FIELD_CHARS = 300

export const DRIFTED_FILE_RESULT = Object.freeze({
  status: 'drifted',
  error:
    'The project changed since this was reviewed, so nothing was changed. Look at the files again and make a new call.',
})

export const UNKNOWN_STORAGE_RESULT = Object.freeze({
  status: 'error',
  error:
    'The storage of the project did not answer. Nothing was changed. Try once more; if it fails again, stop and tell the user.',
})

const refuse = error => ({ status: 'error', error })

/**
 * Why a document whose live version is lower than its stored one must not be
 * changed, or null. That happens when Redis was put back from an old backup.
 * A save is refused until the versions meet, and each change raises the live
 * one, so a few of them would replace the newer stored text.
 */
export function outdatedRefusal(stored, { docId, path, version }) {
  if (!(stored.get(String(docId)) > version)) return null
  return refuse(
    `${path} cannot be changed: the editor holds an older copy of it than the server's storage, so a change could not be saved, or would replace newer text. Nothing was changed. Do not try to change this file again. Tell the user to stop editing it and to contact the administrator of the site.`
  )
}

const RENAME_KINDS = {
  label: 'label',
  citation: 'citation key',
  macro: 'macro',
}

const RENAME_ERRORS = {
  invalid_name: ({ kind, to }) =>
    `${to} cannot be the name of a ${RENAME_KINDS[kind]}. A LaTeX macro is written with its backslash.`,
  read_only_file: ({ from }, path) =>
    `${from} is defined in ${path}, an uploaded file that cannot be edited, so it was not renamed.`,
  built_by_macro: ({ from }, path) =>
    `${from} is partly made by a macro or code in ${path}, so it cannot be renamed safely. Tell the user.`,
  not_found: ({ kind, from }) =>
    `No ${RENAME_KINDS[kind]} named ${from} is defined in the project. Copy the name exactly; a LaTeX macro has its backslash.`,
  name_taken: ({ to }) => `${to} is already in use. Choose another name.`,
}

/** The files and folders of a project as one list, with project paths. */
export function listEntities({ docs, files, folders }) {
  const pathOf = path => path.replace(/^\//, '')
  return [
    ...docs.map(({ path, doc }) => ({
      kind: 'doc',
      id: String(doc._id),
      path: pathOf(path),
    })),
    ...files.map(({ path, file }) => ({
      kind: 'file',
      id: String(file._id),
      path: pathOf(path),
      hash: file.hash,
      linkedFileData: file.linkedFileData ?? null,
    })),
    ...folders.map(({ path, folder }) => ({
      kind: 'folder',
      id: String(folder._id),
      path: pathOf(path),
    })),
  ]
}

const folderOf = path => (path.includes('/') ? Path.posix.dirname(path) : '')

/** The folders on the way to `path` that are not there yet. */
export const missingFolders = (entities, path) =>
  path
    .split('/')
    .slice(0, -1)
    .map((_, i, names) => names.slice(0, i + 1).join('/'))
    .filter(
      folder =>
        !entities.some(item => item.kind === 'folder' && item.path === folder)
    )

/** The path next to `path` where a file can wait until its own is free. */
export const pathToWaitAt = ({ id }, path) =>
  Path.posix.join(folderOf(path), `${id}-${Path.posix.basename(path)}`)

/**
 * Moves a file with the calls the file tree uses. Moving and renaming are two
 * steps in core, so the first is undone when the second fails.
 */
export async function moveFileTo(
  editor,
  { projectId, userId, entities },
  { id, kind, path },
  newPath
) {
  const folder = folderOf(path)
  const newFolder = folderOf(newPath)
  const name = Path.posix.basename(path)
  const newName = Path.posix.basename(newPath)
  const isTaken = wanted => entities.some(entity => entity.path === wanted)

  const rename = to =>
    editor.renameEntity(projectId, id, kind, to, userId, SOURCE)
  const move = async to => {
    const folderId =
      entities.find(entity => entity.kind === 'folder' && entity.path === to)
        ?.id ??
      String((await editor.mkdirp(projectId, `/${to}`, userId)).lastFolder._id)
    await editor.moveEntity(projectId, id, folderId, kind, userId, SOURCE)
  }

  if (folder === newFolder) return rename(newName)
  if (name === newName) return move(newFolder)
  // The step in between must not meet another file with the same name
  const moveFirst = !isTaken(Path.posix.join(newFolder, name))
  const between =
    !moveFirst && isTaken(Path.posix.join(folder, newName))
      ? pathToWaitAt({ id }, path)
      : null
  await (moveFirst
    ? move(newFolder)
    : rename(between ? Path.posix.basename(between) : newName))
  try {
    await (between
      ? moveFileTo(
          editor,
          { projectId, userId, entities },
          { id, kind, path: between },
          newPath
        )
      : moveFirst
        ? rename(newName)
        : move(newFolder))
  } catch (err) {
    try {
      await (moveFirst ? move(folder) : rename(name))
    } catch {
      throw new Error(
        `${path} was only moved in part. Look up where it is with list_files and tell the user.`
      )
    }
    throw err
  }
}

// Commands and functions that take a file, whose extension may be left out
const TAKES_FILE =
  /\\(?:input|include|includeonly|subfile|import|subimport|subfileinclude|includegraphics|includesvg|includepdf|graphicspath|bibliography|addbibresource|usepackage|RequirePackage|documentclass|LoadClass|lstinputlisting|inputminted|verbatiminput|VerbatimInput)\b|#(?:include|import)\b|\b(?:image|read|bibliography|csv|json|yaml|toml|xml|plugin|source|include_graphics|read\.csv)\s*\(|\bchild\s*=/

const escapeRegExp = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** The lines of the other documents that name a file. They are not rewritten. */
async function referencesTo(tools, projectId, path) {
  const { docs } = await tools._getSnapshot(projectId)
  const segments = path.split('/')
  const full = segments.map((_, index) => segments.slice(index).join('/'))
  const named = forms =>
    new RegExp(
      `(?<![\\p{L}\\p{N}_./-])(?:\\.{0,2}/)*(?:${forms.map(escapeRegExp).join('|')})(?![\\p{L}\\p{N}_/-]|\\.[\\p{L}\\p{N}])`,
      'u'
    )
  const withExtension = named(full)
  const extension = Path.posix.extname(path)
  const withoutExtension =
    extension && named(full.map(form => form.slice(0, -extension.length)))
  const stem = Path.posix.basename(path, extension)

  const found = []
  for (const doc of docs) {
    if (doc.path === path) continue
    for (const [index, line] of doc.lines.entries()) {
      if (
        line.includes(stem) &&
        (withExtension.test(line) ||
          (withoutExtension &&
            TAKES_FILE.test(line) &&
            withoutExtension.test(line)))
      ) {
        found.push({
          path: doc.path,
          line: index + 1,
          text: line.trim().slice(0, MAX_REFERENCE_CHARS),
        })
      }
    }
  }
  return shownReferences(found)
}

const shownReferences = found => ({
  references: found.slice(0, MAX_SHOWN),
  ...(found.length > MAX_SHOWN && { moreReferences: found.length - MAX_SHOWN }),
})

/**
 * The lines that have a name where a rename does not look: what is Markdown and
 * not LaTeX, R strings, and bibliographies in JSON. `renamed` are the files with
 * their text after the rename.
 */
async function usesLeft(tools, projectId, { kind, from }, renamed = []) {
  const { docTexts } = await tools._getSnapshot(projectId)
  const { references: index } = await tools._getIndex(projectId)
  const isMarkdown = path => formatOf(path) === 'markdown'
  let uses
  if (kind === 'macro') {
    const macro = new RegExp(`${escapeRegExp(from)}(?![A-Za-z])`)
    uses = Object.entries(docTexts)
      .filter(([path]) => from[0] === '\\' && isMarkdown(path))
      .flatMap(([path, text]) =>
        text
          .split('\n')
          .flatMap((line, i) =>
            macro.test(line) ? [{ path, line: i + 1 }] : []
          )
      )
  } else {
    uses = (
      kind === 'label'
        ? [...index.labels, ...index.refs]
        : [...index.bibKeys, ...index.citations]
    ).filter(
      ({ key, path, command }) =>
        key === from &&
        (isMarkdown(path) ||
          !languageOf(path) ||
          (command === 'string' && languageOf(path) === 'latex'))
    )
  }

  const after = new Map(renamed.map(file => [file.path, file.after]))
  const lines = new Map()
  const found = new Map()
  for (const { path, line, command } of uses) {
    if (!lines.has(path)) {
      const text = docTexts[path] ?? ''
      lines.set(path, {
        old: text.split('\n'),
        now: (after.get(path) ?? text).split('\n'),
      })
    }
    const { old, now } = lines.get(path)
    const text = now[line - 1] ?? ''
    // The LaTeX in an .Rmd file is renamed, also next to Markdown on one line
    const isDone = text !== old[line - 1] && !['@', '\\@ref'].includes(command)
    if (isDone || !text.includes(from)) continue
    found.set(`${path}:${line}`, {
      path,
      line,
      text: text.trim().slice(0, MAX_REFERENCE_CHARS),
    })
  }
  return [...found.values()].sort(
    (a, b) => a.path.localeCompare(b.path) || a.line - b.line
  )
}

/** The one file with exactly this path; a guess could move the wrong one. */
function findFile(entities, givenPath) {
  const path = normalizeProjectPath(givenPath)
  if (!path) return refuse("Parameter 'path' is required.")
  const entity = entities.find(item => item.path === path)
  if (entity?.kind === 'folder') {
    return refuse(`${path} is a folder. Only single files can be changed.`)
  }
  return (
    entity ??
    refuse(`File not found: ${path}. Use the path as list_files gives it.`)
  )
}

/** What a file holds now, and the checkpoint entry that brings it back. */
async function readEntity(
  tools,
  projectId,
  { id, kind, hash, linkedFileData }
) {
  if (kind === 'file') {
    return {
      state: hash,
      entry: { originalContent: '', docId: id, kind, hash, linkedFileData },
    }
  }
  const { lines, version, ranges } = await tools.docUpdater.getDocument(
    projectId,
    id,
    -1
  )
  if (!Array.isArray(lines) || !Number.isSafeInteger(version)) {
    throw new Error('Document content unavailable')
  }
  return {
    state: version,
    lines,
    losesComments: Boolean(ranges?.comments?.length || ranges?.changes?.length),
    entry: { originalContent: lines.join('\n'), docId: id, kind },
  }
}

const runsOrInstructs = path =>
  isInstructionPath(path) || isProgramPath(path) || hasRChunks(path)

const isRootDoc = async (tools, projectId, id) => {
  const project = await tools.projectGetter.getProject(projectId, {
    rootDoc_id: 1,
  })
  return String(project?.rootDoc_id ?? '') === id
}

// ---------------------------------------------------------------- renaming

/**
 * The document whose meaning of the name counts: LaTeX and every Typst file
 * have names of their own.
 */
async function docIdOfSymbol(tools, projectId, { kind, from, path }) {
  const index = await tools.crossReferences.getIndex(projectId)
  const docs = [...index.docs.values()].map(doc => ({
    ...doc,
    path: doc.path.replace(/^\//, ''),
  }))
  if (path) {
    const wanted = normalizeProjectPath(path)
    const doc = docs.find(item => item.path === wanted)
    return doc
      ? { docId: doc.docId }
      : refuse(`${wanted} is not a file that can hold a ${RENAME_KINDS[kind]}.`)
  }
  const defines = ({ names, hiddenLabels }) =>
    names[kind].has(from) || (kind === 'label' && hiddenLabels.has(from))
  const typst = docs.filter(doc => doc.language === 'typst' && defines(doc))
  // A bibliography of Typst only has keys that Typst files use
  if (
    kind === 'citation' &&
    typst.length === 0 &&
    [...docs, ...index.files].some(
      doc => doc.language === 'hayagriva' && defines(doc)
    )
  ) {
    return { docId: docs.find(doc => doc.language === 'typst')?.docId }
  }
  const others = docs.filter(
    doc =>
      doc.language !== 'typst' && doc.language !== 'hayagriva' && defines(doc)
  )
  // Typst macros belong to their file; its labels are shared by all of them
  const meanings = [
    ...(kind === 'macro' ? typst : typst.slice(0, 1)),
    ...others.slice(0, 1),
  ]
  // A key in a .bib file is the same for LaTeX and Typst
  if (
    meanings.length > 1 &&
    !(kind === 'citation' && others[0].language === 'bib')
  ) {
    return refuse(
      `${from} is defined in several files that do not share it: ${[
        ...typst,
        ...others,
      ]
        .slice(0, MAX_SHOWN)
        .map(doc => doc.path)
        .join(', ')}. Pass path with the file you mean.`
    )
  }
  return { docId: meanings[0]?.docId }
}

async function planRename(tools, { projectId }, args) {
  const { kind, from, to } = args
  if (!(await tools.crossReferences.hasAccess())) {
    return refuse(
      'Renaming symbols is turned off for this account. Edit each use of the name instead.'
    )
  }
  if (!Object.hasOwn(RENAME_KINDS, kind)) {
    return refuse("Parameter 'kind' must be label, citation or macro.")
  }
  for (const name of [from, to]) {
    if (typeof name !== 'string' || !name || name.length > MAX_NAME_CHARS) {
      return refuse(
        `Parameters 'from' and 'to' are both required, with at most ${MAX_NAME_CHARS} characters.`
      )
    }
  }
  if (from === to) return refuse('The new name is the same as the old one.')

  const notFound = async () => {
    const left = await usesLeft(tools, projectId, args)
    if (left.length === 0) return refuse(RENAME_ERRORS.not_found(args))
    return refuse(
      `${from} is only in files that rename_symbol does not change. Change these lines with edit_file: ${left
        .slice(0, MAX_SHOWN)
        .map(({ path, line }) => `${path}:${line}`)
        .join(
          ', '
        )}${left.length > MAX_SHOWN ? `, and ${left.length - MAX_SHOWN} more` : ''}.`
    )
  }

  const target = await docIdOfSymbol(tools, projectId, args)
  if (target.error) return target
  const change = { type: kind, from, to, docId: target.docId }
  // Read before the live versions, which can only be newer after that
  const stored = await tools._storedVersions(projectId)
  if (!stored) return UNKNOWN_STORAGE_RESULT
  let files, total
  try {
    ;({ files, total } = await tools.crossReferences.preview(projectId, change))
  } catch (err) {
    if (!Object.hasOwn(RENAME_ERRORS, err?.code ?? '')) throw err
    if (err.code === 'not_found') return notFound()
    return refuse(RENAME_ERRORS[err.code](args, err.path))
  }
  if (files.length === 0) return notFound()
  for (const file of files) {
    const outdated = outdatedRefusal(stored, file)
    if (outdated) return outdated
  }
  let runsCode = false
  for (const { path, text, after } of files) {
    const refusal = await tools._latexEscapeRefusal(
      projectId,
      path,
      text,
      after
    )
    if (refusal) return refusal
    runsCode ||=
      runsOrInstructs(path) ||
      (await tools._runsCode(projectId, path, text, after))
  }

  const references = shownReferences(
    await usesLeft(tools, projectId, args, files)
  )
  return {
    status: 'ok',
    runsCode,
    file: {
      toolName: 'rename_symbol',
      symbol: kind,
      from,
      to,
      total,
      files: files.slice(0, MAX_SHOWN).map(({ path, count, edits }) => ({
        path,
        count,
        edits: edits.slice(0, MAX_SHOWN),
      })),
      ...(files.length > MAX_SHOWN && { moreFiles: files.length - MAX_SHOWN }),
      ...references,
    },
    state: files.map(file => [
      file.docId,
      file.path,
      file.version,
      digestContent(file.after),
    ]),
    entries: Object.fromEntries(
      files.map(({ path, docId, text }) => [
        path,
        { originalContent: text, docId },
      ])
    ),
    run: async () => {
      const { renamed, skipped, isTracked } = await tools.crossReferences.apply(
        projectId,
        {
          ...change,
          files: files.map(({ docId, version }) => ({ docId, version })),
        }
      )
      if (renamed.length === 0) return DRIFTED_FILE_RESULT
      return {
        status: 'renamed',
        kind,
        from,
        to,
        total: renamed.reduce((sum, { count }) => sum + count, 0),
        files: renamed,
        skipped,
        ...(isTracked && { isTracked }),
        ...references,
      }
    },
  }
}

// ---------------------------------------------------------------- moving

const sameSpelling = path => path.normalize('NFKC').toLowerCase()

/** Why a file cannot go to newPath, or null. */
function newPathProblem(entities, entity, newPath) {
  if (/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(newPath)) {
    return 'newPath has invisible characters. Type the name again without them.'
  }
  if (newPath === entity.path) return `The file is already at ${newPath}.`
  const others = entities.filter(item => item !== entity)
  const segments = newPath.split('/')
  // Each folder on the way, and then the file itself
  for (let depth = 1; depth <= segments.length; depth++) {
    const wanted = segments.slice(0, depth).join('/')
    const isFolder = depth < segments.length
    const exact = others.find(item => item.path === wanted)
    if (isFolder && exact?.kind === 'folder') continue
    if (exact) {
      if (isFolder) return `${wanted} is a file, not a folder.`
      return exact.kind === 'folder'
        ? `${wanted} is a folder. Give the whole new path, with the file name.`
        : `${wanted} already exists, and nothing is overwritten. Choose another path.`
    }
    const similar = others.find(
      item => sameSpelling(item.path) === sameSpelling(wanted)
    )
    if (similar) {
      return `${similar.path} exists and differs from ${wanted} only in its spelling. Choose another path.`
    }
  }
  return null
}

async function planMove(tools, { projectId, userId }, args) {
  const entities = listEntities(
    await tools.entityHandler.getAllEntities(projectId)
  )
  const entity = findFile(entities, args.path)
  if (entity.error) return entity
  const { id, kind, path } = entity
  let newPath = normalizeProjectPath(args.newPath)
  // A new name alone renames the file where it is. With its old name it can
  // only be meant for the main folder, and the name of a folder is refused below.
  if (
    newPath &&
    !/[\\/]/.test(args.newPath) &&
    newPath !== Path.posix.basename(path) &&
    !entities.some(item => item.kind === 'folder' && item.path === newPath)
  ) {
    newPath = Path.posix.join(folderOf(path), newPath)
  }
  if (!newPath || /[\\/]\s*$/.test(args.newPath)) {
    return refuse(
      "Parameter 'newPath' must be the whole new path, with the file name."
    )
  }
  const problem = newPathProblem(entities, entity, newPath)
  if (problem) return refuse(problem)
  const extension = name => Path.posix.extname(name).toLowerCase()
  const hasNewExtension = extension(path) !== extension(newPath)
  if (hasNewExtension && (await isRootDoc(tools, projectId, id))) {
    return refuse(
      `${path} is the main document of the project, so it must keep its extension.`
    )
  }

  const { state, lines, entry } = await readEntity(tools, projectId, entity)
  if (lines) {
    // The new name can make LaTeX run a text that it did not run before
    const refusal = await tools._latexEscapeRefusal(
      projectId,
      newPath,
      '',
      lines.join('\n')
    )
    if (refusal) return refusal
  }
  // As if the file was made there. What an uploaded one says is not known, so
  // any text stands for it.
  const runsCode =
    [path, newPath].some(name => isProgramPath(name) || hasRChunks(name)) ||
    (await tools._runsCode(projectId, newPath, '', lines?.join('\n') ?? 'x'))
  const references = await referencesTo(tools, projectId, path)
  return {
    status: 'ok',
    runsCode:
      runsCode ||
      isLoadedByName(newPath) ||
      [path, newPath].some(isInstructionPath) ||
      (kind === 'file' && hasNewExtension),
    file: {
      toolName: 'move_file',
      path,
      newPath,
      fileKind: kind,
      runsCode,
      ...references,
    },
    state: [id, kind, path, newPath, state],
    entries: { [path]: entry },
    newFolders: missingFolders(entities, newPath),
    run: async () => {
      await moveFileTo(
        tools.editorController.promises,
        { projectId, userId, entities },
        entity,
        newPath
      )
      return { status: 'moved', from: path, path: newPath, ...references }
    },
  }
}

// ---------------------------------------------------------------- deleting

async function planDelete(tools, { projectId, userId }, args) {
  const entities = listEntities(
    await tools.entityHandler.getAllEntities(projectId)
  )
  const entity = findFile(entities, args.path)
  if (entity.error) return entity
  const { id, kind, path, hash } = entity
  if (await isRootDoc(tools, projectId, id)) {
    return refuse(
      `${path} is the main document of the project, which cannot be deleted.`
    )
  }
  if (kind === 'file' && !hash) {
    return refuse(`${path} could not be brought back, so it was not deleted.`)
  }
  const { state, lines, losesComments, entry } = await readEntity(
    tools,
    projectId,
    entity
  )
  const references = await referencesTo(tools, projectId, path)
  return {
    status: 'ok',
    runsCode: runsOrInstructs(path),
    file: {
      toolName: 'delete_file',
      path,
      fileKind: kind,
      ...(lines && { lines: lines.length }),
      losesComments: Boolean(losesComments),
      ...references,
    },
    state: [id, kind, path, state],
    entries: { [path]: entry },
    run: async () => {
      await tools.editorController.promises.deleteEntityWithPath(
        projectId,
        `/${path}`,
        SOURCE,
        userId,
        { id, lines, hash }
      )
      return { status: 'deleted', path, ...references }
    },
  }
}

const PLANS = {
  rename_symbol: planRename,
  move_file: planMove,
  delete_file: planDelete,
}

async function plan(tools, name, scope, args) {
  // The snapshot can be older than what the user just typed or moved
  tools.invalidateSnapshot(scope.projectId)
  const planned = await PLANS[name](tools, scope, args)
  if (planned.status !== 'ok') return planned
  const { state, ...rest } = planned
  // Holds for this call with these arguments and these versions of the files
  const { kind, from, to, path, newPath } = args
  const reviewAnchor = digestContent(
    JSON.stringify([name, kind, from, to, path, newPath, state])
  )
  return { ...rest, reviewAnchor }
}

/** What the call would do: whether it must be asked about, and what to show. */
export async function previewFileChange(tools, name, scope, args) {
  const { run, entries, newFolders, ...shown } = await plan(tools, name, scope, args)
  return shown
}

/**
 * Runs a call that was previewed. `beforeChange` gets what the files hold, by
 * path, and saves it: when it fails, nothing is changed.
 */
export async function runFileChange(
  tools,
  name,
  scope,
  args,
  { reviewAnchor, beforeChange, commit }
) {
  const planned = await plan(tools, name, scope, args)
  if (planned.status !== 'ok') return planned
  if (planned.reviewAnchor !== reviewAnchor) return DRIFTED_FILE_RESULT
  await beforeChange(planned.entries, planned.newFolders)
  commit()
  try {
    return await planned.run()
  } catch (err) {
    switch (err.name) {
      case 'UploadConflictError':
      case 'NotFoundError':
        return DRIFTED_FILE_RESULT
      case 'DuplicateNameError':
        return refuse('A file with that name already exists there.')
      case 'InvalidNameError':
        return refuse('That is not a valid name for a file or folder.')
      default:
        throw err
    }
  } finally {
    tools.invalidateSnapshot(scope.projectId)
  }
}

// ---------------------------------------------------------------- Library

const field = value =>
  String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_FIELD_CHARS)

/** Whether the text, in lower case, has the DOI, and not only a longer one. */
function hasDoi(bibText, doi) {
  const restOfLonger = /[\w.;()/:-]*\w|/y
  let at = bibText.indexOf(doi)
  while (at !== -1) {
    restOfLonger.lastIndex = at + doi.length
    const [rest] = restOfLonger.exec(bibText)
    if (!rest) return true
    // One that starts earlier is a part of the same longer DOI
    at = bibText.indexOf(doi, at + rest.length)
  }
  return false
}

export async function searchLibrary(tools, projectId, args) {
  if (!(await tools.library.hasAccess())) {
    return {
      status: 'denied',
      error:
        'The user has no Library of references on this site. Do not search it again.',
    }
  }
  const query = typeof args.query === 'string' ? args.query.trim() : ''
  if (!query) return refuse("Parameter 'query' is required.")
  const limit = Math.min(
    MAX_LIBRARY_RESULTS,
    Math.max(1, Math.trunc(Number(args.limit)) || DEFAULT_LIBRARY_RESULTS)
  )
  const [{ entries, total }, index, { docs, docTexts }] = await Promise.all([
    tools.library.search(query, { limit }),
    tools.crossReferences.getIndex(projectId),
    tools._getSnapshot(projectId),
  ])
  const files = [...index.docs.values(), ...index.files]
  const bibText = docs
    .filter(({ path }) => formatOf(path) === 'bib')
    .map(({ path }) => docTexts[path])
    .join('\n')
    .toLowerCase()
  // Only what is needed to cite: no notes, abstracts, files or ids
  return {
    status: 'ok',
    query,
    results: entries.map(({ key, type, fields }) => {
      const { doi } = matchTokensOf(fields)
      return {
        key,
        type,
        title: field(fields.title),
        authors: field(fields.author || fields.editor),
        year: field(fields.year || String(fields.date ?? '').slice(0, 4)),
        venue: field(
          fields.journal ||
            fields.journaltitle ||
            fields.booktitle ||
            fields.publisher
        ),
        doi: field(fields.doi),
        inProject:
          files.some(({ names }) => names.citation.has(key)) ||
          Boolean(doi && hasDoi(bibText, doi)),
      }
    }),
    total,
  }
}
