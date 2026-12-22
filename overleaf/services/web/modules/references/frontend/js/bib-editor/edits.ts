import { BibtexFieldValue } from '@shared/bibtex/bibtex-field-value.mts'
import type { BibEntryItem, Range } from './bib-entries'
import { entryFields } from './bib-entries'

export type Change = { from: number; to: number; insert: string }

export type EntryValue = {
  type: string
  key: string
  fields: Record<string, string>
}

/** Upstream's editable text writes a macro as #name#, and ## for a '#'. */
const toSource = (value: string) =>
  BibtexFieldValue.fromEditableString(value).toString()

export function serializeEntry({ type, key, fields }: EntryValue): string {
  const lines = Object.entries(fields)
    .filter(([, value]) => value.trim() !== '')
    .map(([name, value]) => `  ${name} = ${toSource(value)},\n`)
  return `@${type}{${key},\n${lines.join('')}}\n`
}

/** Appends entries after the last line of the document. */
export function appendEntriesChange(text: string, entries: EntryValue[]) {
  if (entries.length === 0) return null
  const separator = text === '' ? '' : text.endsWith('\n') ? '\n' : '\n\n'
  return {
    from: text.length,
    to: text.length,
    insert: separator + entries.map(serializeEntry).join('\n'),
  }
}

/** Removes the entry and the line break that ends it. */
export function deleteEntryChange(text: string, item: BibEntryItem): Change {
  let to = item.to
  if (text[to] === '\r') to++
  if (text[to] === '\n') to++
  return { from: item.from, to, insert: '' }
}

/**
 * The field's line when it stands alone, else only the field and its comma,
 * so the other fields keep their formatting.
 */
function removeFieldRange(text: string, { from, to }: Range): Range {
  let end = to
  while (text[end] === ' ' || text[end] === '\t') end++
  if (text[end] === ',') end++
  const lineStart = text.lastIndexOf('\n', from - 1) + 1
  const lineEnd = text.indexOf('\n', end)
  const before = text.slice(lineStart, from)
  const after = text.slice(end, lineEnd === -1 ? text.length : lineEnd)
  if (before.trim() === '' && after.trim() === '' && lineEnd !== -1) {
    return { from: lineStart, to: lineEnd + 1 }
  }
  return { from, to: end }
}

/**
 * The smallest set of changes that turns an entry into `next`. Fields not
 * named in `next` are kept only if they are unchanged, so comments, @string
 * macros and the formatting of every other field stay as they are.
 */
export function updateEntryChanges(
  text: string,
  item: BibEntryItem,
  next: EntryValue
): Change[] {
  const changes: Change[] = []
  const current = entryFields(item.entry)

  if (next.type !== item.entry.type && item.typeRange) {
    changes.push({ ...item.typeRange, insert: next.type })
  }
  if (next.key !== item.entry.key && item.keyRange) {
    changes.push({ ...item.keyRange, insert: next.key })
  }

  const removed = new Set<string>()
  const inserts: string[] = []
  const names = new Set([...Object.keys(current), ...Object.keys(next.fields)])
  for (const name of names) {
    const value = next.fields[name] ?? ''
    const range = item.fieldRanges.get(name)
    if (value.trim() === '') {
      if (range) {
        removed.add(name)
        const { from, to } = removeFieldRange(text, range.field)
        changes.push({ from, to, insert: '' })
      }
    } else if (!range) {
      inserts.push(`,\n  ${name} = ${toSource(value)}`)
    } else if (current[name] !== value) {
      changes.push({ ...range.value, insert: toSource(value) })
    }
  }

  if (inserts.length > 0) {
    // After the last field that survives, so no insertion touches a removal
    let anchor = item.keyRange?.to ?? item.to
    for (const [name, range] of item.fieldRanges) {
      if (!removed.has(name) && range.field.to > anchor) {
        anchor = range.field.to
      }
    }
    changes.push({ from: anchor, to: anchor, insert: inserts.join('') })
  }
  return changes
}
