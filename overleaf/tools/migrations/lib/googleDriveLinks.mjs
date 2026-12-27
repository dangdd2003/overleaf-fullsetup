// Converts Google Drive links of the old Drive engine (googleDriveProjectStates)
// into links of the shared file-sync engine (googleDriveProjectLinks, see
// services/web/modules/file-sync). No database access happens here, so the
// rules can be tested on their own.

// The Drive folder that holds the project folders (ModuleSettings folderName)
export const ROOT_FOLDER = 'Overleaf'

// Same key as the file-sync module uses to compare folder names
export function folderKey(folder) {
  return folder.toLowerCase().normalize()
}

export function normalizePath(filePath) {
  return String(filePath)
    .replace(/^[/\\]+/, '')
    .replace(/[/\\]+/g, '/')
}

// A document's base is the Overleaf revision and the Drive md5 at the last
// sync. Binary files have no reliable base in the old state (the stored hash
// is not the one the new engine compares), so they are left without one and
// the first sync compares their content.
export function documentBase(entry) {
  if (!entry || entry.entityType !== 'doc') return null
  if (!entry.entityId || !entry.driveFileId || !entry.md5Checksum) return null
  if (typeof entry.rev !== 'number' || !Number.isFinite(entry.rev)) return null
  return {
    localId: String(entry.entityId),
    localVersion: String(entry.rev),
    remoteId: String(entry.driveFileId),
    remoteVersion: String(entry.md5Checksum),
  }
}

/**
 * Per-path state for the new engine. A path without a base is left out, so the
 * first sync treats it as unknown: identical copies are adopted, a file on one
 * side only is copied to the other, and different copies keep both (a conflict
 * copy). Nothing is deleted for such a path.
 *
 * @param {Record<string, object>} [fileMap]
 * @returns {{ files: Array<[string, object]>, withoutBase: number }}
 */
export function convertFileMap(fileMap) {
  const files = []
  let withoutBase = 0
  for (const [rawPath, entry] of Object.entries(fileMap ?? {})) {
    const path = normalizePath(rawPath)
    const base = documentBase(entry)
    if (!path || !base) {
      withoutBase++
      continue
    }
    files.push([path, base])
  }
  return { files, withoutBase }
}

/**
 * @param {object} input
 * @param {object} input.state googleDriveProjectStates document
 * @param {object|null} input.project { _id, owner_ref, name }, null when missing
 * @param {object|null} input.credentials googleDriveUserCredentials document of the owner
 * @param {Date} input.now
 * @returns {{ skip: string } | { link: object, withoutBase: number }}
 */
export function convertDriveProjectState({ state, project, credentials, now }) {
  if (!project) return { skip: 'project_missing' }
  if (String(project.owner_ref) !== String(state.userId))
    return { skip: 'not_owner' }
  if (state.unlinked) return { skip: 'unlinked' }
  if (!state.driveFolderId) return { skip: 'no_folder' }
  if (!credentials?.googleUserId) return { skip: 'no_identity' }

  // The folder keeps the name it had in Drive. A project renamed since then is
  // renamed in Drive by the first sync, as the new engine does for every link.
  const projectName = state.folderName || project.name
  const folder = `${ROOT_FOLDER}/${projectName}`
  const { files, withoutBase } = convertFileMap(state.fileMap)

  const link = {
    _id: String(state.projectId ?? project._id),
    userId: String(state.userId),
    identity: String(credentials.googleUserId),
    folder,
    folderId: String(state.driveFolderId),
    folderKeys: [folderKey(folder)],
    projectName,
    // The root document is set when the project was first linked
    initialized: true,
    rootPending: false,
    // Folder state is not carried over: without it the first sync never removes a folder
    folders: [],
    // The new engine's remote checkpoint is not in the old state, so the first
    // sync lists the whole folder
    checkpoint: null,
    files,
    // No syncedFrom: the first sync reads every project file, as a first sync does
    due: now,
  }
  return { link, withoutBase }
}

/**
 * The account record the file-sync account check reads. The old state has no
 * changes cursor that the new engine can trust, so none is set and the first
 * check only records one. The links of the account are due at the same time,
 * so the first sync reads them in full.
 */
export function accountFor({ provider, userId, identity, now }) {
  return {
    _id: `${provider}:${userId}`,
    provider,
    userId: String(userId),
    identity: String(identity),
    due: now,
  }
}
