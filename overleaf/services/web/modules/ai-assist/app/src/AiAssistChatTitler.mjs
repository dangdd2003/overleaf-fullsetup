import { reorganizePromptToTitle } from './AiAssistChatHistoryStore.mjs'

// The title comes from the first message: naming a chat never sends a second provider request.
export function generateChatTitle(firstMessageText) {
  return reorganizePromptToTitle(
    typeof firstMessageText === 'string' ? firstMessageText.slice(0, 1000) : ''
  )
}
