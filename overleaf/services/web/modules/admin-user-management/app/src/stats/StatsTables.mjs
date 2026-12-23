// The lists inside the stored numbers. They are short (TOP_LIMIT rows at most),
// so a page of one is cut out of its stored document, without another query.

const FIRST_PAGE = 10
const MAX_PAGE = 100

const isObject = value =>
  value !== null &&
  typeof value === 'object' &&
  !Array.isArray(value) &&
  !(value instanceof Date)

const isList = value => Array.isArray(value) && value.every(isObject)

/** The rows of a part, or of a field of it; null when there are none */
export function listIn(value, field) {
  const list =
    field === undefined
      ? value
      : isObject(value) && Object.hasOwn(value, field)
        ? value[field]
        : null
  return isList(list) ? list : null
}

const collator = new Intl.Collator('en', { sensitivity: 'base', numeric: true })

function compare(a, b) {
  if (typeof a === 'string' && typeof b === 'string') {
    return collator.compare(a, b)
  }
  return a < b ? -1 : a > b ? 1 : 0
}

// Rows without a value stay at the end in both directions
function sortRows(rows, key, order) {
  const direction = order === 'asc' ? 1 : -1
  return rows.toSorted((a, b) => {
    const missing = (a[key] == null ? 1 : 0) - (b[key] == null ? 1 : 0)
    if (missing !== 0 || a[key] == null) return missing
    return direction * compare(a[key], b[key])
  })
}

const text = value => (typeof value === 'string' ? value : '')

/**
 * @param {Array<Record<string, any>>} rows
 * @param {Record<string, any>} query as it came with the request
 */
export function toPage(rows, query = {}) {
  const term = text(query.search).trim().slice(0, 100).toLowerCase()
  let found = term
    ? rows.filter(row =>
        Object.values(row).some(value =>
          text(value).toLowerCase().includes(term)
        )
      )
    : rows

  const sortBy = text(query.sortBy)
  if (rows.some(row => Object.hasOwn(row, sortBy))) {
    found = sortRows(found, sortBy, query.sortOrder)
  }

  const limit = Math.min(
    MAX_PAGE,
    Math.max(1, Number.parseInt(query.limit, 10) || FIRST_PAGE)
  )
  const total = found.length
  const page = Math.min(
    Math.max(1, Number.parseInt(query.page, 10) || 1),
    Math.max(1, Math.ceil(total / limit))
  )
  return {
    rows: found.slice((page - 1) * limit, page * limit),
    total,
    page,
  }
}

/** A stored value with only the first page of each of its lists */
export function firstPages(value) {
  if (isList(value)) return toPage(value)
  if (!isObject(value)) return value
  return Object.fromEntries(
    Object.entries(value).map(([field, item]) => [
      field,
      isList(item) ? toPage(item) : item,
    ])
  )
}
