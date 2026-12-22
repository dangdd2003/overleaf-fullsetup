export const ACTION_NOTICE_MS = 6000

export function scheduleDismiss(dismiss: () => void, delay = ACTION_NOTICE_MS) {
  const timer = window.setTimeout(dismiss, delay)
  return () => window.clearTimeout(timer)
}
