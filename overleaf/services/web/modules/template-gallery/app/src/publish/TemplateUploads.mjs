// Templates from an uploaded ZIP. The ZIP is imported and compiled the way an
// uploaded project is, in a temporary project that is removed afterwards: only
// the template keeps the files, so nothing is added to the user's projects.
import fs from 'node:fs'
import os from 'node:os'
import Path from 'node:path'
import { db, ObjectId } from '../../../../../app/src/infrastructure/mongodb.mjs'
import DocumentHelper from '../../../../../app/src/Features/Documents/DocumentHelper.mjs'
import ProjectDeleter from '../../../../../app/src/Features/Project/ProjectDeleter.mjs'
import ProjectEntityHandler from '../../../../../app/src/Features/Project/ProjectEntityHandler.mjs'
import ProjectOptionsHandler from '../../../../../app/src/Features/Project/ProjectOptionsHandler.mjs'
import ProjectRootDocManager from '../../../../../app/src/Features/Project/ProjectRootDocManager.mjs'
import ProjectUploadManager from '../../../../../app/src/Features/Uploads/ProjectUploadManager.mjs'
import { InvalidZipFileError } from '../../../../../app/src/Features/Uploads/ArchiveErrors.mjs'
import { canUseTypst } from '../../../../../app/src/Features/Compile/TypstAccess.mjs'
import { detectCompiler } from '../../../../bulk-import/app/src/CompilerDetector.mjs'
import { uploadsCol } from '../persistence/Collections.mjs'
import { logError, logInfo } from '../observability/Log.mjs'
import TemplateFiles from './TemplateFiles.mjs'
import TemplateStorage from './TemplateStorage.mjs'
import PublishService, {
  LIMITS,
  assertSize,
  codedError,
  compileSnapshot,
  newToken,
  slugify,
  snapshotMetadata,
  toObjectId,
  withCompilerTag,
  writeProjectZip,
} from './PublishService.mjs'

const VERSION = 1
const LEFTOVER_AGE_MS = 60 * 60 * 1000

function storageFull() {
  return codedError('template_storage_full', 'over the storage limit', 409)
}

// A null limit is no limit
function overLimit(bytes, limitBytes) {
  return limitBytes !== null && bytes > limitBytes
}

/**
 * Stores a ZIP as a template that only its owner sees until it is submitted.
 *
 * @param {{ userId: string, isAdmin: boolean, name: string, path: string }} upload
 */
export async function createFromZip({ userId, isAdmin, name, path }) {
  if (!(await PublishService.ownPublishMode({ userId, isAdmin }))) {
    throw codedError('submissions_disabled', 'not allowed', 403)
  }
  const owner = toObjectId(userId)
  const { usedBytes, limitBytes } = await TemplateStorage.getStorage(owner)
  // Do not import and compile what cannot fit
  if (overLimit(usedBytes + (await fs.promises.stat(path)).size, limitBytes)) {
    throw storageFull()
  }

  const templateId = new ObjectId()
  const dir = await fs.promises.mkdtemp(Path.join(os.tmpdir(), 'tg-upload-'))
  const zipPath = Path.join(dir, 'source.zip')
  const pdfPath = Path.join(dir, 'output.pdf')
  try {
    const metadata = await buildFiles({ userId, name, path, zipPath, pdfPath })
    const sizes = await Promise.all([assertSize(zipPath), assertSize(pdfPath)])
    const size = sizes[0] + sizes[1]
    if (overLimit(usedBytes + size, limitBytes)) throw storageFull()

    const title = (
      DocumentHelper.getTitleFromTexContent(metadata.mainText || '') || name
    )
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, LIMITS.title)
    const token = await newToken()
    const col = await uploadsCol()
    const now = new Date()
    try {
      await TemplateFiles.upload(templateId, VERSION, 'zip', zipPath)
      await TemplateFiles.upload(templateId, VERSION, 'pdf', pdfPath)
      await col.insertOne({
        _id: templateId,
        token,
        origin: 'local',
        family: 'template',
        state: 'uploaded',
        owner,
        version: VERSION,
        lastVersion: VERSION,
        size,
        title,
        slug: slugify(title),
        author: '',
        description: '',
        license: 'other',
        ...metadata,
        tags: withCompilerTag([], metadata.compiler),
        createdAt: now,
        updatedAt: now,
        lastUpdatedAt: now,
        stats: { opens: 0, lastOpenedAt: null },
      })
      // Uploads that ran at the same time each passed the check above
      if (overLimit(await TemplateStorage.getUsedBytes(owner), limitBytes)) {
        throw storageFull()
      }
    } catch (err) {
      // The row goes first, so that no template is left without its files
      await col.deleteOne({ _id: templateId }).catch(deleteErr =>
        logError('tg.publish.upload_row_delete_failed', deleteErr, {
          templateId: String(templateId),
        })
      )
      await TemplateFiles.removeVersion(templateId, VERSION)
      throw err
    }
    logInfo('tg.publish.uploaded', {
      templateId: String(templateId),
      userId: String(userId),
      size,
    })
    return (await PublishService.listOwn(userId)).find(
      template => template.token === token
    )
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true })
  }
}

