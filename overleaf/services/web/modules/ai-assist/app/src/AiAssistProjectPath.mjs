// Keep project paths identical for file tools and checkpoint storage/restoration.
// Returns the project-relative path, '' for no path, or null when the path
// reaches outside the project: a parent segment (also when percent-encoded), a
// home-directory segment, or a NUL byte. Leading slashes are dropped, so "/a.tex"
// names the same project file as "a.tex"; the path never leaves the project.
export function normalizeProjectPath(filePath) {
  if (typeof filePath !== 'string') return ''
  if (filePath.includes('\0')) return null
  const cleaned = filePath.trim().replace(/\\/g, '/').replace(/^\/+/, '')
  if (!cleaned) return ''
  // %2e%2e/ is ../ to anyone who decodes it; a name that does not decode is kept as is
  let decoded = cleaned
  try {
    decoded = decodeURIComponent(cleaned)
  } catch {
    // malformed escapes are literal file-name characters
  }
  if (decoded.includes('\0') || decoded.replace(/\\/g, '/').split('/').includes('..')) {
    return null
  }
  const resolved = []
  for (const segment of cleaned.split('/').filter(Boolean)) {
    if (segment === '.') continue
    if (segment === '..') return null
    if (segment === '~' && resolved.length === 0) return null
    resolved.push(segment)
  }
  return resolved.join('/')
}

/**
 * The path as core's calls that create a file need it. They take the folder of
 * a path with no slash for one named ".", and refuse that name.
 */
export const fromRoot = path => `/${path.replace(/^\/+/, '')}`
