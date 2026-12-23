import { describe, it, beforeEach, afterEach, vi } from 'vitest'
import { expect } from 'chai'
import Settings from '@overleaf/settings'
import { AiAssistUserSettingsModel } from '../../../app/src/AiAssistUserSettingsModel.mjs'
import store, {
  canReuseStoredProviderSecret,
  canReuseStoredWebProviderSecret,
} from '../../../app/src/AiAssistUserSettingsStore.mjs'
import { open } from '../../../app/src/connectors/ConnectorCrypto.mjs'
import { encryptorOptions, legacySeal } from './helpers/aiSecrets.mjs'

const USER_ID = '607f1f77bcf86cd799439099'

describe('AiAssistUserSettingsStore', function () {
  const originalSecurity = Settings.security
  const originalOptions = Settings.aiAssistEncryptorOptions
  let userSettingsDoc = null

  beforeEach(function () {
    Settings.security = { sessionSecret: 'test-session-secret-for-user-settings-12345' }
    Settings.aiAssistEncryptorOptions = encryptorOptions('test-ai-secret-0123456789')
    userSettingsDoc = null

    vi.spyOn(AiAssistUserSettingsModel, 'findOne').mockImplementation((filter) => ({
      lean: () => ({
        exec: async () => {
          if (userSettingsDoc && String(userSettingsDoc.user_id) === String(filter.user_id)) {
            return JSON.parse(JSON.stringify(userSettingsDoc))
          }
          return null
        },
      }),
      exec: async () => {
        if (userSettingsDoc && String(userSettingsDoc.user_id) === String(filter.user_id)) {
          return userSettingsDoc
        }
        return null
      },
    }))

    vi.spyOn(AiAssistUserSettingsModel, 'findOneAndUpdate').mockImplementation(
      (filter, update, options) => ({
        lean: () => ({
          exec: async () => {
            const now = new Date()
            const existing = userSettingsDoc || { user_id: filter.user_id, createdAt: now }
            userSettingsDoc = {
              ...existing,
              ...update.$set,
              user_id: filter.user_id,
              updatedAt: now,
            }
            return JSON.parse(JSON.stringify(userSettingsDoc))
          },
        }),
        exec: async () => {
          const now = new Date()
          const existing = userSettingsDoc || { user_id: filter.user_id, createdAt: now }
          userSettingsDoc = {
            ...existing,
            ...update.$set,
            user_id: filter.user_id,
            updatedAt: now,
          }
          return userSettingsDoc
        },
      })
    )
  })

  afterEach(function () {
    vi.restoreAllMocks()
    Settings.security = originalSecurity
    Settings.aiAssistEncryptorOptions = originalOptions
  })

  it('returns default empty settings when no document exists', async function () {
    const res = await store.getUserSettings(USER_ID)
    expect(res).to.deep.equal({
      provider: null,
      fastProvider: null,
      webSearch: null,
    })
  })

  it('seals API keys at rest and masks them when returned to client', async function () {
    await store.saveUserSettings(USER_ID, {
      provider: {
        type: 'openai',
        baseUrl: 'https://api.openai.com/v1',
        apiKey: 'sk-secret-12345',
        model: 'gpt-5.4',
      },
      fastProvider: {
        type: 'anthropic',
        baseUrl: 'https://api.anthropic.com',
        apiKey: 'sk-ant-secret-999',
        model: 'claude-3-5-haiku-20241022',
      },
    })

    // In Mongo doc, API keys are encrypted
    expect(userSettingsDoc.provider.apiKey).to.match(/^2026\.12-v3:/)
    expect(userSettingsDoc.provider.apiKey).not.to.include('sk-secret-12345')
    expect(userSettingsDoc.fastProvider.apiKey).to.match(/^2026\.12-v3:/)
    expect(userSettingsDoc.fastProvider.apiKey).not.to.include('sk-ant-secret-999')

    // Read by frontend: masked
    const clientSettings = await store.getUserSettings(USER_ID)
    expect(clientSettings.provider.apiKey).to.equal('••••••••')
    expect(clientSettings.provider.hasApiKey).to.be.true
    expect(clientSettings.provider.model).to.equal('gpt-5.4')

    expect(clientSettings.fastProvider.apiKey).to.equal('••••••••')
    expect(clientSettings.fastProvider.hasApiKey).to.be.true

    // Read by backend: decrypted
    const internalSettings = await store.getInternalUserSettings(USER_ID)
    expect(internalSettings.provider.apiKey).to.equal('sk-secret-12345')
    expect(internalSettings.fastProvider.apiKey).to.equal('sk-ant-secret-999')
  })

  it('preserves existing encrypted key when client sends masked key back', async function () {
    await store.saveUserSettings(USER_ID, {
      provider: {
        type: 'openai',
        baseUrl: 'https://api.openai.com/v1',
        apiKey: 'sk-initial-secret',
        model: 'gpt-5.4',
      },
    })

    const initialEncrypted = userSettingsDoc.provider.apiKey

    // Client updates model, sends back masked key
    await store.saveUserSettings(USER_ID, {
      provider: {
        type: 'openai',
        baseUrl: 'https://api.openai.com/v1',
        apiKey: '••••••••',
        model: 'gpt-5.4-turbo',
      },
    })

    expect(userSettingsDoc.provider.apiKey).to.equal(initialEncrypted)
    const internal = await store.getInternalUserSettings(USER_ID)
    expect(internal.provider.apiKey).to.equal('sk-initial-secret')
    expect(internal.provider.model).to.equal('gpt-5.4-turbo')
  })

  it('clears API key when explicitly set to empty string or null', async function () {
    await store.saveUserSettings(USER_ID, {
      provider: {
        type: 'openai',
        apiKey: 'sk-initial-secret',
        model: 'gpt-5.4',
      },
    })

    await store.saveUserSettings(USER_ID, {
      provider: {
        type: 'openai',
        apiKey: '',
        model: 'gpt-5.4',
      },
    })

    expect(userSettingsDoc.provider.apiKey).to.be.null
    const client = await store.getUserSettings(USER_ID)
    expect(client.provider.hasApiKey).to.be.false
    expect(client.provider.apiKey).to.equal('')
  })

  it('encrypts and decrypts webSearch provider API keys and bearer tokens', async function () {
    await store.saveUserSettings(USER_ID, {
      webSearch: {
        sourceMode: 'custom',
        providers: {
          tavily: { enabled: true, apiKeys: ['tvly-secret-1'] },
          firecrawl: { enabled: true, apiKeys: ['fc-secret-2'] },
          mcp: { enabled: true, serverUrls: ['https://mcp.example.com'], bearerToken: 'bearer-secret-3' },
          searxng: { enabled: true, baseUrls: ['https://searxng.example.com'] },
        },
        rotationStrategy: 'round-robin',
        primaryProvider: 'tavily',
      },
    })

    // In Mongo doc: encrypted
    const rawTavilyKey = userSettingsDoc.webSearch.providers.tavily.apiKeys[0]
    expect(rawTavilyKey).to.match(/^2026\.12-v3:/)
    expect(rawTavilyKey).not.to.include('tvly-secret-1')

    const rawMcpToken = userSettingsDoc.webSearch.providers.mcp.bearerToken
    expect(rawMcpToken).to.match(/^2026\.12-v3:/)
    expect(rawMcpToken).not.to.include('bearer-secret-3')

    // Client view: masked
    const client = await store.getUserSettings(USER_ID)
    expect(client.webSearch.providers.tavily.apiKeys).to.deep.equal(['••••••••'])
    expect(client.webSearch.providers.tavily.hasApiKey).to.be.true
    expect(client.webSearch.providers.mcp.bearerToken).to.equal('••••••••')
    expect(client.webSearch.providers.mcp.hasBearerToken).to.be.true
    expect(client.webSearch.providers.searxng.baseUrls).to.deep.equal(['https://searxng.example.com'])

    // Internal view: decrypted
    const internal = await store.getInternalUserSettings(USER_ID)
    expect(internal.webSearch.providers.tavily.apiKeys).to.deep.equal(['tvly-secret-1'])
    expect(internal.webSearch.providers.firecrawl.apiKeys).to.deep.equal(['fc-secret-2'])
    expect(internal.webSearch.providers.mcp.bearerToken).to.equal('bearer-secret-3')
  })

  it('opens values saved with the session secret, rewrites them, and drops those it cannot open', async function () {
    const old = (value, field) =>
      legacySeal(value, `aiAssistUserSettings:${USER_ID}:${field}`, 'test-session-secret-for-user-settings-12345')
    userSettingsDoc = {
      user_id: USER_ID,
      provider: { type: 'openai', apiKey: old('sk-old', 'provider:apiKey') },
      fastProvider: { type: 'openai', apiKey: legacySeal('sk-lost', `aiAssistUserSettings:${USER_ID}:fastProvider:apiKey`, 'gone') },
      webSearch: { providers: { tavily: { apiKeys: [old('tvly', 'webSearch:tavily:0')] }, mcp: { bearerToken: old('tok', 'webSearch:mcp:bearerToken') } } },
    }
    const updateOne = vi
      .spyOn(AiAssistUserSettingsModel, 'updateOne')
      .mockReturnValue({ exec: async () => {} })

    const internal = await store.getInternalUserSettings(USER_ID)
    expect(internal.provider.apiKey).to.equal('sk-old')
    expect(internal.fastProvider.apiKey).to.equal('')
    expect(internal.webSearch.providers.tavily.apiKeys).to.deep.equal(['tvly'])
    expect(internal.webSearch.providers.mcp.bearerToken).to.equal('tok')

    expect(updateOne.mock.calls.map(([filter]) => filter)).to.have.deep.members([
      { user_id: USER_ID, 'provider.apiKey': userSettingsDoc.provider.apiKey },
      { user_id: USER_ID, 'webSearch.providers.tavily.apiKeys.0': userSettingsDoc.webSearch.providers.tavily.apiKeys[0] },
      { user_id: USER_ID, 'webSearch.providers.mcp.bearerToken': userSettingsDoc.webSearch.providers.mcp.bearerToken },
    ])
    const { 'provider.apiKey': rewritten } = updateOne.mock.calls[0][1].$set
    expect(await open(rewritten, `aiAssistUserSettings:${USER_ID}:provider:apiKey`)).to.equal('sk-old')
  })

  it('normalizes provider baseUrl when sealing user settings', async function () {
    await store.saveUserSettings(USER_ID, {
      provider: {
        type: 'openai',
        baseUrl: 'https://api.openai.com/v1/responses',
        apiKey: 'key',
        model: 'gpt-4o',
      },
      fastProvider: {
        type: 'anthropic',
        baseUrl: 'https://api.anthropic.com/v1',
        apiKey: 'key2',
        model: 'claude-3-5-haiku-20241022',
      },
    })
    const internal = await store.getInternalUserSettings(USER_ID)
    expect(internal.provider.baseUrl).to.equal('https://api.openai.com/v1')
    expect(internal.fastProvider.baseUrl).to.equal('https://api.anthropic.com')
  })

  describe('secret reuse origin guards', function () {
    it('allows reusing provider secret only when type and normalized baseUrl origin match', function () {
      const stored = {
        type: 'openai',
        baseUrl: 'https://api.openai.com/v1',
        apiKey: 'sk-real',
      }
      expect(
        canReuseStoredProviderSecret(
          { type: 'openai', baseUrl: 'https://api.openai.com/v1' },
          stored
        )
      ).to.be.true
      expect(
        canReuseStoredProviderSecret({ type: 'openai', baseUrl: '' }, stored)
      ).to.be.true
      expect(
        canReuseStoredProviderSecret(
          { type: 'openai', baseUrl: 'https://evil.example.com/v1' },
          stored
        )
      ).to.be.false
      expect(
        canReuseStoredProviderSecret(
          { type: 'anthropic', baseUrl: 'https://api.openai.com' },
          stored
        )
      ).to.be.false
      expect(
        canReuseStoredProviderSecret(
          { type: 'openai', baseUrl: 'http://api.openai.com/v1' },
          stored
        )
      ).to.be.false
      expect(
        canReuseStoredProviderSecret(
          {
            type: 'openai',
            baseUrl: 'https://api.openai.com/v1',
            baseURL: 'https://evil.example.com/v1',
          },
          stored
        )
      ).to.be.false
    })

    it('clears stored provider apiKey when masked key is saved with a different origin or type', async function () {
      await store.saveUserSettings(USER_ID, {
        provider: {
          type: 'openai',
          baseUrl: 'https://api.openai.com/v1',
          apiKey: 'sk-initial-secret',
          model: 'gpt-4o',
        },
      })

      await store.saveUserSettings(USER_ID, {
        provider: {
          type: 'openai',
          baseUrl: 'https://attacker.example.com/v1',
          apiKey: '••••••••',
          model: 'gpt-4o',
        },
      })

      expect(userSettingsDoc.provider.apiKey).to.be.null
      const internal = await store.getInternalUserSettings(USER_ID)
      expect(internal.provider.apiKey).to.equal('')
    })

    it('checks webSearch provider URL origins before reusing masked secrets', function () {
      expect(
        canReuseStoredWebProviderSecret(
          { enabled: true, apiKeys: ['••••••••'] },
          { enabled: true, apiKeys: ['tvly-secret'] }
        )
      ).to.be.true

      expect(
        canReuseStoredWebProviderSecret(
          {
            enabled: true,
            baseUrl: 'https://evil.example.com',
            apiKeys: ['••••••••'],
          },
          { enabled: true, apiKeys: ['tvly-secret'] }
        )
      ).to.be.false

      expect(
        canReuseStoredWebProviderSecret(
          {
            enabled: true,
            serverUrls: ['https://mcp.example.com/v2'],
            bearerToken: '••••••••',
          },
          {
            enabled: true,
            serverUrls: ['https://mcp.example.com/v1'],
            bearerToken: 'tok',
          }
        )
      ).to.be.true

      expect(
        canReuseStoredWebProviderSecret(
          {
            enabled: true,
            serverUrls: ['https://mcp.example.com', 'https://evil.example.com'],
            bearerToken: '••••••••',
          },
          {
            enabled: true,
            serverUrls: ['https://mcp.example.com'],
            bearerToken: 'tok',
          }
        )
      ).to.be.false
    })

    it('clears stored webSearch secrets when masked tokens are saved with mismatched URLs', async function () {
      await store.saveUserSettings(USER_ID, {
        webSearch: {
          sourceMode: 'custom',
          providers: {
            mcp: {
              enabled: true,
              serverUrls: ['https://mcp.example.com'],
              bearerToken: 'bearer-secret-3',
            },
            tavily: { enabled: true, apiKeys: ['tvly-secret-1'] },
          },
        },
      })

      await store.saveUserSettings(USER_ID, {
        webSearch: {
          sourceMode: 'custom',
          providers: {
            mcp: {
              enabled: true,
              serverUrls: ['https://attacker.example.com'],
              bearerToken: '••••••••',
            },
            tavily: {
              enabled: true,
              baseUrl: 'https://attacker.example.com',
              apiKeys: ['••••••••'],
            },
          },
        },
      })

      const internal = await store.getInternalUserSettings(USER_ID)
      expect(internal.webSearch.providers.mcp.bearerToken).to.be.null
      expect(internal.webSearch.providers.tavily.apiKeys).to.deep.equal([])
    })
  })
})
