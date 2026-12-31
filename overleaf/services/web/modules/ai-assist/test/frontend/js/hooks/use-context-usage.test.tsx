import { expect } from 'chai'
import fetchMock from 'fetch-mock'
import { renderHook, waitFor } from '@testing-library/react'
import type { TranscriptEntry } from '../../../../frontend/js/features/ai-assist/agent/agent-messages'
import { useContextUsage } from '../../../../frontend/js/features/ai-assist/hooks/use-context-usage'
import {
  _resetCachedSettings,
  initServerSettings,
} from '../../../../frontend/js/features/ai-assist/provider-store'

const SETTINGS = '/ai-assist/settings'
const MODEL = { type: 'openai', model: 'main', maxOutputTokens: 32000 }

function chat(contextWindow: number, inputTokens: number): TranscriptEntry[] {
  const identity = { modelRole: 'advanced', provider: 'openai', model: 'main', contextWindow, maxOutputTokens: 32000 }
  return [
    { id: 'u', role: 'user', text: 'hello' },
    {
      id: 'a',
      role: 'assistant',
      text: 'hi',
      toolCalls: [],
      usage: { ...identity, inputTokens, outputTokens: 10, cacheReadTokens: 0, cacheCreationTokens: 0, step: 1 },
      contextBreakdown: { ...identity, systemPrompt: 4000, builtinTools: 9000, step: 1 },
    },
  ] as unknown as TranscriptEntry[]
}

describe('useContextUsage', function () {
  let contextWindow: number

  beforeEach(async function () {
    _resetCachedSettings()
    fetchMock.removeRoutes().clearHistory()
    contextWindow = 200000
    fetchMock.get(SETTINGS, () => ({ provider: { ...MODEL, contextWindow } }))
    await initServerSettings()
  })

  afterEach(function () {
    _resetCachedSettings()
    fetchMock.removeRoutes().clearHistory()
  })

  const calls = () => fetchMock.callHistory.calls(SETTINGS)

  it('reads the settings again once a run used other limits', async function () {
    const { result, rerender } = renderHook(({ transcript }) => useContextUsage(transcript), {
      initialProps: { transcript: chat(200000, 90000) },
    })
    expect(result.current?.contextWindow).to.equal(200000)
    expect(calls()).to.have.length(1)

    contextWindow = 1000000
    rerender({ transcript: chat(1000000, 92500) })

    await waitFor(() => expect(result.current?.contextWindow).to.equal(1000000))
    expect(result.current?.thresholds.autoCompactAt).to.equal(967000)
    expect(calls()).to.have.length(2)
  })

  it('reads them again before the chat is full, and once for an old chat with old limits', async function () {
    const { result, rerender } = renderHook(({ transcript }) => useContextUsage(transcript), {
      initialProps: { transcript: chat(200000, 90000) },
    })
    contextWindow = 1000000
    rerender({ transcript: chat(200000, 170000) })

    await waitFor(() => expect(result.current?.contextWindow).to.equal(1000000))
    expect(result.current?.state).to.equal('ok')
    rerender({ transcript: chat(200000, 171000) })
    await waitFor(() => expect(result.current?.usedTokens).to.equal(171010))
    // One for the full chat, one for the limits its last run had
    expect(calls().length).to.be.at.most(3)
  })
})
