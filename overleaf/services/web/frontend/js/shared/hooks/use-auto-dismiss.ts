import { useCallback, useEffect, useRef, useState } from 'react'
import { ACTION_NOTICE_MS, scheduleDismiss } from '@/shared/utils/action-notice'

export { ACTION_NOTICE_MS }

/** Change `key` to give a replacement notice its own full timeout. */
export function useAutoDismiss(
  active: boolean,
  onDismiss: () => void,
  delay: number,
  key?: unknown
) {
  const dismiss = useRef(onDismiss)
  dismiss.current = onDismiss

  useEffect(() => {
    if (!active) return
    return scheduleDismiss(() => dismiss.current(), delay)
  }, [active, delay, key])
}

/** Each action gets a fresh timeout even if its message matches the last one. */
export function useActionNotice() {
  const [notice, setNotice] = useState<{ message: string } | null>(null)
  const setMessage = useCallback((message: string | null) => {
    setNotice(message === null ? null : { message })
  }, [])
  useAutoDismiss(
    notice !== null,
    () => setNotice(null),
    ACTION_NOTICE_MS,
    notice
  )
  return [notice?.message ?? null, setMessage] as const
}
