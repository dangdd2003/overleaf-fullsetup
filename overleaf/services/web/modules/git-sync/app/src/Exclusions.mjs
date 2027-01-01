// app/src/Exclusions.mjs
import path from 'node:path'
import Settings from '@overleaf/settings'
import SafePath from '../../../../app/src/Features/Project/SafePath.mjs'

export const MAX_SYNC_FILE_SIZE = 50 * 1024 * 1024

const DEFAULT_TEXT_EXTENSIONS = [
  'tex', 'latex', 'sty', 'cls', 'bst', 'bib', 'bibtex', 'txt', 'tikz',
  'mtx', 'rtex', 'md', 'asy', 'dtx', 'ins', 'csv',
]
const KNOWN_TEXT_BASENAMES = [
  'makefile', 'dockerfile', 'licence', 'license', 'readme', '.gitignore',
  '.latexmkrc', 'latexmkrc',
]

export function classifyText(relPath) {
  const base = path.basename(relPath).toLowerCase()
  const ext = path.extname(relPath).slice(1).toLowerCase()
  return (
    DEFAULT_TEXT_EXTENSIONS.includes(ext) ||
    // in Settings only when the server has Typst
    (ext === 'typ' && Boolean(Settings.textExtensions?.includes('typ'))) ||
    KNOWN_TEXT_BASENAMES.includes(base) ||
    (!ext && !base.includes('.'))
  )
}

// Files that make a git server run jobs. A collaborator can add files to the
// project, and the sync pushes with the owner's token, so they never sync.
const CI_FOLDERS = ['.github/workflows/', '.gitea/workflows/', '.forgejo/workflows/', '.woodpecker/']
const CI_FILES = ['.gitlab-ci.yml', '.woodpecker.yml', '.woodpecker.yaml', '.drone.yml']

export function isExcludedSyncPath(relPath) {
  const normalized = relPath.replace(/\\/g, '/')
  const segments = normalized.split('/')
  return (
    segments.includes('.git') ||
    segments.includes('.overleaf') ||
    CI_FILES.includes(normalized) ||
    CI_FOLDERS.some(folder => normalized.startsWith(folder))
  )
}

// Names Overleaf would refuse to store. Such a path can never be synced into
// the project, so it is treated like any other skipped path: left in the repo
// and never deleted from it.
export function overleafRejects(relPath) {
  const segments = relPath.split('/')
  if (!segments.every(segment => SafePath.isCleanFilename(segment))) return true
  if (!SafePath.isAllowedLength(relPath)) return true
  return segments.length === 1 && SafePath.isBlockedFilename(relPath)
}

// codePrefix names the warning codes, e.g. 'github' gives 'github_symlink_error'
export function classifySyncEntry(
  relPath,
  { sizeBytes, symlinkTarget, isSymlink, codePrefix = 'sync' } = {}
) {
  const normalized = relPath.replace(/\\/g, '/')
  const segments = normalized.split('/')
  if (segments.includes('.git')) {
    return { verdict: 'skip', code: `${codePrefix}_git_folder_error` }
  }
  if (isExcludedSyncPath(normalized)) {
    return { verdict: 'skip', code: `${codePrefix}_workflow_files_error` }
  }
  if (isSymlink || symlinkTarget) {
    return { verdict: 'skip', code: `${codePrefix}_symlink_error` }
  }
  if (sizeBytes != null && sizeBytes > MAX_SYNC_FILE_SIZE) {
    return { verdict: 'skip', code: `${codePrefix}_large_files_error` }
  }
  if (overleafRejects(normalized)) {
    return { verdict: 'skip', code: `${codePrefix}_invalid_name_error` }
  }
  return { verdict: 'sync' }
}

export default {
  MAX_SYNC_FILE_SIZE,
  classifyText,
  isExcludedSyncPath,
  classifySyncEntry,
}
