// Count the filtered list before clamping: the last page can disappear after
// a request changes status while an admin is viewing it.
export function creditListPage({ page, limit }, total, defaultLimit = 20) {
  const positiveInteger = (value, fallback) => {
    const n = Number(value)
    return Number.isSafeInteger(n) && n > 0 ? n : fallback
  }
  const size = Math.min(100, positiveInteger(limit, defaultLimit))
  const last = Math.max(1, Math.ceil(total / size))
  return { page: Math.min(positiveInteger(page, 1), last), limit: size, total }
}
