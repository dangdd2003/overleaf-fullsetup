// Match Mongo's dotted $inc paths for per-cycle usage counters.
export function increment(doc, fields = {}) {
  for (const [path, value] of Object.entries(fields)) {
    const keys = path.split('.')
    const key = keys.pop()
    let parent = doc
    for (const part of keys) {
      parent[part] ??= {}
      parent = parent[part]
    }
    parent[key] = (parent[key] ?? 0) + value
  }
}
