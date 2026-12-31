import logger from '@overleaf/logger'
import { MAX_OUTPUT_TOKENS, resolveModelLimits } from '../../shared/model-limits.mjs'
import { ProviderError } from './AiAssistErrors.mjs'
import { estimateRequestTokens as estimateContextInput } from './AiAssistContextUsage.mjs'
import {
  reserveCredits,
  markReservationDispatched,
  settleReservation,
  refundCredits,
} from './AiAssistCredits.mjs'

export const MAX_REQUEST_BYTES = 8 * 1024 * 1024
export { MAX_OUTPUT_TOKENS }
// Above what a chat keeps (MAX_HISTORY_IMAGES and the tool images of a run),
// and the most that Claude takes in a request
const MAX_IMAGES = 100
// Text and images together: the size at which Claude refuses a request
const MAX_TOTAL_BYTES = 32 * 1024 * 1024
const RESERVED_OUTPUT_CAP = 2048

export async function settleWithRetry(userId, reservation, actual, meta, settle = settleReservation) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await settle(userId, reservation, actual, meta)
    } catch (err) {
      const transient =
        err?.hasErrorLabel?.('TransientTransactionError') ||
        err?.hasErrorLabel?.('UnknownTransactionCommitResult') ||
        err?.name === 'MongoNetworkError' ||
        err?.name === 'MongoServerSelectionError'
      if (!transient || attempt >= 2) throw err
      await new Promise(resolve => setTimeout(resolve, 25 * (attempt + 1)))
    }
  }
}

export class AiRequestLimitError extends Error {
  constructor(message) {
    super(message)
    this.name = 'AiRequestLimitError'
    this.code = 'aiRequestLimit'
    this.status = 400
  }
}

export function creditCost(input, output, rates) {
  const inputRate = rates?.inputUsdPerMillion
  const outputRate = rates?.outputUsdPerMillion
  if (
    !Number.isFinite(inputRate) ||
    inputRate <= 0 ||
    !Number.isFinite(outputRate) ||
    outputRate <= 0
  ) {
    throw new AiRequestLimitError('AI provider pricing is not configured')
  }
  // 1 credit = $0.001 of configured provider cost, rounded up to milli-credits.
  const milliCredits = Math.ceil(input * inputRate + output * outputRate)
  if (!Number.isSafeInteger(milliCredits) || milliCredits < 1) {
    throw new AiRequestLimitError('Invalid AI provider pricing')
  }
  return milliCredits / 1000
}

export function estimateRequestTokens(options) {
  const output = options.maxTokens
  if (
    !Number.isSafeInteger(output) ||
    output < 1 ||
    output > MAX_OUTPUT_TOKENS
  ) {
    throw new AiRequestLimitError(
      `AI output limit must be between 1 and ${MAX_OUTPUT_TOKENS} tokens`
    )
  }
  let images = 0
  let imageBytes = 0
  const payload = JSON.stringify(
    {
      system: options.system,
      messages: options.messages,
      tools: options.tools,
    },
    (key, value) => {
      if (
        key === 'image_url' ||
        (key === 'type' && ['image_url', 'input_image'].includes(value))
      ) {
        throw new AiRequestLimitError('Remote image inputs are not supported')
      }
      if (key === 'images') {
        if (!Array.isArray(value)) {
          throw new AiRequestLimitError('Invalid image input')
        }
        return value.map((image) => {
          images++
          if (
            images > MAX_IMAGES ||
            typeof image?.data !== 'string' ||
            !/^image\/(png|jpeg|webp|gif)$/.test(image.mediaType) ||
            !/^[A-Za-z0-9+/]+={0,2}$/.test(image.data) ||
            Buffer.byteLength(image.data, 'utf8') > MAX_REQUEST_BYTES
          ) {
            throw new AiRequestLimitError('Invalid or excessive image input')
          }
          imageBytes += image.data.length
          // Strip base64 data so image bytes are not double-counted as text tokens.
          return { mediaType: image.mediaType, data: '' }
        })
      }
      return value
    }
  )
  const bytes = Buffer.byteLength(payload, 'utf8')
  if (bytes > MAX_REQUEST_BYTES || bytes + imageBytes > MAX_TOTAL_BYTES) {
    throw new AiRequestLimitError('AI request is too large')
  }
  const estimatedInput = Math.max(1, Math.ceil(bytes / 3.2)) + images * 2048
  const reservedOutput = Math.min(output, RESERVED_OUTPUT_CAP)
  return { estimatedInput, reservedOutput, output }
}

