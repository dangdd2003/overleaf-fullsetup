import {
  CitationKey,
  Entry,
  EntryType,
  Field,
  FieldName,
  Value,
} from '@/features/source-editor/lezer-bibtex/bibtex.terms.mjs'
import { parser as lezerParser } from '@/features/source-editor/lezer-bibtex/bibtex.mjs'
import { BibtexEntryAccumulator } from '@/features/bibtex/bibtex-parser'
import { PositionedBibtexEntry } from '@/features/bibtex/positioned-bibtex-entry'
import type { BibtexEntry } from '@shared/bibtex/bibtex-entry.mts'

export type Range = { from: number; to: number }

export type FieldRange = {
  field: Range
  value: Range
}

/**
 * One entry of the .bib document with the source ranges that minimal edits
 * need. Unlike parseBibtex, duplicate keys are kept so they can be reported.
 */
export type BibEntryItem = PositionedBibtexEntry & {
  typeRange: Range | null
  keyRange: Range | null
  fieldRanges: Map<string, FieldRange>
  lastFieldEnd: number | null
}

type Pending = {
  from: number
  to: number
  typeRange: Range | null
  keyRange: Range | null
  fieldRanges: Map<string, FieldRange>
  lastFieldEnd: number | null
}

/** Entries in document order. Each entry's `id` is unique: key#occurrence. */
export function parseBibEntries(text: string): BibEntryItem[] {
  const tree = lezerParser.parse(text)
  const getText = (from: number, to: number) => text.slice(from, to)
  const items: BibEntryItem[] = []
  const occurrences = new Map<string, number>()
  const accumulator = new BibtexEntryAccumulator()
  let pending: Pending | null = null
  let field: { name: string | null; field: Range; value: Range | null } | null =
    null

  tree.iterate({
    enter(node) {
      if (node.type.is(Entry)) {
        accumulator.reset()
        pending = {
          from: node.from,
          to: node.to,
          typeRange: null,
          keyRange: null,
          fieldRanges: new Map(),
          lastFieldEnd: null,
        }
        return true
      }
      if (!pending) return true
      if (node.type.is(EntryType)) {
        pending.typeRange = { from: node.from, to: node.to }
      } else if (node.type.is(CitationKey)) {
        pending.keyRange = { from: node.from, to: node.to }
      } else if (node.type.is(Field)) {
        field = { name: null, field: { from: node.from, to: node.to }, value: null }
      } else if (node.type.is(FieldName) && field) {
        field.name = getText(node.from, node.to).toLowerCase()
      } else if (node.type.is(Value) && field) {
        field.value = { from: node.from, to: node.to }
      }
      return accumulator.enter(node, getText)
    },
    leave(node) {
      if (!pending) return
      if (node.type.is(Entry)) {
        const entry = accumulator.build()
        if (entry) {
          const occurrence = occurrences.get(entry.key) ?? 0
          occurrences.set(entry.key, occurrence + 1)
          entry.occurrenceIndex = occurrence
          items.push(
            Object.assign(new PositionedBibtexEntry(), {
              entry,
              from: pending.from,
              to: pending.to,
              line: 0,
              toLine: 0,
              typeRange: pending.typeRange,
              keyRange: pending.keyRange,
              fieldRanges: pending.fieldRanges,
              lastFieldEnd: pending.lastFieldEnd,
            })
          )
        }
        pending = null
        return
      }
      if (node.type.is(Field) && field) {
        if (field.name != null && field.value != null) {
          pending.fieldRanges.set(field.name, {
            field: field.field,
            value: field.value,
          })
        }
        pending.lastFieldEnd = field.field.to
        field = null
      }
      accumulator.leave(node)
    },
  })
  return items
}

/** Field values as editable BibTeX content, without outer delimiters. */
export function entryFields(entry: BibtexEntry): Record<string, string> {
  return Object.fromEntries(
    entry
      .getFieldsArray()
      .map(({ key, value }) => [key, value.toEditableString()])
  )
}
