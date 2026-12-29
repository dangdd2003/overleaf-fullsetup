import fsp from 'node:fs/promises'
import os from 'node:os'
import Path from 'node:path'
import ProjectUploadManager from '../../../../../app/src/Features/Uploads/ProjectUploadManager.mjs'
import ProjectRootDocManager from '../../../../../app/src/Features/Project/ProjectRootDocManager.mjs'
import ProjectDetailsHandler from '../../../../../app/src/Features/Project/ProjectDetailsHandler.mjs'
import { InvalidZipFileError } from '../../../../../app/src/Features/Uploads/ArchiveErrors.mjs'
import {
  canUseTypst,
  getTypstVersion,
} from '../../../../../app/src/Features/Compile/TypstAccess.mjs'
import { DEFAULTS } from '../TemplateGalleryDefaults.mjs'
import {
  itemStatsCol,
  itemsCol,
  uploadsCol,
} from '../persistence/Collections.mjs'
import TemplateFiles from '../publish/TemplateFiles.mjs'
import BlobStore from '../storage/BlobStore.mjs'
import { cachedSourceKey } from '../storage/BlobRefs.mjs'
import { scratchPath } from '../storage/Paths.mjs'
import { isValidToken } from '../util/GalleryUrls.mjs'
import TemplateSourceAcquisitionService from './TemplateSourceAcquisitionService.mjs'
import ImageMapper from './ImageMapper.mjs'
import { resolveStorageDir } from './tiers/TierSupport.mjs'
import { logInfo, logWarn } from '../observability/Log.mjs'

// "Open as Template": create a project on this instance from a gallery item,
// the way CE's TemplatesManager.createProjectFromV1Template does for v1
// templates (unique name from the template title, compiler from latexEngine,
// image from texImage, root doc from mainFile, never a brandVariationId).

// The source of a project can be rebuilt from mainText, so opening reads it
const OPEN_PROJECTION = Object.freeze({ thumbDataUri: 0, draft: 0 })
// The page before that only shows the title
const LOADER_PROJECTION = Object.freeze({
  ...OPEN_PROJECTION,
  mainText: 0,
  abstractHtml: 0,
})

function codedError(code, message) {
  const err = new Error(message)
  err.code = code
  return err
}

/**
 * Lookup an item that the requesting user may open. Only published items are
 * public; site admins (allowUnpublished) may open any state, and the owner of
 * a template published on this instance (viewerId) may open it in any state.
 *
 * @param {string} token
 * @param {{ allowUnpublished?: boolean, viewerId?: string }} [opts]
 * @returns {Promise<object|null>}
 */
export async function findOpenableItem(
  token,
  {
    allowUnpublished = false,
    viewerId = null,
    projection = LOADER_PROJECTION,
  } = {}
) {
  if (!token || typeof token !== 'string') return null
  const item = await findItemDoc(token, { allowUnpublished, projection })
  if (!item && isValidToken(token)) {
    return findUploadDoc(token, { allowUnpublished, viewerId, projection })
  }
  if (!item?.duplicateOf) return withOpenAction(item)
  // A tombstoned duplicate opens its canonical item (one hop)
  const col = await itemsCol()
  const canonical = await col.findOne(
    {
      token: item.duplicateOf,
      duplicateOf: null,
      ...(allowUnpublished ? {} : { state: 'published' }),
    },
    { projection }
  )
  return withOpenAction(canonical)
}

function withOpenAction(item) {
  if (item?.mirror?.hasOpenTemplate === false && !cachedSourceKey(item)) {
    return null
  }
  return item
}

async function findItemDoc(token, { allowUnpublished, projection }) {
  const col = await itemsCol()
  if (isValidToken(token)) {
    const filter = allowUnpublished ? { token } : { token, state: 'published' }
    return col.findOne(filter, { projection })
  }
  const baseFilter = { $or: [{ token }, { slug: token }, { objectID: token }] }
  const filter = allowUnpublished
    ? baseFilter
    : { $and: [baseFilter, { state: 'published' }] }
  return col.findOne(filter, { projection })
}

/**
 * Whether the token is a template published on this instance. Those open from
 * filestore, so they do not need the mirror's storage to be ready.
 */
export async function isLocalTemplate(token) {
  if (!isValidToken(token)) return false
  const col = await uploadsCol()
  return Boolean(await col.findOne({ token }, { projection: { _id: 1 } }))
}

async function findUploadDoc(
  token,
  { allowUnpublished, viewerId, projection }
) {
  const col = await uploadsCol()
  const doc = await col.findOne({ token }, { projection })
  if (!doc) return null
  if (
    doc.state === 'published' ||
    allowUnpublished ||
    (viewerId && String(doc.owner) === String(viewerId))
  ) {
    return doc
  }
  return null
}

function projectAttributes(item) {
  const { compiler } = ImageMapper.resolveCompiler(
    item.latexEngine || item.openParams?.latexEngine
  )
  const { imageName } = ImageMapper.resolveImage({
    texImage: item.texImage || item.openParams?.texImage,
  })
  const attributes = { compiler }
  if (imageName) attributes.imageName = imageName
  return attributes
}

async function setMainFile(projectId, mainFile) {
  if (!mainFile) return
  try {
    await ProjectRootDocManager.promises.setRootDocFromName(projectId, mainFile)
  } catch (err) {
    // the upload already picked a root doc automatically
    logWarn('set_root_doc_failed', { projectId, mainFile, err: err.message })
  }
}