// Imports and compiles the ZIP, writes the source and the PDF to the given
// paths and returns the main file, compiler and image that made them
async function buildFiles({ userId, name, path, zipPath, pdfPath }) {
  let project
  try {
    project = await ProjectUploadManager.promises.createProjectFromZipArchive(
      userId,
      name,
      path,
      { temporaryTemplateImport: true }
    )
  } catch (err) {
    if (!(err instanceof InvalidZipFileError)) throw err
    const invalid = codedError('invalid_zip', err.message, 422)
    invalid.messageKey = err.message
    throw invalid
  }
  try {
    await setCompiler(project, userId)
    const snapshot = await compileSnapshot(project._id, userId, pdfPath)
    await writeProjectZip(snapshot, zipPath)
    return snapshotMetadata(snapshot)
  } catch (err) {
    if (err.code !== 'recompile_required') throw err
    throw codedError('upload_compile_failed', err.message, 422)
  } finally {
    await removeProject(project._id)
  }
}

// A ZIP does not say which compiler it needs
async function setCompiler(project, userId) {
  const rootDoc =
    await ProjectRootDocManager.promises.ensureRootDocumentIsValid(project._id)
  if (!rootDoc) {
    const noMain = codedError('upload_compile_failed', 'no main document', 422)
    noMain.messageKey = 'no_main_document_found'
    throw noMain
  }
  const docs = await ProjectEntityHandler.promises.getAllDocs(project._id)
  const typst = await canUseTypst(userId)
  if (!typst && /\.typ$/i.test(rootDoc.rootResourcePath)) {
    const noTypst = codedError('upload_compile_failed', 'Typst is off', 422)
    noTypst.messageKey = 'template_typst_unavailable_message'
    throw noTypst
  }
  const compiler = detectCompiler(docs, rootDoc.rootResourcePath, typst)
  if (compiler && compiler !== project.compiler) {
    await ProjectOptionsHandler.promises.setCompiler(project._id, compiler)
  }
}

async function removeProject(projectId) {
  try {
    await ProjectDeleter.promises.deleteProject(projectId)
    await ProjectDeleter.promises.expireDeletedProject(projectId)
  } catch (err) {
    logError('tg.publish.temporary_project_delete_failed', err, {
      projectId: String(projectId),
    })
  }
}

// A crash leaves its temporary project behind. Only the ones made over an hour
// ago are removed: a newer one may belong to an upload still running.
export async function removeLeftoverImports() {
  const cutoff = ObjectId.createFromTime(
    Math.floor((Date.now() - LEFTOVER_AGE_MS) / 1000)
  )
  const projects = await db.projects
    .find(
      { temporaryTemplateImport: true, _id: { $lt: cutoff } },
      { projection: { _id: 1 } }
    )
    .toArray()
  for (const project of projects) {
    await removeProject(project._id)
  }
}

export default { createFromZip, removeLeftoverImports }
