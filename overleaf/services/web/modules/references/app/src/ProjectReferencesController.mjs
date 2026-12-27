import logger from '@overleaf/logger'
import { expressify, promiseMapWithLimit } from '@overleaf/promise-utils'
import SessionManager from '../../../../app/src/Features/Authentication/SessionManager.mjs'
import ProjectGetter from '../../../../app/src/Features/Project/ProjectGetter.mjs'
import ProjectEntityHandler from '../../../../app/src/Features/Project/ProjectEntityHandler.mjs'
import DocumentUpdaterHandler from '../../../../app/src/Features/DocumentUpdater/DocumentUpdaterHandler.mjs'
import EditorController from '../../../../app/src/Features/Editor/EditorController.mjs'
import Errors from '../../../../app/src/Features/Errors/Errors.js'
import { z, parseReq } from '../../../../app/src/infrastructure/Validation.mjs'
import { LibraryError, cleanKey } from './LibraryManager.mjs'
import { getReference } from './PickedReference.mjs'
import { ProviderError } from './ProviderError.mjs'
import { PROVIDERS, getAccess } from './ReferencesAccess.mjs'
import { parseBibtex, toBibtex, toSharedFields } from './BibtexCodec.mjs'
import { latexToUnicode } from '../../../../shared/bibtex/latex-to-unicode.mts'
import { pickAvailableKey } from '../../shared/generated-key.mts'

