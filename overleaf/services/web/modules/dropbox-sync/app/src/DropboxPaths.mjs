// Dropbox does not document forbidden characters or name length. Invalid names
// come back as disallowed_name or malformed_path, which the sync core skips per file.

/**
 * Finds Overleaf names that differ only in case. Dropbox cannot hold both, so
 * each such file gets a warning instead of silently overwriting the other.
 *
 * @param {string[]} names
 * @returns {Set<string>} names that collide with another name
 */
export function findCaseCollisions(names) {
  const groups = new Map()
  for (const name of names) {
    const key = name.toLowerCase()
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(name)
  }
  const colliding = new Set()
  for (const group of groups.values()) {
    if (group.length > 1) for (const name of group) colliding.add(name)
  }
  return colliding
}
