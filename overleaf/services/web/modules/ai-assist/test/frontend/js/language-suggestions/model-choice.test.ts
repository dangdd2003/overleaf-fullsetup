import { expect } from 'chai'
import fetchMock from 'fetch-mock'
import {
  _resetCachedSettings,
  initServerSettings,
} from '../../../../frontend/js/features/ai-assist/provider-store'
import {
  effectiveSlot,
  keyContext,
  isSlotAvailable,
  providerHost,
  resolveModel,
  resolveSlotModel,
} from '../../../../frontend/js/features/ai-assist/language-suggestions/model-choice'
import { normalizeLanguageSuggestionsPreferences } from '../../../../frontend/js/features/ai-assist/language-suggestions/preferences'

const MAIN = {
  type: 'anthropic',
  baseUrl: 'https://api.anthropic.com',
  apiKey: 'k',
  model: 'claude-opus-5-5',
  modelName: 'Claude Opus 5.5',
}

const FAST = {
  type: 'google',
  baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
  apiKey: 'g',
  model: 'gemini-flash',
  modelName: 'Gemini Flash',
}

async function loadSettings(
  provider: typeof MAIN | null,
  fastProvider: typeof FAST | null,
  editorProvider?: {
    type: string
    model: string
    slot: 'main' | 'fast'
  } | null
) {
  fetchMock.get('/ai-assist/settings', {
    status: 200,
    body: { provider, fastProvider, editorProvider },
  })
  await initServerSettings()
}

describe('language suggestions: model choice', function () {
  beforeEach(function () {
    _resetCachedSettings()
  })

  afterEach(function () {
    fetchMock.removeRoutes().clearHistory()
    _resetCachedSettings()
  })

  it('has no model when neither slot is set up', function () {
    expect(effectiveSlot(null)).to.equal(null)
    expect(resolveModel('fast')).to.equal(null)
    expect(isSlotAvailable('main')).to.equal(false)
    expect(isSlotAvailable('fast')).to.equal(false)
  })

  it('does not silently use Advanced when Fast is not set up', async function () {
    await loadSettings(MAIN, null)
    expect(effectiveSlot('fast')).to.equal(null)
    expect(effectiveSlot(null)).to.equal(null)
  })

  it('resolves a specific slot independently with resolveSlotModel', async function () {
    await loadSettings(null, FAST)
    expect(resolveSlotModel('main')).to.equal(null)
    const resolvedFast = resolveSlotModel('fast')!
    expect(resolvedFast.slot).to.equal('fast')
    expect(resolvedFast.model).to.equal('gemini-flash')
    expect(resolvedFast.storedType).to.equal('google')
  })

  it('allows fast model to run without a main model in effectiveSlot', async function () {
    await loadSettings(null, FAST)
    expect(effectiveSlot('fast')).to.equal('fast')
    expect(effectiveSlot(null)).to.equal('fast')
    expect(resolveModel(null)?.slot).to.equal('fast')
  })

  it('prefers the fast model when nothing was chosen', async function () {
    await loadSettings(MAIN, FAST)
    expect(effectiveSlot(null)).to.equal('fast')
    expect(effectiveSlot('main')).to.equal('main')
  })

  it('treats a saved slot without a model as not set up', async function () {
    await loadSettings(null, { ...FAST, model: '' })
    expect(effectiveSlot('fast')).to.equal(null)
  })

  it('runs the main model with thinking off', async function () {
    await loadSettings(MAIN, null)
    const resolved = resolveModel('main')!
    expect(resolved.slot).to.equal('main')
    expect(resolved.model).to.equal('claude-opus-5-5')
    expect(resolved.storedType).to.equal('anthropic')
    expect(resolved.settings).to.include({ type: 'anthropic', thinking: false })
  })

  it('runs the fast model on its own provider, thinking off', async function () {
    await loadSettings(MAIN, FAST)
    const resolved = resolveModel(null)!
    expect(resolved.slot).to.equal('fast')
    expect(resolved.storedType).to.equal('google')
    expect(resolved.settings).to.include({
      type: 'google',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
      model: 'gemini-flash',
      thinking: false,
    })
  })

  it('names the host, or the URL as written when it is not a URL', function () {
    expect(providerHost({ ...MAIN, type: 'anthropic', baseUrl: 'http://ollama:11434/v1' })).to.equal('ollama:11434')
    expect(providerHost({ ...MAIN, type: 'anthropic', baseUrl: 'not a url' })).to.equal('not a url')
  })

  it('builds the cache key context from the preferences', async function () {
    await loadSettings(MAIN, FAST)
    expect(
      keyContext(normalizeLanguageSuggestionsPreferences({ englishVariant: 'en-GB' }))
    ).to.deep.equal({ slot: 'fast', model: 'gemini-flash', variant: 'en-GB', style: true })
  })

  describe('with a server-routed editor model', function () {
    beforeEach(async function () {
      await loadSettings(MAIN, FAST, { type: FAST.type, model: FAST.model, slot: 'fast' })
    })

    it('defaults to Fast', function () {
      expect(effectiveSlot(null)).to.equal('fast')
    })

    it('runs a chosen Main, with its own cache label', function () {
      expect(resolveModel('main')).to.include({ slot: 'main', model: MAIN.model })
      expect(
        keyContext(normalizeLanguageSuggestionsPreferences({ model: 'main' }))
      ).to.deep.equal({ slot: 'main', model: MAIN.model, variant: 'en-US', style: true })
    })
  })

  it('does not mistake a server Main fallback for Fast', async function () {
    await loadSettings(MAIN, null, {
      type: MAIN.type,
      model: MAIN.model,
      slot: 'main',
    })
    expect(resolveModel('fast')).to.equal(null)
  })

  it('falls back to Fast when Advanced is missing', async function () {
    await loadSettings(null, FAST)
    expect(resolveModel('main')).to.include({ slot: 'fast', model: FAST.model })
  })

  it('honors an explicit response that no editor model is configured', async function () {
    await loadSettings(MAIN, null, null)
    expect(effectiveSlot(null)).to.equal(null)
    expect(resolveModel('fast')).to.equal(null)
  })
})
