import { createProviderClient } from './AiAssistProviders.mjs'
import { meteredProvider } from './AiAssistMeteredProvider.mjs'

// For user generation, a transport is only ever exposed through this factory.
// Construction and metadata calls are free; each consumed streamChat attempt
// reserves and settles once. The feature label is for the ledger, not pricing.
export function createRequestClientFactory(createTransport = createProviderClient) {
  return (settings, userId, feature = 'ai', source) =>
    meteredProvider(createTransport(settings), userId, settings, {
      feature,
      model: settings.model,
      source,
    })
}
