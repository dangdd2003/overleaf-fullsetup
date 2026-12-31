import {
  FocusEvent,
  KeyboardEvent,
  RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
} from 'react'
import { useStickToBottom } from '../../hooks/use-stick-to-bottom'

/** How a result window of the generators and TeXGPT behaves, as the Writing tools panel does. */

/** Where Enter has a meaning of its own. A chosen option has none left. */
const OWN_ENTER =
  'textarea, input, select, summary, a[href], button:not([role="radio"][aria-checked="true"])'

/** Enter, or Ctrl/Cmd+Enter from anywhere, for the button marked ↵. */
export function runsMainAction(event: KeyboardEvent): boolean {
  if (event.key !== 'Enter' || event.nativeEvent.isComposing) return false
  if (event.metaKey || event.ctrlKey) return true
  return !event.shiftKey && !(event.target as Element).closest(OWN_ENTER)
}

/**
 * The window takes the focus when its result opens, unless the author is in
 * the editor or writing a prompt, and takes it back from a button that is
 * removed or disabled. `phase` is null while there is no result. Returns the
 * window's `onFocus`.
 */
export function useResultFocus(ref: RefObject<HTMLElement>, phase: string | null) {
  const focused = useRef<Element | null>(null)

  useEffect(() => {
    const node = ref.current
    if (!node || phase !== 'ready') return
    const active = document.activeElement
    const writing = active instanceof HTMLTextAreaElement && active.value !== ''
    if (!active || active === document.body || (node.contains(active) && !writing)) {
      node.focus({ preventScroll: true })
    }
  }, [ref, phase])

  useLayoutEffect(() => {
    const node = ref.current
    const last = focused.current
    if (!node || phase === null || !last) return
    if (last.isConnected && !last.matches(':disabled')) return
    focused.current = null
    const active = document.activeElement
    if (!active || active === document.body || active === last) {
      node.focus({ preventScroll: true })
    }
  })

  return useCallback((event: FocusEvent) => {
    focused.current = event.target
  }, [])
}

/**
 * Follows the text while it streams; the finished result shows from its start.
 */
export function useResultScroll(ref: RefObject<HTMLElement>, streaming: boolean) {
  const idle = useRef<HTMLElement>(null)
  const scroll = useStickToBottom(streaming ? ref : idle)
  useLayoutEffect(() => {
    if (!streaming && ref.current) ref.current.scrollTop = 0
  }, [ref, streaming])
  return scroll
}