export function requestCredits(options, rates) {
  const { estimatedInput, reservedOutput } = estimateRequestTokens(options)
  return creditCost(estimatedInput, reservedOutput, rates)
}

function cacheReadMultiplier(rates) {
  return Number.isFinite(rates?.cacheReadMultiplier) && rates.cacheReadMultiplier > 0
    ? rates.cacheReadMultiplier
    : 0.1
}

// The prefix a provider reported cached for the last request on the same
// conversation, so the next hold prices that part at the cache-read rate
// instead of in full. A miss costs more than the hold; settlement charges the
// difference. Entries live as long as typical provider prompt caches.
const CACHE_HINT_TTL_MS = 5 * 60 * 1000
const CACHE_HINT_LIMIT = 10000
const recentCached = new Map()

function cacheKeyFor(userId, conversationKey, rates) {
  if (!conversationKey) return null
  return `${userId}|${conversationKey}|${rates?.baseUrl ?? rates?.baseURL ?? ''}|${rates?.model ?? ''}`
}

function recentCacheRead(key) {
  const entry = key && recentCached.get(key)
  if (!entry) return 0
  if (Date.now() - entry.at > CACHE_HINT_TTL_MS) {
    recentCached.delete(key)
    return 0
  }
  return entry.tokens
}

function rememberCacheRead(key, usage) {
  if (!key || !usage || usage.partialInput) return
  const tokens = (usage.cacheReadTokens ?? 0) + (usage.cacheCreationTokens ?? 0)
  recentCached.delete(key)
  if (!Number.isSafeInteger(tokens) || tokens <= 0) return
  recentCached.set(key, { tokens, at: Date.now() })
  if (recentCached.size > CACHE_HINT_LIMIT) {
    recentCached.delete(recentCached.keys().next().value)
  }
}

export function heldInput(estimatedInput, cachedTokens, rates) {
  const cached = Math.min(Math.max(0, cachedTokens || 0), estimatedInput)
  return Math.max(1, Math.ceil(estimatedInput - cached + cached * cacheReadMultiplier(rates)))
}

function settledCredits(usage, rates, estimatedInput = 0) {
  if (!usage || !Number.isSafeInteger(usage.outputTokens) || usage.outputTokens < 1) {
    return null
  }
  const read = usage.cacheReadTokens ?? 0
  const creation = usage.cacheCreationTokens ?? 0
  if (
    !Number.isSafeInteger(read) ||
    read < 0 ||
    !Number.isSafeInteger(creation) ||
    creation < 0
  ) {
    return null
  }

  const cacheReadMult = cacheReadMultiplier(rates)
  const cacheCreationMult =
    Number.isFinite(rates?.cacheCreationMultiplier) &&
    rates.cacheCreationMultiplier > 0
      ? rates.cacheCreationMultiplier
      : 1.25

  if (usage.partialInput) {
    const rawIn = Number.isSafeInteger(usage.inputTokens) ? usage.inputTokens : 0
    const effectiveInput = Math.max(1, rawIn, estimatedInput)
    return creditCost(effectiveInput, usage.outputTokens, rates)
  }

  if (!Number.isSafeInteger(usage.inputTokens) || usage.inputTokens < 0) {
    return null
  }
  if (usage.inputTokens + read + creation < 1) {
    return null
  }

  const weightedInput =
    usage.inputTokens + read * cacheReadMult + creation * cacheCreationMult
  return creditCost(Math.max(1, Math.ceil(weightedInput)), usage.outputTokens, rates)
}

