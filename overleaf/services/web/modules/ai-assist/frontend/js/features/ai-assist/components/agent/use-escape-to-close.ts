import { RefObject, useEffect, useRef } from 'react'

/**
 * Esc closes a popover wherever the focus is. Captured first, so the same key
 * press does not also clear the composer or stop the run.
 */
export function useEscapeToClose(
  show: boolean,
  onClose: () => void,
  boxRef: RefObject<HTMLElement | null>,
  targetRef: RefObject<HTMLElement | null>
) {
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose

  useEffect(() => {
    if (!show) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing) return
      event.preventDefault()
      event.stopPropagation()
      onCloseRef.current()
      // The anchor gets the focus back only from the popover itself, not from
      // someone typing elsewhere
      const active = document.activeElement
      if (active === document.body || boxRef.current?.contains(active)) {
        targetRef.current?.focus()
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [show, boxRef, targetRef])
}
