import type { EditorView } from '@codemirror/view'

export type TextRange = { from: number; to: number }

export function overlaps(ranges: readonly TextRange[], { from, to }: TextRange): boolean {
  return ranges.some(range => from < range.to && to > range.from)
}

/**
 * The text the author can see, without what is folded; [] while the editor
 * is hidden. `view.visibleRanges` alone is more: the editor also draws about
 * 1000 pixels above and below the screen. Measured by character, not by line:
 * a paragraph is often one long line, only partly on screen.
 */
export function onScreenRanges(view: EditorView): TextRange[] {
  const { top, bottom } = view.scrollDOM.getBoundingClientRect()
  if (bottom - top < 2) return []
  const { left, right } = view.contentDOM.getBoundingClientRect()
  const start = view.posAtCoords({ x: left, y: top + 1 }, false)
  const end = view.posAtCoords({ x: right, y: bottom - 1 }, false)
  return view.visibleRanges
    .map(({ from, to }) => ({ from: Math.max(from, start), to: Math.min(to, end) }))
    .filter(({ from, to }) => from < to)
}