export function meteredProvider(
  client,
  userId,
  rates,
  debitOrMeta,
  customRefund
) {
  const isCustomHooks = typeof debitOrMeta === 'function'
  const meta =
    !isCustomHooks && debitOrMeta && typeof debitOrMeta === 'object'
      ? debitOrMeta
      : {}
  const debitFn = isCustomHooks ? debitOrMeta : reserveCredits
  const refundFn = isCustomHooks ? (customRefund ?? refundCredits) : null
  const billingMeta = {
    feature: meta.feature ?? 'ai',
    model: meta.model ?? rates?.model ?? null,
    ...(meta.source !== undefined ? { source: meta.source } : {}),
  }

  return new Proxy(client, {
    get(target, property) {
      if (property === 'streamChat') {
        return async function* (options) {
          // The transport's settings, not a window copied from the previous
          // chat model, are authoritative. In particular Ollama applies this
          // value directly as num_ctx. Validate the budget before billing.
          const limits = resolveModelLimits(rates)
          const maxTokens = Number.isSafeInteger(options.maxTokens)
            ? Math.min(options.maxTokens, limits.maxOutputTokens) : options.maxTokens
          options = { ...options, maxTokens, contextWindow: limits.contextWindow }
          const { estimatedInput } = estimateRequestTokens(options)
          // A credit hold estimates cost using serialized bytes. It is not a
          // tokenizer: use the same model-aware input estimate as compaction.
          const available = limits.contextWindow - estimateContextInput({
            ...options, provider: rates?.type, model: rates?.model,
          })
          if (available < 1) {
            throw new ProviderError('The prompt exceeds the selected model’s context budget. Compact the chat or shorten the input.', {
              code: 'contextExhausted', status: 400, shouldRetry: false,
            })
          }
          options.maxTokens = Math.min(maxTokens, available)
          const reservedOutput = Math.min(options.maxTokens, RESERVED_OUTPUT_CAP)
          const cacheKey = cacheKeyFor(userId, options.cacheHints?.cacheKey, rates)
          const amount = creditCost(
            heldInput(estimatedInput, recentCacheRead(cacheKey), rates),
            reservedOutput,
            rates
          )
          if (options.signal?.aborted) {
            throw options.signal.reason ?? new Error('Aborted')
          }

          const res = await debitFn(userId, amount, billingMeta)

          let usage = null
          let receivedContent = false
          let streamedChars = 0
          let settled = false
          // The provider was sent the prompt, and bills for it
          let dispatched = false
          let ended = false
          const settle = async actual => {
            try {
              await settleWithRetry(userId, res.reservation, actual, {
                ...billingMeta,
                usage,
              })
              settled = true
            } catch (err) {
              logger.error({ err, userId }, '[AiAssist] credit settlement failed')
            }
          }

          try {
            options.signal?.throwIfAborted()
            if (!isCustomHooks) await markReservationDispatched(userId, res.reservation)
            options.signal?.throwIfAborted()
            dispatched = true
            for await (const chunk of target.streamChat(options)) {
              if (chunk?.type === 'usage') {
                usage = chunk.usage
                rememberCacheRead(cacheKey, usage)
                // Each transport emits its final usage once. Persist it before
                // yielding: the consumer can pause or disappear at this yield.
                if (!isCustomHooks && !settled) {
                  const actual = settledCredits(usage, rates, estimatedInput)
                  if (actual != null) await settle(actual)
                }
              } else if (
                chunk?.type === 'text' ||
                chunk?.type === 'thinking'
              ) {
                receivedContent = true
                if (typeof chunk.text === 'string') {
                  streamedChars += chunk.text.length
                }
              } else if (
                chunk?.type === 'tool_call' ||
                chunk?.type === 'tool_call_start' ||
                chunk?.type === 'tool_call_delta'
              ) {
                receivedContent = true
                streamedChars += 64
              }
              yield chunk
            }
            ended = true
          } catch (err) {
            // A monitor can cancel only the dispatched socket, without
            // aborting its parent run. Settle it like any other cancellation.
            ended = !options.signal?.aborted && err?.code !== 'aborted'
            throw err
          } finally {
            // Custom hooks refund the unused hold on every exit path. Without
            // usage, keep the full hold once content arrived; refund it all
            // when nothing was produced. (Below, giving up on a request that
            // was already sent still costs its prompt.)
            if (isCustomHooks) {
              const actual =
                settledCredits(usage, rates, estimatedInput) ??
                (receivedContent ? amount : 0)
              const difference = Math.round((amount - actual) * 1000) / 1000
              if (difference > 0) {
                try {
                  await refundFn(
                    userId,
                    res.cycleStart,
                    difference,
                    res.ledgerId,
                    res.reservation?.resetId
                  )
                } catch (err) {
                  logger.error(
                    { err, userId },
                    '[AiAssist] credit settlement failed'
                  )
                }
              }
            } else if (!settled && res?.reservation) {
              const actual = settledCredits(usage, rates, estimatedInput)
              const finalActual =
                actual ??
                (receivedContent
                  ? creditCost(
                      estimatedInput,
                      Math.max(1, Math.ceil(streamedChars / 3.2)),
                      rates
                    )
                  : dispatched && !ended
                    ? Math.min(amount, creditCost(estimatedInput, 0, rates))
                    : 0)
              await settle(finalActual)
            }
          }

        }
      }
      const value = Reflect.get(target, property, target)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
}
