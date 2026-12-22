import { expect } from 'chai'
import {
  getStoredChatSearch,
  setStoredChatSearch,
} from '../../../../frontend/js/features/ai-assist/agent/chat-history-client'

describe('chat search preference', function () {
  afterEach(function () { localStorage.clear() })

  it('defaults to enabled and retains explicit choices per chat and project', function () {
    expect(getStoredChatSearch('p1', 'c1')).to.equal(true)
    setStoredChatSearch('p1', 'c1', false)
    expect(getStoredChatSearch('p1', 'c1')).to.equal(false)
    expect(getStoredChatSearch('p1', 'c2')).to.equal(true)
    expect(getStoredChatSearch('p2', 'c1')).to.equal(true)
    setStoredChatSearch('p1', 'c1', true)
    expect(getStoredChatSearch('p1', 'c1')).to.equal(true)
  })
})
