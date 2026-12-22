import { resolveModelLimits } from '../../shared/model-limits.mjs'
import { createProviderClient } from './AiAssistProviders.mjs'
import { ProviderError } from './AiAssistErrors.mjs'
import { estimateRequestTokens } from './AiAssistContextUsage.mjs'

/**
 * Builds provider clients whose streamChat stays inside the model's limits:
 * the configured context window and output cap win over what the caller sends,
 * and a prompt that leaves no room for a reply fails before it is sent.
 */
export function createRequestClientFactory(createTransport = createProviderClient) {
  return settings =>
    new Proxy(createTransport(settings), {
      get(target, property) {
        if (property === 'streamChat') {
          return async function* (options) {
            // The transport's settings, not a window copied from the previous
            // chat model, are authoritative. In particular Ollama applies this
            // value directly as num_ctx.
            const limits = resolveModelLimits(settings)
            const maxTokens =
              Number.isSafeInteger(options.maxTokens) && options.maxTokens > 0
                ? Math.min(options.maxTokens, limits.maxOutputTokens)
                : limits.maxOutputTokens
            // The same model-aware input estimate as compaction
            const available =
              limits.contextWindow -
              estimateRequestTokens({
                ...options,
                provider: settings?.type,
                model: settings?.model,
              })
            if (available < 1) {
              throw new ProviderError(
                'The prompt exceeds the selected model’s context budget. Compact the chat or shorten the input.',
                { code: 'contextExhausted', status: 400, shouldRetry: false }
              )
            }
            yield* target.streamChat({
              ...options,
              contextWindow: limits.contextWindow,
              maxTokens: Math.min(maxTokens, available),
            })
          }
        }
        const value = Reflect.get(target, property, target)
        return typeof value === 'function' ? value.bind(target) : value
      },
    })
}
