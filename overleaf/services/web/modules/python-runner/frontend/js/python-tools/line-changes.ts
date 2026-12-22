import { diffLines } from 'diff'

// Keep blank lines with the preceding line: Ruff often adds a second blank
// line between functions. Don't let that shift every subsequent pair.
const lines = (code: string) => code.match(/[^\n]*\n+|[^\n]+$/g) ?? []

export function lineChanges(before: string, after: string) {
  const changes: { from: number; to: number; insert: string }[] = []
  let pos = 0

  // Keep the unchanged ends of each line out of the replacement. CodeMirror
  // can then map positions in those spans, including review comments.
  function replace(oldText: string, newText: string) {
    let start = 0
    let end = oldText.length
    let newEnd = newText.length
    while (start < end && oldText[start] === newText[start]) start++
    while (
      end > start &&
      newEnd > start &&
      oldText[end - 1] === newText[newEnd - 1]
    ) {
      end--
      newEnd--
    }
    if (start !== end || start !== newEnd) {
      changes.push({
        from: pos + start,
        to: pos + end,
        insert: newText.slice(start, newEnd),
      })
    }
    pos += oldText.length
  }

  function pairLines(removed: string, added: string) {
    const a = lines(removed)
    const b = lines(added)
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
      const oldLine = a[i] ?? ''
      const newLine = b[i] ?? ''
      const oldText = oldLine.replace(/\n+$/, '')
      const newText = newLine.replace(/\n+$/, '')
      replace(oldText, newText)
      replace(oldLine.slice(oldText.length), newLine.slice(newText.length))
    }
  }

  // Bound the search for matching lines when nearly every line was edited.
  const hunks = diffLines(before, after, { maxEditLength: 256 })
  if (!hunks) {
    pairLines(before, after)
    return changes
  }
  for (let i = 0; i < hunks.length; i++) {
    const { added, removed, value } = hunks[i]
    if (removed) pairLines(value, hunks[i + 1]?.added ? hunks[++i].value : '')
    else if (added) replace('', value)
    else pos += value.length
  }
  return changes
}