async function recordOpen(item) {
  try {
    const col =
      item.origin === 'local' ? await uploadsCol() : await itemStatsCol()
    await col.updateOne(
      { _id: item._id },
      { $inc: { 'stats.opens': 1 }, $set: { 'stats.lastOpenedAt': new Date() } }
    )
  } catch (err) {
    logWarn('stats_increment_failed', { token: item.token, err: err.message })
  }
}

/**
 * @param {string} token - gallery item token ([a-z]{12})
 * @param {string} userId - owner of the new project
 * @param {{ storageDir?: string, allowUnpublished?: boolean, forceAcquire?: boolean }} [opts] - `cfg` is accepted and ignored (mirror-only settings are fixed defaults)
 * @returns {Promise<{ projectId: string, acquisitionTier: number, hasMissingDependencies: boolean }>}
 */
export async function openTemplate(token, userId, opts = {}) {
  if (!userId) throw new Error('userId is required to open a template')

  const item = await findOpenableItem(token, {
    allowUnpublished: opts.allowUnpublished,
    viewerId: userId,
    projection: OPEN_PROJECTION,
  })
  if (!item) throw codedError('item_not_found', `no openable item ${token}`)
  if (item.origin === 'local') return openLocalTemplate(item, userId)

  const storageDir = resolveStorageDir(DEFAULTS, opts.storageDir)

  const source = await TemplateSourceAcquisitionService.acquire(item, {
    storageDir,
    force: Boolean(opts.forceAcquire),
  })
  if (!source.acquired) {
    const errCode =
      source.transient || source.reason === 'upstream_busy'
        ? 'upstream_busy'
        : 'source_acquisition_failed'
    const err = codedError(errCode, `no source for ${token}`)
    err.reasons = source.reasons || [source.reason]
    throw err
  }
  const sourceItem = source.item || item

  const zipPath = scratchPath(storageDir, undefined, '.zip')
  await fsp.mkdir(Path.dirname(zipPath), { recursive: true, mode: 0o750 })
  try {
    try {
      await BlobStore.copyVerified(source.zipSha256, zipPath, storageDir)
    } catch (err) {
      throw codedError('bundle_unavailable', `source blob unusable: ${err.code || err.message}`)
    }

    const projectName = ProjectDetailsHandler.fixProjectName(
      sourceItem.title || sourceItem.templateName || sourceItem.slug || 'Template'
    )
    let project
    try {
      ;({ project } =
        await ProjectUploadManager.promises.createProjectFromZipArchiveWithName(
          userId,
          projectName,
          zipPath,
          projectAttributes(sourceItem)
        ))
    } catch (err) {
      if (err instanceof InvalidZipFileError) {
        throw codedError('bundle_invalid', `source zip rejected: ${err.message}`)
      }
      throw err
    }

    await setMainFile(
      project._id,
      source.mainFile || sourceItem.mainFile || sourceItem.openParams?.mainFile
    )
    await recordOpen(item)

    logInfo('template_opened', {
      token,
      userId: String(userId),
      projectId: String(project._id),
      tier: source.tier,
    })
    return {
      projectId: String(project._id),
      acquisitionTier: source.tier,
      hasMissingDependencies: Boolean(source.hasMissingDependencies),
    }
  } finally {
    await fsp.rm(zipPath, { force: true })
  }
}

// A template published on this instance: its zip comes from filestore, with
// the compiler, image and main file of the project it was published from.
async function openLocalTemplate(item, userId) {
  const attributes = projectAttributes({
    latexEngine: item.compiler,
    texImage: item.imageName,
  })
  if (item.compiler === 'typst') {
    // LaTeX cannot compile it, so there is no project to make without Typst
    if (!(await canUseTypst(userId))) {
      throw codedError('typst_unavailable', 'Typst is off for this user')
    }
    attributes.typstVersion = getTypstVersion(item)
  }
  const dir = await fsp.mkdtemp(Path.join(os.tmpdir(), 'tg-open-'))
  const zipPath = Path.join(dir, 'template.zip')
  try {
    try {
      await TemplateFiles.downloadTo(item._id, item.version, 'zip', zipPath)
    } catch (err) {
      throw codedError('bundle_unavailable', `template zip unavailable: ${err.message}`)
    }
    let project
    try {
      ;({ project } =
        await ProjectUploadManager.promises.createProjectFromZipArchiveWithName(
          userId,
          ProjectDetailsHandler.fixProjectName(item.title || 'Template'),
          zipPath,
          attributes
        ))
    } catch (err) {
      if (err instanceof InvalidZipFileError) {
        throw codedError('bundle_invalid', `template zip rejected: ${err.message}`)
      }
      throw err
    }
    await setMainFile(project._id, item.mainFile)
    await recordOpen(item)
    logInfo('template_opened', {
      token: item.token,
      userId: String(userId),
      projectId: String(project._id),
      tier: 'local',
    })
    return {
      projectId: String(project._id),
      acquisitionTier: 0,
      hasMissingDependencies: false,
    }
  } finally {
    await fsp.rm(dir, { recursive: true, force: true })
  }
}

export default {
  findOpenableItem,
  isLocalTemplate,
  openTemplate,
}
