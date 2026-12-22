import { type CitationHit, idOf } from './types'

/** Selection of the reference picker: entries in the order they were picked. */
export type PickerSelection = CitationHit[]

export function toggleSelection(
  selection: PickerSelection,
  hit: CitationHit
): PickerSelection {
  return selection.some(item => idOf(item) === idOf(hit))
    ? selection.filter(item => idOf(item) !== idOf(hit))
    : [...selection, hit]
}

export function removeSelection(
  selection: PickerSelection,
  removed: CitationHit
): PickerSelection {
  return selection.filter(item => idOf(item) !== idOf(removed))
}

/** Moves the active row by one, stopping at the ends of the list. */
export function moveActive(index: number, delta: number, length: number) {
  if (length === 0) return -1
  return Math.min(length - 1, Math.max(0, index + delta))
}