const SOURCE = 'references'
const DEFAULT_PATH = '/references.bib'
const KEY_PATTERN = /^[^\s"#%'(),={}]+$/

class ReferenceAddError extends Error {
  constructor(status, error) {
    super(error)
    this.status = status
    this.error = error
  }
}

const realDeps = {
  getProject: projectId =>
    ProjectGetter.promises.getProject(projectId, {
      mainBibliographyDoc_id: 1,
    }),
  // Without their text: only the .bib files are read, and those live
  getAllDocs: async projectId => {
    const { docs } = await ProjectEntityHandler.promises.getAllEntities(projectId)
    return Object.fromEntries(docs.map(({ path, doc }) => [path, doc]))
  },
  getAllFiles: projectId => ProjectEntityHandler.promises.getAllFiles(projectId),
  getLiveDocument: (projectId, docId) =>
    DocumentUpdaterHandler.promises.getDocument(projectId, docId),
  // Appends on the server, so edits made meanwhile are kept
  appendToDocument: (projectId, docId, userId, lines) =>
    EditorController.promises.appendToDoc(
      projectId,
      docId,
      lines,
      SOURCE,
      userId
    ),
  // Only creates: a file made meanwhile raises UploadConflictError
  createDocument: (projectId, path, lines, userId) =>
    EditorController.promises.upsertDocWithPath(
      projectId,
      path,
      lines,
      SOURCE,
      userId,
      'new'
    ),
  setMainBibliography: (projectId, docId) =>
    EditorController.promises.setMainBibliographyDoc(projectId, docId),
}

const valueOf = ({ fields }, name) =>
  fields.find(field => field.name === name)?.value ?? ''

const doiOf = entry =>
  valueOf(entry, 'doi')
    .trim()
    .toLowerCase()
    .replace(/^(https?:\/\/(dx\.)?doi\.org\/|doi:\s*)/, '')

const titleOf = entry =>
  latexToUnicode(valueOf(entry, 'title'))
    .normalize('NFD')
    .replace(/[\p{M}{}]/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()

const yearOf = entry =>
  /\b\d{4}\b/.exec(valueOf(entry, 'year') || valueOf(entry, 'date'))?.[0]

/**
 * Whether two entries are different works, by DOI, else by title and year, as
 * in same-reference.ts. What only one of them has says nothing.
 */
function areDifferentWorks(a, b) {
  const differ = read => Boolean(read(a) && read(b) && read(a) !== read(b))
  if (doiOf(a) && doiOf(b)) return differ(doiOf)
  return differ(titleOf) || differ(yearOf)
}

/**
 * Copies one BibTeX entry into the project's main .bib. Nothing is copied when
 * the project already has the entry. Another work with its key gets it a free
 * one, which is in the result. Linked (binary) files are never written.
 */
export async function addReferenceToProject(input, deps = realDeps) {
  try {
    return await addOnce(input, deps)
  } catch (err) {
    if (!(err instanceof Errors.UploadConflictError)) throw err
    // Another request created the target first: append to it instead
    return await addOnce(input, deps)
  }
}

async function addOnce({ projectId, userId, bibtex, path }, deps) {
  const entries = parseBibtex(bibtex)
  if (entries.length !== 1 || !KEY_PATTERN.test(entries[0].key)) {
    throw new ReferenceAddError(400, 'invalid_bibtex')
  }
  let [entry] = entries

  const [project, docs, files] = await Promise.all([
    deps.getProject(projectId),
    deps.getAllDocs(projectId),
    deps.getAllFiles(projectId),
  ])
  const bibDocPaths = Object.keys(docs).filter(p => /\.bib$/i.test(p))
  const docIdOf = p => String(docs[p]._id)

  const existingEntries = await promiseMapWithLimit(5, bibDocPaths, async p => {
    const live = await deps.getLiveDocument(projectId, docIdOf(p))
    return { path: p, ...live, text: live.lines.join('\n') }
  })
  const existing = existingEntries.flatMap(({ path, text }) =>
    parseBibtex(text).map(other => ({ path, other }))
  )
  const keys = new Set(existing.map(({ other }) => other.key))
  if (keys.has(entry.key)) {
    const same =
      existing.find(
        ({ other }) =>
          other.key === entry.key && !areDifferentWorks(other, entry)
      ) ??
      // Copied before, with a free key
      existing.find(
        ({ other }) =>
          titleOf(other) &&
          titleOf(other) === titleOf(entry) &&
          !areDifferentWorks(other, entry)
      )
    if (same) return { path: same.path, key: same.other.key, added: false }
    entry = { ...entry, key: pickAvailableKey(entry.key, keys) }
  }

  const target = chooseTarget({ path, project, docs, files, bibDocPaths })
  if (target.linked) {
    throw new ReferenceAddError(409, 'linked_file')
  }
  const addition = toBibtex(entry)

  if (target.exists) {
    const current = existingEntries.find(file => file.path === target.path)
    const blank = current.text.trim() === ''
    const endsWithBlankLine = /\n\s*$/.test(current.text)
    await deps.appendToDocument(projectId, docIdOf(target.path), userId, [
      ...(blank || endsWithBlankLine ? [] : ['']),
      ...addition.split('\n'),
    ])
  } else {
    const { doc } = await deps.createDocument(
      projectId,
      target.path,
      addition.split('\n'),
      userId
    )
    if (target.setAsMain) await deps.setMainBibliography(projectId, doc._id)
  }
  return { path: target.path, key: entry.key, added: true }
}

// The order of the "Main bibliography file" setting's list, as in
// docs-in-folder.ts: deepest folder first, then by path
function compareBibPaths(a, b) {
  const depth = p => p.split('/').length
  return depth(b) - depth(a) || (a < b ? -1 : 1)
}

// The file that the "Main bibliography file" setting shows: the chosen one,
// else the first in its list. Without any, a new references.bib becomes the
// main one. A linked file is never written, so one with that name is passed
// over.
function chooseTarget({ path, project, docs, files, bibDocPaths }) {
  if (path) {
    if (!/\.bib$/i.test(path)) throw new ReferenceAddError(400, 'invalid_path')
    if (files[path]) return { path, linked: true }
    return { path, exists: Boolean(docs[path]) }
  }
  const mainId = String(project?.mainBibliographyDoc_id)
  const shown =
    bibDocPaths.find(p => String(docs[p]._id) === mainId) ??
    bibDocPaths.toSorted(compareBibPaths)[0]
  if (shown) return { path: shown, exists: true }
  let candidate = DEFAULT_PATH
  for (let n = 2; files[candidate]; n++) candidate = `/references-${n}.bib`
  return { path: candidate, exists: false, setAsMain: true }
}

const addSchema = z.object({
  params: z.object({ Project_id: z.string() }),
  body: z.object({
    source: z.enum(['library', ...PROVIDERS]),
    id: z.string().max(200),
    // The key the list showed, for an entry that has none of its own
    key: z.string().max(200),
  }),
})

const ProjectReferencesController = {
  /** Copies one search result into the project's .bib, where all can edit it. */
  addReference: expressify(async (req, res) => {
    const userId = SessionManager.getLoggedInUserId(req.session)
    const { params, body } = parseReq(req, addSchema)
    const { source, id, key } = body
    const access = await getAccess(userId)
    const allowed =
      source === 'library'
        ? access.library
        : access.liveReferenceSearch && access.providers[source]
    if (!allowed) {
      return res.status(403).json({ error: 'feature_not_available' })
    }
    try {
      const entry = await getReference(userId, { source, id })
      const result = await addReferenceToProject({
        projectId: params.Project_id,
        userId,
        bibtex: toBibtex(
          toSharedFields({ ...entry, key: cleanKey(entry.key) || key })
        ),
      })
      res.json(result)
    } catch (err) {
      if (err instanceof ReferenceAddError || err instanceof LibraryError) {
        return res.status(err.status).json({ error: err.error ?? err.code })
      }
      if (err instanceof ProviderError) {
        logger.warn({ err, userId, source }, 'could not load the reference')
        return res.status(503).json({ error: err.code })
      }
      throw err
    }
  }),
}

export default ProjectReferencesController
export { ReferenceAddError }
