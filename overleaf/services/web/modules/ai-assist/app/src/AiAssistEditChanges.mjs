// Splits one proposed edit into the separate changes the user accepts or
// rejects in the editor, and puts back together the ones that were accepted.

// Above this many line pairs the region is one change: comparing it line by
// line costs more than the finer choice is worth.
const MAX_COMPARED_PAIRS = 4_000_000

/** Longest common subsequence of two line lists, as matched index pairs. */
function commonLines(a, b) {
  const width = b.length + 1
  const lengths = new Uint32Array((a.length + 1) * width)
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      lengths[i * width + j] =
        a[i] === b[j]
          ? lengths[(i + 1) * width + j + 1] + 1
          : Math.max(lengths[(i + 1) * width + j], lengths[i * width + j + 1])
    }
  }
  const pairs = []
  let i = 0
  let j = 0
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      pairs.push([i++, j++])
    } else if (lengths[(i + 1) * width + j] >= lengths[i * width + j + 1]) {
      i++
    } else {
      j++
    }
  }
  return pairs
}

/**
 * The changes between two versions of a document, in whole lines and document
 * order, at least one unchanged line apart. The same input always gives the
 * same ids, so a decision can name them.
 *
 * `startLine` is the 1-based line of `oldLines[0]` in the old text. For a pure
 * insertion `oldLines` is empty and the new lines go before `startLine`.
 *
 * @param {string[]} before
 * @param {string[]} after
 * @returns {Array<{ id: string, startLine: number, oldLines: string[], newLines: string[] }>}
 */
export function splitChanges(before, after) {
  let start = 0
  const shortest = Math.min(before.length, after.length)
  while (start < shortest && before[start] === after[start]) start++
  let tail = 0
  while (
    tail < shortest - start &&
    before[before.length - 1 - tail] === after[after.length - 1 - tail]
  ) {
    tail++
  }
  const a = before.slice(start, before.length - tail)
  const b = after.slice(start, after.length - tail)
  if (!a.length && !b.length) return []

  const pairs = a.length * b.length <= MAX_COMPARED_PAIRS ? commonLines(a, b) : []
  const changes = []
  let i = 0
  let j = 0
  for (const [nextI, nextJ] of [...pairs, [a.length, b.length]]) {
    if (nextI > i || nextJ > j) {
      changes.push({
        id: `c${changes.length + 1}`,
        startLine: start + i + 1,
        oldLines: a.slice(i, nextI),
        newLines: b.slice(j, nextJ),
      })
    }
    i = nextI + 1
    j = nextJ + 1
  }
  return changes
}

/** The old text with only the accepted changes made. */
export function applyChanges(before, changes, acceptedIds) {
  const accepted = new Set(acceptedIds)
  const lines = []
  let from = 0
  for (const change of changes) {
    if (!accepted.has(change.id)) continue
    lines.push(...before.slice(from, change.startLine - 1), ...change.newLines)
    from = change.startLine - 1 + change.oldLines.length
  }
  return lines.concat(before.slice(from))
}

/** Whether a decision names a real, non-empty part of the pending changes. */
export function isAcceptedSubset(acceptedIds, changes) {
  if (!Array.isArray(acceptedIds) || !Array.isArray(changes)) return false
  const known = new Set(changes.map(change => change.id))
  return (
    acceptedIds.length > 0 &&
    new Set(acceptedIds).size === acceptedIds.length &&
    acceptedIds.every(id => known.has(id))
  )
}

/** The user's change-by-change decisions, in words for the model. */
export function decisionsNotice(accepted, rejected) {
  if (!rejected.length) return `The user accepted all ${accepted.length} changes.`
  const list = rejected.map(({ startLine, newText }) => {
    if (!newText) return `- at old line ${startLine}, to delete text`
    const first = newText.split('\n').find(line => line.trim()) ?? ''
    return `- at old line ${startLine}, to write: ${first.trim().slice(0, 120)}`
  })
  return [
    `The user accepted ${accepted.length} of ${accepted.length + rejected.length} changes, and only those were saved. They rejected the ones below. Do not propose these again unless the user asks:`,
    ...list,
  ].join('\n')
}
