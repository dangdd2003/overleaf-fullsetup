import { expect } from 'chai'
import {
  DEFAULT_LIMITS,
  ProviderType,
  resolveLimits,
} from '../../../frontend/js/features/ai-assist/providers/types'

describe('resolveLimits', function () {
  it('falls back to the provider default', function () {
    const limits = resolveLimits({
      type: 'anthropic',
      baseUrl: '',
      apiKey: '',
      model: 'claude-opus-5',
    })
    expect(limits).to.deep.include(DEFAULT_LIMITS.anthropic)
  })

  it('uses a conservative working budget instead of assuming every Ollama model supports 256k', function () {
    const limits = resolveLimits({
      type: 'ollama',
      baseUrl: '',
      apiKey: '',
      model: 'gemma4:cloud',
    })
    expect(limits).to.deep.include({ contextWindow: 32768, maxOutputTokens: 4096 })
  })

  it('prefers explicit settings over the default', function () {
    const limits = resolveLimits({
      type: 'ollama',
      baseUrl: '',
      apiKey: '',
      model: 'qwen3',
      contextWindow: 32000,
      maxOutputTokens: 2048,
    })
    expect(limits).to.deep.include({ contextWindow: 32000, maxOutputTokens: 2048 })
  })

  it('ignores nonsense values rather than sending a request that cannot work', function () {
    const limits = resolveLimits({
      type: 'openai',
      baseUrl: '',
      apiKey: '',
      model: 'gpt-4o',
      contextWindow: 0,
      maxOutputTokens: -5,
    })
    expect(limits).to.deep.include(DEFAULT_LIMITS.openai)
  })

  it('reserves a fraction of a small deployment window when no output cap is known', function () {
    const base = { type: 'ollama' as const, baseUrl: '', apiKey: '', model: 'small' }
    expect(resolveLimits({ ...base, contextWindow: 2048 })).to.deep.include({
      contextWindow: 2048, maxOutputTokens: 512,
    })
    expect(resolveLimits({ ...base, contextWindow: 128000, maxOutputTokens: 96000 }))
      .to.deep.include({ contextWindow: 128000, maxOutputTokens: 65536 })
    expect(resolveLimits({ ...base, contextWindow: Infinity, maxOutputTokens: 0.5 }))
      .to.deep.include(DEFAULT_LIMITS.ollama)
  })

  it('falls back to openai defaults when the provider type is unknown', function () {
    const limits = resolveLimits({
      type: 'unknown-provider' as ProviderType,
      baseUrl: '',
      apiKey: '',
      model: 'some-model',
    })
    expect(limits).to.deep.include(DEFAULT_LIMITS.openai)
  })

  it('carries the provider and model the window belongs to', function () {
    const limits = resolveLimits({
      type: 'anthropic',
      baseUrl: '',
      apiKey: '',
      model: 'claude-sonnet-4-5',
    })
    expect(limits.provider).to.equal('anthropic')
    expect(limits.model).to.equal('claude-sonnet-4-5')
  })
})
