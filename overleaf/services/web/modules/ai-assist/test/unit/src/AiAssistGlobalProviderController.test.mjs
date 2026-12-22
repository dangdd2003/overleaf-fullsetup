import { describe, it, expect, vi } from 'vitest'
import { AiAssistGlobalProviderController } from '../../../app/src/AiAssistGlobalProviderController.mjs'

function response() {
  return {
    statusCode: 200,
    status(code) {
      this.statusCode = code
      return this
    },
    json(value) {
      this.body = value
      return this
    },
  }
}

describe('global provider admin API', () => {
  it('requires an explicit provider field before disabling configuration', async () => {
    const providerStore = { saveConfig: vi.fn() }
    const controller = new AiAssistGlobalProviderController({ providerStore })
    const res = response()
    await controller.saveConfig({ body: {} }, res)
    expect(res.statusCode).toBe(400)
    expect(providerStore.saveConfig).not.toHaveBeenCalled()
  })
  it('accepts explicit null for deletion', async () => {
    const providers = { provider: null, fastProvider: null }
    const providerStore = { saveConfig: vi.fn().mockResolvedValue(providers) }
    const controller = new AiAssistGlobalProviderController({ providerStore })
    const res = response()
    await controller.saveConfig({ body: { provider: null } }, res)
    expect(providerStore.saveConfig).toHaveBeenCalledWith({ provider: null, fastProvider: undefined })
    expect(res.body).toEqual(providers)
  })

  it('passes only the provider fields to the store and returns what the store saved', async () => {
    const providers = { provider: { model: 'main' }, fastProvider: null }
    const providerStore = {
      saveConfig: vi.fn().mockResolvedValue(providers),
      getAdminConfig: vi.fn().mockResolvedValue(providers),
    }
    const controller = new AiAssistGlobalProviderController({ providerStore })
    const res = response()
    await controller.saveConfig({ body: { ...providers, other: 1 } }, res)
    expect(providerStore.saveConfig).toHaveBeenCalledWith(providers)
    expect(res.body).toEqual(providers)
    const read = response()
    await controller.getConfig({}, read)
    expect(read.body).toEqual(providers)
  })
})
