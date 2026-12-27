import { reorganizePromptToTitle } from './AiAssistChatHistoryStore.mjs'

// Chat metadata is free. Never send a second provider request just to name a chat.
export function generateChatTitle(firstMessageText) {
  return reorganizePromptToTitle(
    typeof firstMessageText === 'string' ? firstMessageText.slice(0, 1000) : ''
  )
}
