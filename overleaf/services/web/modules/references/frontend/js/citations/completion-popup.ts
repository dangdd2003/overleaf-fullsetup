import { getCompletionTooltip } from '@codemirror/autocomplete'
import {
  type EditorView,
  getTooltip,
  type Rect,
  repositionTooltips,
  type TooltipView,
} from '@codemirror/view'

/** The element of the open completion popup, if any. */
export function completionPopup(view: EditorView) {
  const tooltip = getCompletionTooltip(view.state)
  return (tooltip && getTooltip(view, tooltip)?.dom) ?? null
}

/**
 * Places a tooltip of its own against the completion popup, which stays as it
 * is: below it, or above it where there is no room. Without a popup it is
 * placed at the text. It has to come after the popup, so with a low precedence.
 */
export function attachedToPopup(
  view: EditorView
): Pick<TooltipView, 'getCoords' | 'offset' | 'overlap' | 'positioned'> {
  let placedAt: number[] = []

  const popupEdges = () => {
    const rect = completionPopup(view)?.getBoundingClientRect()
    // It is far outside until it has a place, and empty while it is hidden
    return rect && rect.bottom > 0 ? [rect.left, rect.top, rect.bottom] : []
  }

  return {
    overlap: true,
    offset: { x: 0, y: 2 },
    getCoords(pos) {
      const line = view.coordsAtPos(pos) as Rect
      placedAt = popupEdges()
      if (!line || placedAt.length === 0) return line
      const [left, top, bottom] = placedAt
      // With the line, so that text being typed is never covered
      return {
        left,
        right: left,
        top: Math.min(top, line.top),
        bottom: Math.max(bottom, line.bottom),
      }
    },
    positioned() {
      // The popup was placed just before this, maybe somewhere else
      if (popupEdges().some((edge, i) => edge !== placedAt[i])) {
        repositionTooltips(view)
      }
    },
  }
}
