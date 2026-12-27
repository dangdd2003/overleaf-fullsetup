import customLocalStorage from '@/infrastructure/local-storage'
import getMeta from '@/utils/meta'

/**
 * The user and project a browser-stored chat belongs to. Several users can
 * sign in to the same browser, so chat data is never kept by project alone.
 */
export const userScope = (projectId: string) =>
  `${getMeta('ol-user_id') ?? 'anonymous'}:${projectId}`

const UNSCOPED_KEY =
  /^ai-assist:(?:chat|chat-id|chat-mode|chat-model|active-run|active-run-start|active-run-chat|detached-runs|fixes|handoff):[0-9a-f]{24}(?::chat_.*)?$/

/**
 * Removes the chat data stored before it was kept per user. Nothing says whose
 * it is; the server's history still has every saved chat.
 */
export function removeUnscopedChatStorage() {
  try {
    for (const key of Object.keys(window.localStorage)) {
      if (UNSCOPED_KEY.test(key)) customLocalStorage.removeItem(key)
    }
  } catch {}
}
