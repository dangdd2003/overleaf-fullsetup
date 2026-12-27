import logger from '@overleaf/logger'
import ProjectCreationHandler from '../../../../app/src/Features/Project/ProjectCreationHandler.mjs'
import ProjectDetailsHandler from '../../../../app/src/Features/Project/ProjectDetailsHandler.mjs'
import ProjectDeleter from '../../../../app/src/Features/Project/ProjectDeleter.mjs'
import ProjectGetter from '../../../../app/src/Features/Project/ProjectGetter.mjs'

const MAX_FOLDER_NUMBER = 100
const MAX_SEGMENT_BYTES = 255

// The project name without what Windows or a provider refuses. Letters of every
// script are kept; Dropbox may refuse emoji, so those outside the BMP are not.
export function folderName(name, projectId, number) {
  const suffix = number ? ` ${number}` : ''
  let title = String(name ?? '')
    .normalize()
    .replace(/(?![\p{L}\p{M}\p{N}])[\u{10000}-\u{10ffff}][\u200d\ufe0f]*/gu, ' ')
    .replace(/[\\/:*?"<>|\p{Cc}\p{Cs}]/gu, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[ .]+/, '')
    .replace(/^(con|prn|aux|nul|com\d|lpt\d)(?=\.|\s*$)/i, '$1_')
  while (Buffer.byteLength(title + suffix) > MAX_SEGMENT_BYTES) {
    title = title.replace(/.$/u, '')
  }
  return (title.replace(/[ .]+$/, '') || `Overleaf-${projectId}`) + suffix
}

// Providers can treat names that differ only in case as the same folder
export const folderKey = folder => folder.toLowerCase().normalize()

export const folderPathOf = (root, name) => (root ? `${root}/${name}` : name)

/**
 * Offers the project name, then the name with a number, until claim() accepts
 * one. The unique index on folderKeys refuses a folder of another project,
 * also when both ask at the same moment.
 */
export async function claimFolder({ root, name, projectId, claim }) {
  for (let number = 0; number <= MAX_FOLDER_NUMBER; number++) {
    const title = folderName(name, projectId, number)
    try {
      if (await claim(folderPathOf(root, title))) return
    } catch (err) {
      if (err.code !== 11000) throw err
    }
  }
  throw Object.assign(new Error('folder_taken'), { code: 'folder_taken', status: 409 })
}

/**
 * Moves the folder to row.nextFolder, which was saved first: a run that stops
 * halfway is resumed by the next one.
 */
export async function moveToNextFolder({ cloud, row, save, resume, provider }) {
  let result
  try {
    result = await cloud.moveFolder(row.nextFolder, { resume })
  } catch (err) {
    // A provider can refuse a folder that is too large or locked. The files
    // then keep syncing in the old folder, and the next sync tries again.
    const refused =
      err.status >= 400 && err.status < 500 && ![401, 408, 429].includes(err.status)
    if (!refused || (await cloud.folderMissing?.())) throw err
    logger.warn({ err, provider, projectId: row._id }, 'cloud folder could not be renamed')
    result = { status: 'refused' }
  }
  const { status, versions = [] } = result
  const patch = { nextFolder: null, folderKeys: [folderKey(row.folder)] }
  if (status === 'moved' || status === 'adopted') {
    patch.folder = row.nextFolder
    patch.folderKeys = [folderKey(row.nextFolder)]
  }
  if (status === 'moved') {
    const moved = new Map(versions.map(([remoteId, from, to]) => [remoteId, { from, to }]))
    patch.files = (row.files || []).map(([p, file]) => {
      const version = moved.get(file.remoteId)
      return [p, version && version.from === file.remoteVersion ? { ...file, remoteVersion: version.to } : file]
    })
    patch.checkpoint = (await cloud.checkpoint?.()) ?? null
  } else if (status === 'adopted' || (resume && ['taken', 'refused'].includes(status))) {
    // It is not certain that this folder is the one synced before. Without a
    // base, a file it lacks is uploaded again instead of deleted here.
    Object.assign(patch, { files: [], folders: [], checkpoint: null })
  }
  await save(patch)
  return status
}

/**
 * Creates the blank project for a cloud folder and links it. The link row is
 * the claim: when two processes create one for the same folder, the one whose
 * row is refused deletes its blank project and uses the other's. A link whose
 * project was deleted is dropped first, so it does not block the folder.
 *
 * @returns {Promise<string>} the project id linked to the folder
 */
export async function createProjectFromFolder({ root, links, identity, userId, provider, folder }) {
  const folderId = String(folder.id)
  const folderPath = folderPathOf(root, folder.name)
  const existing = await links.findOne({ identity, $or: [{ folderId }, { folderKeys: folderKey(folderPath) }] })
  if (existing) {
    if (await ProjectGetter.promises.getProject(String(existing._id), { _id: 1 })) {
      if (existing.folderId === folderId) return String(existing._id)
      throw Object.assign(new Error('folder_taken'), { code: 'folder_taken', status: 409 })
    }
    await links.deleteOne({ _id: existing._id })
  }
  // The cloud name is cleaned for Overleaf. Duplicate names get a number.
  const title = await ProjectDetailsHandler.promises.generateUniqueName(
    userId,
    ProjectDetailsHandler.fixProjectName(folder.name)
  )
  // The link row below is the link, so the project is not linked a second time
  const project = await ProjectCreationHandler.promises.createBlankProject(userId, title, {}, { skipCloudLink: true })
  const projectId = String(project._id)
  try {
    await links.insertOne({
      _id: projectId,
      userId: String(userId),
      identity,
      folder: folderPath,
      folderId,
      folderKeys: [folderKey(folderPath)],
      projectName: title,
      rootPending: true,
      due: new Date(),
    })
  } catch (err) {
    await ProjectDeleter.promises.deleteProject(projectId).catch(deleteErr => {
      logger.warn({ err: deleteErr, projectId, provider }, 'could not discard a duplicate project')
    })
    const winner = await links.findOne({ identity, folderId })
    if (!winner) throw err
    return String(winner._id)
  }
  return projectId
}
