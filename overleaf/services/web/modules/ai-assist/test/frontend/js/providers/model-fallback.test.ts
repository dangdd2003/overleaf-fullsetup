import { expect } from 'chai'
import customLocalStorage from '@/infrastructure/local-storage'
import * as providerStore from '../../../../frontend/js/features/ai-assist/provider-store'
import {
  canOfferTryWithFast,
  resolvePreferredEditorModel,
} from '../../../../frontend/js/features/ai-assist/providers/model-fallback'
import { resetMeta } from '../../../../../../test/frontend/helpers/reset-meta'

const ADV = {
  type: 'openai' as const,
  baseUrl: 'https://api.openai.com/v1',
  apiKey: '',
  model: 'gpt-adv',
  contextWindow: 128000,
}

const FAST = {
  type: 'openai' as const,
  baseUrl: 'https://api.openai.com/v1',
  apiKey: '',
  model: 'gpt-fast',
  contextWindow: 32000,
}

describe('model-fallback', function () {
  beforeEach(function () {
    resetMeta()
    customLocalStorage.clear()
    providerStore._resetCachedSettings()
  })

  afterEach(function () {
    resetMeta()
    customLocalStorage.clear()
    providerStore._resetCachedSettings()
  })

  it('uses Advanced when configured', function () {
    providerStore.writeSettings(ADV)
    providerStore.writeFastSettings(FAST)
    const resolved = resolvePreferredEditorModel()
    expect(resolved?.modelRole).to.equal('advanced')
    expect(resolved?.usedFallbackFast).to.equal(false)
    expect(resolved?.settings.model).to.equal('gpt-adv')
  })

  it('falls back to Fast before sending when Advanced is unavailable and marks usedFallbackFast', function () {
    providerStore.writeFastSettings(FAST)
    const resolved = resolvePreferredEditorModel()
    expect(resolved?.modelRole).to.equal('fast')
    expect(resolved?.usedFallbackFast).to.equal(true)
    expect(resolved?.settings.model).to.equal('gpt-fast')
  })

  it('requires confirmed Fast vision support for an image after a transient failure', function () {
    const request = { modelRole: 'advanced' as const, errorCode: 'providerTimeout', hasImage: true }
    providerStore.writeFastSettings(FAST)
    expect(canOfferTryWithFast(request)).to.equal(false)
    providerStore.writeFastSettings({ ...FAST, supportsImages: true })
    expect(canOfferTryWithFast(request)).to.equal(true)
  })

  it('does not offer Try with Fast when the credits are exhausted', function () {
    providerStore.writeSettings(ADV)
    providerStore.writeFastSettings(FAST)

    expect(
      canOfferTryWithFast({ modelRole: 'advanced', errorCode: 'aiCreditsExhausted' })
    ).to.equal(false)
  })

  it('offers Try with Fast only when Advanced failed, Fast is available, and Fast supports the request', function () {
    providerStore.writeSettings(ADV)
    providerStore.writeFastSettings(FAST)

    expect(
      canOfferTryWithFast({ modelRole: 'advanced', errorCode: 'providerError' })
    ).to.equal(true)
    expect(
      canOfferTryWithFast({ modelRole: 'fast', errorCode: 'providerError' })
    ).to.equal(false)
    expect(
      canOfferTryWithFast({ modelRole: 'advanced', errorCode: 'aborted' })
    ).to.equal(false)
    expect(
      canOfferTryWithFast({
        modelRole: 'advanced',
        errorCode: 'providerError',
        estimatedTokens: 40000,
      })
    ).to.equal(false)
    expect(
      canOfferTryWithFast({
        modelRole: 'advanced',
        errorCode: 'providerError',
        serverFastSupports: false,
      })
    ).to.equal(false)
  })
})
