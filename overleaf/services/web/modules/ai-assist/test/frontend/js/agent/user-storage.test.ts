import { expect } from 'chai'
import {
  getActiveChatId,
  setActiveChatId,
} from '../../../../frontend/js/features/ai-assist/agent/chat-history-client'
import {
  loadConversation,
  saveConversation,
} from '../../../../frontend/js/features/ai-assist/agent/conversation-store'
import {
  getStoredActiveRunId,
  setStoredActiveRunId,
} from '../../../../frontend/js/features/ai-assist/agent/background/background-run-client'
import { removeUnscopedChatStorage } from '../../../../frontend/js/features/ai-assist/agent/user-storage'

const PROJECT = '6b2e177f77dac96b5ab6e020'
const signIn = (id: string) => window.metaAttributesCache.set('ol-user_id', id)

describe('chat storage of several users in one browser', function () {
  beforeEach(function () {
    window.localStorage.clear()
  })

  afterEach(function () {
    window.localStorage.clear()
    window.metaAttributesCache.delete('ol-user_id')
  })

  it('does not carry the open chat, its messages or its run to another user', function () {
    signIn('a'.repeat(24))
    setActiveChatId(PROJECT, 'chat_a')
    saveConversation(PROJECT, 'chat_a', [{ id: 'u0', role: 'user', text: 'secret' }])
    setStoredActiveRunId(PROJECT, 'run-a', 1, 'chat_a')

    signIn('b'.repeat(24))
    expect(getActiveChatId(PROJECT)).to.not.equal('chat_a')
    expect(loadConversation(PROJECT, 'chat_a')).to.deep.equal([])
    expect(getStoredActiveRunId(PROJECT)).to.equal(null)

    signIn('a'.repeat(24))
    expect(getActiveChatId(PROJECT)).to.equal('chat_a')
    expect(loadConversation(PROJECT, 'chat_a')).to.have.length(1)
  })

  it('removes only the chat data stored without a user', function () {
    signIn('a'.repeat(24))
    saveConversation(PROJECT, 'chat_a', [{ id: 'u0', role: 'user', text: 'mine' }])
    window.localStorage.setItem(`ai-assist:chat:${PROJECT}:chat_old`, '[]')
    window.localStorage.setItem(`ai-assist:chat-id:${PROJECT}`, '"chat_old"')
    window.localStorage.setItem('ai-assist:consent', 'true')
    removeUnscopedChatStorage()
    expect(window.localStorage.getItem(`ai-assist:chat:${PROJECT}:chat_old`)).to.equal(null)
    expect(window.localStorage.getItem(`ai-assist:chat-id:${PROJECT}`)).to.equal(null)
    expect(window.localStorage.getItem('ai-assist:consent')).to.equal('true')
    expect(loadConversation(PROJECT, 'chat_a')).to.have.length(1)
  })
})
