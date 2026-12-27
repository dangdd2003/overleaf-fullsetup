import {
  deleteJSON,
  getJSON,
  putJSON,
  patchJSON,
} from '@/infrastructure/fetch-json'
import customLocalStorage from '@/infrastructure/local-storage'
import getMeta from '@/utils/meta'
import { TranscriptEntry } from './agent-messages'
import { AgentMode, isAgentMode } from './agent-mode'
import { userScope } from './user-storage'

export type ChatStats = {
  totalSteps?: number
  durationMs?: number
  [key: string]: any
}

export type ChatSummary = {
  id: string
  title: string
  createdAt: number
  updatedAt: number
  messageCount: number
  totalSteps?: number
  durationMs?: number
}

export type StoredChat = ChatSummary & {
  version?: number
  transcript: TranscriptEntry[]
  mode?: AgentMode
  stats?: ChatStats
}

const activeKeyFor = (projectId: string) =>
  `ai-assist:chat-id:${userScope(projectId)}`
const modeKeyFor = (projectId: string, chatId: string) =>
  `ai-assist:chat-mode:${userScope(projectId)}:${chatId}`
const base = (projectId: string) => `/ai-assist/projects/${projectId}/chats`

const modelKeyFor = (projectId: string, chatId: string) =>
  `ai-assist:chat-model:${userScope(projectId)}:${chatId}`

const searchKeyFor = (projectId: string, chatId: string) =>
  `ai-assist:chat-search:${getMeta('ol-user_id') ?? 'anonymous'}:${projectId}:${chatId}`

export function getStoredChatSearch(projectId: string, chatId: string): boolean {
  return customLocalStorage.getItem(searchKeyFor(projectId, chatId)) !== 'false'
}

export function setStoredChatSearch(projectId: string, chatId: string, enabled: boolean) {
  customLocalStorage.setItem(searchKeyFor(projectId, chatId), String(enabled))
}

export type ChatModel = 'fast' | 'advanced'

export function getStoredChatModel(projectId: string, chatId: string): ChatModel | undefined {
  const model = customLocalStorage.getItem(modelKeyFor(projectId, chatId))
  return model === 'fast' || model === 'advanced' ? model : undefined
}

export function setStoredChatModel(projectId: string, chatId: string, model: ChatModel) {
  customLocalStorage.setItem(modelKeyFor(projectId, chatId), model)
}

export function getStoredChatMode(
  projectId: string,
  chatId: string
): AgentMode | null {
  const stored = customLocalStorage.getItem(modeKeyFor(projectId, chatId))
  return isAgentMode(stored) ? stored : null
}

export function setStoredChatMode(
  projectId: string,
  chatId: string,
  mode: AgentMode
) {
  customLocalStorage.setItem(modeKeyFor(projectId, chatId), mode)
}

function clearStoredChatMode(projectId: string, chatId: string) {
  customLocalStorage.removeItem(modeKeyFor(projectId, chatId))
}

export function newChatId() {
  const random = Math.random().toString(36).slice(2, 10)
  return `chat_${Date.now().toString(36)}_${random}`
}

/** The chat the panel is currently writing to; created on first use. */
export function getActiveChatId(projectId: string): string {
  const stored = customLocalStorage.getItem(activeKeyFor(projectId))
  if (typeof stored === 'string' && stored) return stored
  const id = newChatId()
  setActiveChatId(projectId, id)
  return id
}

export function setActiveChatId(projectId: string, chatId: string) {
  customLocalStorage.setItem(activeKeyFor(projectId), chatId)
}

export async function listChats(projectId: string): Promise<ChatSummary[]> {
  const { chats } = await getJSON<{ chats: ChatSummary[] }>(base(projectId))
  return chats
}

export function fetchChat(projectId: string, chatId: string) {
  return getJSON<StoredChat>(`${base(projectId)}/${chatId}`)
}

export function saveChat(
  projectId: string,
  chatId: string,
  transcript: TranscriptEntry[],
  mode: AgentMode = 'manual',
  title?: string,
  stats?: ChatStats,
  /** The title is final: the first message does not rename the chat. */
  titleGenerated?: boolean
) {
  return putJSON<ChatSummary>(`${base(projectId)}/${chatId}`, {
    body: {
      transcript,
      mode,
      ...(title ? { title } : {}),
      ...(stats ? { stats } : {}),
      ...(titleGenerated ? { titleGenerated } : {}),
    },
  })
}

export function renameChat(projectId: string, chatId: string, title: string) {
  return patchJSON<ChatSummary>(`${base(projectId)}/${chatId}`, {
    body: { title },
  })
}

export function deleteChat(projectId: string, chatId: string) {
  clearStoredChatMode(projectId, chatId)
  customLocalStorage.removeItem(searchKeyFor(projectId, chatId))
  customLocalStorage.removeItem(modelKeyFor(projectId, chatId))
  return deleteJSON(`${base(projectId)}/${chatId}`)
}
