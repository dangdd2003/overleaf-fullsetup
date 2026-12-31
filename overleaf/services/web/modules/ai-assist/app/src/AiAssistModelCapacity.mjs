import { createHash } from 'node:crypto'
import { createProviderClient } from './AiAssistProviders.mjs'

const valid = n => Number.isSafeInteger(n) && n > 0
const tighter = (configured, reported) => valid(configured) && valid(reported)
  ? Math.min(configured, reported) : valid(reported) ? reported : configured

// Resolve capacity from the same configured endpoint, credential and model
// that will receive the generation request. Never send a prompt to discover it.
export function createCapacityResolver({ clientFactory = createProviderClient, now = Date.now } = {}) {
  const cache = new Map()
  return async function resolve(provider) {
    const key = createHash('sha256').update(JSON.stringify([
      provider.type, provider.baseUrl, provider.model, provider.apiKey,
    ])).digest('hex')
    let entry = cache.get(key)
    if (!entry || (!entry.pending && now() >= entry.expires)) {
      const previous = entry?.limits
      if (!entry && cache.size >= 64) cache.delete(cache.keys().next().value)
      entry = { limits: previous, expires: 0, isRefresh: Boolean(entry) }
      cache.set(key, entry)
      entry.pending = (async () => {
        try {
          const client = clientFactory(provider)
          const signal = AbortSignal.timeout(2500)
          const row = client.getModelLimits
            ? await client.getModelLimits({ signal })
            : (await client.listModels({ signal })).find(row => row.id === provider.model)
          entry.limits = {
            supportsImages: row?.supportsImages === true,
            contextWindow: valid(row?.contextWindow) ? row.contextWindow : previous?.contextWindow,
            maxOutputTokens: valid(row?.maxOutputTokens) ? row.maxOutputTokens : previous?.maxOutputTokens,
          }
          entry.expires = now() + 300_000
        } catch {
          // Metadata is optional on compatible gateways. Keep the last known
          // limits for this exact deployment through a transient outage.
          entry.expires = now() + 60_000
        }
      })().finally(() => { delete entry.pending })
    }
    // Only the first lookup of a deployment holds a request up. Later ones run
    // behind it: the last known limits serve until the new ones arrive.
    if (!entry.isRefresh) await entry.pending
    return { ...provider,
      ...(entry.limits?.supportsImages && { supportsImages: true }),
      // The administrator's window wins: gateways often report an outdated one
      contextWindow: valid(provider.contextWindow) ? provider.contextWindow : entry.limits?.contextWindow,
      maxOutputTokens: tighter(provider.maxOutputTokens, entry.limits?.maxOutputTokens),
    }
  }
}
