// Files that are never synced, for every provider: OS noise, version control
// metadata and LaTeX build output.

const IGNORED_EXTENSIONS_REGEX =
  /\.(aux|log|toc|out|synctex\.gz|fls|fdb_latexmk|bbl|blg|nav|snm|vrb|dvi|ps|lof|lot)$/i

const OS_NOISE_FILES = new Set(['.ds_store', 'thumbs.db', 'desktop.ini', '.git'])

/**
 * @param {string} filePath project-relative path
 * @returns {boolean}
 */
export function isIgnoredFile(filePath) {
  if (!filePath || typeof filePath !== 'string') return true
  const cleanPath = filePath.trim()
  if (!cleanPath) return true
  for (const segment of cleanPath.split(/[/\\]/)) {
    const segLower = segment.toLowerCase()
    if (OS_NOISE_FILES.has(segLower) || segLower.startsWith('.git')) return true
  }
  return IGNORED_EXTENSIONS_REGEX.test(cleanPath)
}
