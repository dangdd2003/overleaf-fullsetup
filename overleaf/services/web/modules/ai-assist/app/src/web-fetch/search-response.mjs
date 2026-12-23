import { AsyncLocalStorage } from 'node:async_hooks'

export const searchResponseScope = new AsyncLocalStorage()

// Called before decoding; only a metered search has an active scope.
export function noteSearchResponse(status) {
  const attempt = searchResponseScope.getStore()
  if (attempt && status === 200) attempt.ok = true
}
