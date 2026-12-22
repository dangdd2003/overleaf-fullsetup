import { describe, it, beforeEach, vi, expect } from 'vitest'
import { AiAssistUserSettingsController } from '../../../app/src/AiAssistUserSettingsController.mjs'

const USER_ID = '607f1f77bcf86cd799439099'

function createMockReq({ userId = USER_ID, body = {} } = {}) {
  return {
    session: {
      user: { _id: userId },
    },
    body,
  }
}

function createMockRes() {
  const res = {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code
      return this
    },
    json(data) {
      this.body = data
      return this
    },
  }
  return res
}

describe('AiAssistUserSettingsController', function () {
  let mockStore
  let controller

  beforeEach(function () {
    mockStore = {
      getUserSettings: vi.fn(async () => ({
        provider: {
          type: 'openai',
          model: 'gpt-5.4',
          hasApiKey: true,
          apiKey: '••••••••',
        },
        fastProvider: null,
        webSearch: null,
      })),
      saveUserSettings: vi.fn(async (userId, data) => ({
        provider: {
          type: data.provider?.type,
          model: data.provider?.model,
          hasApiKey: true,
          apiKey: '••••••••',
        },
        fastProvider: null,
        webSearch: null,
      })),
    }
    controller = new AiAssistUserSettingsController({
      store: mockStore,
      providerStore: {
        getPublicSettings: vi.fn(async () => ({
          provider: { type: 'openai', model: 'server-model' },
          editorProvider: { slot: 'fast', type: 'google', model: 'editor-model' },
        })),
      },
    })
  })

  it('get returns global provider metadata without credentials', async function () {
    const req = createMockReq()
    const res = createMockRes()

    await controller.get(req, res)

    expect(res.statusCode).to.equal(200)
    expect(res.body).to.deep.equal({
      provider: { type: 'openai', model: 'server-model' },
      editorProvider: { slot: 'fast', type: 'google', model: 'editor-model' },
    })
    expect(mockStore.getUserSettings).not.toHaveBeenCalled()
  })

  it('rejects per-user provider changes', async function () {
    const req = createMockReq({
      body: { provider: { type: 'openai', model: 'client-model' } },
    })
    const res = createMockRes()
    await controller.save(req, res)
    expect(res.statusCode).to.equal(403)
    expect(mockStore.saveUserSettings).not.toHaveBeenCalled()
  })

  it('rejects legacy web search writes', async function () {
    const req = createMockReq({
      body: { webSearch: { sourceMode: 'disabled' } },
    })
    const res = createMockRes()
    await controller.save(req, res)
    expect(res.statusCode).to.equal(403)
    expect(mockStore.saveUserSettings).not.toHaveBeenCalled()
  })
})
