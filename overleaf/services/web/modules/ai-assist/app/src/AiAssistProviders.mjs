import crypto from 'node:crypto'
import Settings from '@overleaf/settings'
import './ModuleSettings.mjs'
import { REASONING_EFFORTS } from '../../shared/reasoning-effort.mjs'
import { sanitizeToolSchema } from './AiAssistToolSchema.mjs'
import { dockerHostGateway, isRunningInDocker } from './DockerHost.mjs'
import {
  abortableSleep,
  planRetry,
  retryHeaders,
} from './AiAssistRetry.mjs'
import { cancelledError, ProviderError } from './AiAssistErrors.mjs'
import { isImageRejection } from './AiAssistImages.mjs'
// The connectors' guard against this server, its metadata and its internal
// services, shared with the MCP connectors rather than copied
import {
  providerFetch,
  validateConnectorUrl,
} from './connectors/ConnectorFetch.mjs'

/** The retry fields of a failed provider reply, read before its body is. */
function httpRetryFields(res) {
  return retryHeaders(res?.headers)
}

/**
 * The HTTP-style status of a provider's error event sent inside a 200 stream,
 * so the retry layer can tell a busy provider from a broken request.
 */
function streamErrorStatus(type) {
  if (type === 'overloaded_error') return 529
  if (type === 'rate_limit_error') return 429
  if (type === 'api_error') return 500
  return undefined
}

/**
 * A provider's own error text as it may reach the model and the user: control
 * characters and runs of spaces collapsed, at most 300 characters.
 */
export function providerErrorText(value) {
  return String(value ?? '')
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 300)
}

/** Finish reasons that end a reply the page cannot use (a block, not a cut-off). */
const BLOCKED_FINISH_REASONS = new Set([
  'SAFETY',
  'RECITATION',
  'BLOCKLIST',
  'PROHIBITED_CONTENT',
  'SPII',
  'IMAGE_SAFETY',
  'OTHER',
])

/**
 * A stream that ended without its terminal event is a cut-off reply, not a
 * finished one. It is retryable: nothing the page kept depends on it.
 */
function truncatedStreamError(provider) {
  return new ProviderError(`${provider} stream ended before the reply finished`, {
    code: 'providerStream',
    status: 502,
  })
}

/** The most a provider's reply (or error reply) may be read to: far above any real one. */
const MAX_JSON_REPLY_BYTES = 4 * 1024 * 1024

/**
 * res.json() with a cap: a URL the user chose must not fill the server's memory
 * with one reply.
 */
export async function readJsonReply(res, maxBytes = MAX_JSON_REPLY_BYTES) {
  if (!res?.body) return res.json()
  const chunks = []
  let total = 0
  const pushChunk = value => {
    const buf =
      Buffer.isBuffer(value)
        ? value
        : typeof value === 'string'
          ? Buffer.from(value)
          : Buffer.from(value.buffer, value.byteOffset, value.byteLength)
    total += buf.byteLength
    if (total > maxBytes) return false
    chunks.push(buf)
    return true
  }

  if (typeof res.body.getReader === 'function') {
    const reader = res.body.getReader()
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      if (!pushChunk(value)) {
        await reader.cancel().catch(() => {})
        throw new ProviderError('The provider sent more data than expected.', {
          code: 'providerError',
        })
      }
    }
  } else if (typeof res.body[Symbol.asyncIterator] === 'function') {
    for await (const chunk of res.body) {
      if (!pushChunk(chunk)) {
        res.body.destroy?.()
        throw new ProviderError('The provider sent more data than expected.', {
          code: 'providerError',
        })
      }
    }
  } else {
    return res.json()
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

/** The ProviderError for a failed OpenAI-compatible response. */
async function openAiError(res) {
  let msg = `OpenAI API error (${res.status})`
  let code =
    res.status === 401 || res.status === 403 ? 'providerAuth' : 'providerError'
  try {
    const body = await readJsonReply(res)
    if (body?.error?.message) msg = providerErrorText(body.error.message)
    if (body?.error?.code === 'invalid_api_key') code = 'providerAuth'
  } catch {}
  return new ProviderError(msg, {
    status: res.status,
    code,
    ...httpRetryFields(res),
  })
}

const BLOCKED_INTERNAL_HOSTS = new Set([
  'mongo',
  'mongodb',
  'redis',
  'clsi',
  'docstore',
  'document-updater',
  'filestore',
  'chat',
  'real-time',
  'spelling',
  'contacts',
  'notifications',
  'git-bridge',
  'project-history',
  'metadata.google.internal',
])

const DEFAULT_BASE_URLS = {
  openai: 'https://api.openai.com/v1',
  anthropic: 'https://api.anthropic.com',
  google: 'https://generativelanguage.googleapis.com/v1beta',
  ollama: 'http://localhost:11434',
}

export function normalizeProviderBaseUrl(
  type,
  rawUrl,
  fallbackUrl = DEFAULT_BASE_URLS[type] || DEFAULT_BASE_URLS.openai
) {
  let url = typeof rawUrl === 'string' ? rawUrl.trim() : ''
  if (!url) {
    return fallbackUrl || ''
  }

  // Trim trailing slashes
  url = url.replace(/\/+$/, '')

  if (type === 'anthropic') {
    // Anthropic official & compatible endpoints append /v1/messages and /v1/models.
    // The base URL must NOT end in /v1, /messages, or /models.
    url = url
      .replace(/\/v1\/messages$/, '')
      .replace(/\/messages$/, '')
      .replace(/\/v1\/models$/, '')
      .replace(/\/models$/, '')
      .replace(/\/v1$/, '')
      .replace(/\/+$/, '')
    return url || fallbackUrl || DEFAULT_BASE_URLS.anthropic
  }

  if (type === 'google') {
    // Google Gemini REST endpoints are ${baseURL}/models and ${baseURL}/models/{model}:streamGenerateContent
    // Strip /openai or /models suffix if accidentally provided
    url = url
      .replace(/\/openai\/?$/, '')
      .replace(/\/models\/?$/, '')
      .replace(/\/+$/, '')
    if (!url.endsWith('/v1beta') && !url.endsWith('/v1')) {
      url = `${url}/v1beta`
    }
    return url
  }

  if (type === 'ollama') {
    // Ollama REST endpoints are /api/tags and /api/chat.
    // Strip /v1 or /api or /api/tags or /api/chat if provided
    url = url
      .replace(/\/v1(\/(chat\/completions|models))?$/, '')
      .replace(/\/api(\/(tags|chat))?$/, '')
      .replace(/\/+$/, '')
    return url || fallbackUrl || DEFAULT_BASE_URLS.ollama
  }

  // OpenAI and compatible servers: the base URL is used as entered, as the
  // OpenAI SDKs use base_url, since not every server lives under /v1 (Gemini's
  // /v1beta/openai, gateway prefixes). Only a pasted endpoint path is removed.
  url = url
    .replace(/\/(chat\/completions|responses|models)$/, '')
    .replace(/\/+$/, '')
  return url || fallbackUrl || DEFAULT_BASE_URLS.openai
}

export function validateSafeProviderBaseUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string' || !rawUrl.trim()) {
    return true
  }

  // Checked as it will be dialled: in a container localhost is the host's
  // Ollama, reached at the gateway (see resolveDockerHostUrl)
  const target = resolveDockerHostUrl(rawUrl.trim())
  let parsed
  try {
    parsed = new URL(target)
  } catch {
    throw new ProviderError('Invalid provider URL format', {
      code: 'invalidProviderUrl',
      status: 400,
    })
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new ProviderError(
      `Forbidden protocol '${parsed.protocol}'. Only http and https are permitted.`,
      {
        code: 'invalidProviderUrl',
        status: 400,
      }
    )
  }

  const hostname = parsed.hostname
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.+$/, '')
  if (BLOCKED_INTERNAL_HOSTS.has(hostname) || hostname.endsWith('.internal')) {
    throw new ProviderError(
      `Access to internal service '${hostname}' is forbidden.`,
      {
        code: 'restrictedProviderUrl',
        status: 400,
      }
    )
  }

  // Loopback and this server's own addresses, by name or IP literal, the
  // metadata services and Overleaf's internal services are always refused. A
  // private (LAN) address is refused too, unless the admin lists its exact
  // 'host:port' as it is dialled in Settings.aiAssist.trustedProviderHosts.
  try {
    validateConnectorUrl(target, { trusted: true })
  } catch (err) {
    throw new ProviderError(err.message, {
      code: 'restrictedProviderUrl',
      status: 400,
    })
  }

  return true
}

/** What the settings page shows in place of a stored key. */
const MASKED_API_KEY = '••••••••'

/**
 * The settings to call a provider with, when a request leaves its key out or
 * sends the mask. The stored key is used only for the provider type and base
 * URL it was saved with, so a request cannot send a saved key to another host.
 * A request with no key for another provider (a keyless local Ollama) goes
 * out with no key; one that sends the mask for it gets a 400 asking for the
 * key again.
 */
export function bindStoredApiKey(requested, stored) {
  const apiKey = typeof requested?.apiKey === 'string' ? requested.apiKey : ''
  if (apiKey && apiKey !== MASKED_API_KEY) return requested
  // Nothing is stored to send: a mask must not reach the provider as a key
  if (!stored?.apiKey) {
    return apiKey === MASKED_API_KEY ? { ...requested, apiKey: '' } : requested
  }
  const sameType =
    String(requested?.type ?? '').toLowerCase() ===
    String(stored.type ?? '').toLowerCase()
  const sameUrl =
    normalizeProviderBaseUrl(
      requested?.type,
      requested?.baseUrl || requested?.baseURL
    ) ===
    normalizeProviderBaseUrl(stored.type, stored.baseUrl || stored.baseURL)
  if (!sameType || !sameUrl) {
    if (!apiKey) return requested
    throw new ProviderError(
      'The saved API key belongs to another provider or address. Enter the API key again.',
      { code: 'providerKeyMismatch', status: 400 }
    )
  }
  return { ...requested, apiKey: stored.apiKey }
}

/**
 * The ProviderError for a provider address the connector lookup refused (one
 * that resolves to this server, its metadata or its internal services), or null.
 * The lookup is the one the connection is made with, so the answer refused is
 * the answer that would have been dialled.
 */
function refusedDestination(err) {
  if (err?.code !== 'EADDRBLOCKED') return null
  return new ProviderError(err.message, {
    code: 'restrictedProviderUrl',
    status: 400,
  })
}

/**
 * Retries a fetch that fails with a transient status (429, 5xx) or a dropped
 * connection, with the backoff of the retry layer. A reply that is still a
 * failure once the retries are spent is returned as it is, for the caller to
 * map. Stream calls pass maxRetries 0: their retries run one level up, around
 * the whole attempt.
 */
export async function fetchWithRetry(
  url,
  options,
  {
    maxRetries = 3,
    initialDelayMs = 500,
    maxDelayMs = 8000,
    fetchFn = providerFetch,
    policy: explicitPolicy,
    random = Math.random,
  } = {}
) {
  const policy = explicitPolicy ?? {
    maxRetries,
    baseMs: initialDelayMs,
    capMs: maxDelayMs,
    maxRetryAfterMs: 30000,
  }
  let attempt = 0
  while (true) {
    if (options?.signal?.aborted) throw cancelledError()

    let res
    try {
      const { providerRequest, ...fetchOptions } = options ?? {}
      res = await fetchFn(url, {
        ...fetchOptions,
        // Provider endpoints should not redirect an approved public URL to an
        // internal service. Other fetchWithRetry callers keep fetch defaults.
        ...(providerRequest && options?.redirect == null
          ? { redirect: 'error' }
          : {}),
      })
    } catch (err) {
      if (options?.signal?.aborted || err?.code === 'aborted') {
        throw cancelledError()
      }
      if (err.name === 'AbortError') {
        throw err
      }
      const refused = refusedDestination(err)
      if (refused) throw refused

      const plan = planRetry(err, { attempt, policy, random })
      if (!plan.retry) throw plan.error
      attempt = plan.attempt
      await abortableSleep(plan.retryInMs, options?.signal)
      continue
    }

    // A success goes back as it is, whatever retry headers it carries
    if (res.ok) return res
    const plan = planRetry(
      {
        status: res.status,
        message: `HTTP ${res.status}`,
        ...httpRetryFields(res),
      },
      { attempt, policy, random }
    )
    if (!plan.retry) return res

    if (typeof res.text === 'function') {
      await res.text().catch(() => {})
    }
    attempt = plan.attempt
    await abortableSleep(plan.retryInMs, options?.signal)
  }
}

/** The connect and idle limits from the admin settings, read at each use. */
function defaultConnectMs() {
  return (Settings.aiAssist?.requestTimeoutSeconds ?? 180) * 1000
}

function defaultIdleMs() {
  return (Settings.aiAssist?.streamIdleSeconds ?? 0) * 1000
}

function withRequestTimeouts(callerSignal, { connectMs, idleMs } = {}) {
  const resolvedConnectMs =
    connectMs ?? defaultConnectMs()
  const resolvedIdleMs =
    idleMs ?? defaultIdleMs()

  const connectController = new AbortController()
  const idleController = new AbortController()
  let connectTimer = null
  let idleTimer = null

  if (resolvedConnectMs && resolvedConnectMs > 0) {
    connectTimer = setTimeout(
      () => connectController.abort(),
      resolvedConnectMs
    )
    connectTimer.unref?.()
  }

  const combinedSignal = AbortSignal.any(
    [callerSignal, connectController.signal, idleController.signal].filter(
      Boolean
    )
  )

  const clearConnectTimeout = () => {
    if (connectTimer) {
      clearTimeout(connectTimer)
      connectTimer = null
    }
  }

  const resetIdleTimer = () => {
    if (idleTimer) clearTimeout(idleTimer)
    if (resolvedIdleMs && resolvedIdleMs > 0) {
      idleTimer = setTimeout(() => idleController.abort(), resolvedIdleMs)
      idleTimer.unref?.()
    }
  }

  const clearAllTimeouts = () => {
    clearConnectTimeout()
    if (idleTimer) {
      clearTimeout(idleTimer)
      idleTimer = null
    }
  }

  const checkAbortReason = () => {
    if (callerSignal?.aborted) {
      throw new ProviderError('Request was cancelled', {
        code: 'aborted',
        status: undefined,
      })
    }
    if (connectController.signal.aborted) {
      throw new ProviderError('Connection timed out', {
        code: 'providerTimeout',
        status: undefined,
      })
    }
    if (idleController.signal.aborted) {
      throw new ProviderError(
        `Stream stalled: no data received for ${Math.round(resolvedIdleMs / 1000)}s`,
        { code: 'providerStalled', status: undefined }
      )
    }
  }

  return {
    signal: combinedSignal,
    clearConnectTimeout,
    resetIdleTimer,
    clearAllTimeouts,
    checkAbortReason,
  }
}

export function resolveDockerHostUrl(url) {
  if (!url || !isRunningInDocker()) return url
  let parsed
  try {
    parsed = new URL(url)
  } catch {
    return url
  }
  if (parsed.hostname !== 'localhost' && parsed.hostname !== '127.0.0.1') {
    return url
  }
  // Only the host of the leading origin is swapped; the rest is kept as typed
  const origin = /^(https?:\/\/(?:[^@/?#]*@)?)(localhost|127\.0\.0\.1)(?=[:/?#]|$)/i.exec(url)
  if (!origin) return url
  return `${origin[1]}${dockerHostGateway()}${url.slice(origin[0].length)}`
}

class StreamingThinkParser {
  constructor() {
    this.inThink = false
    this.pending = ''
  }

  *feed(text) {
    if (!text) return
    let input = this.pending + text
    this.pending = ''

    while (input.length > 0) {
      if (!this.inThink) {
        const startIdx = input.indexOf('<think>')
        if (startIdx !== -1) {
          const before = input.slice(0, startIdx)
          if (before) yield { type: 'text', text: before }
          this.inThink = true
          input = input.slice(startIdx + 7)
        } else {
          const match = input.match(/<(?:t(?:h(?:i(?:n(?:k)?)?)?)?)?$/)
          if (match) {
            const before = input.slice(0, match.index)
            if (before) yield { type: 'text', text: before }
            this.pending = match[0]
            input = ''
          } else {
            yield { type: 'text', text: input }
            input = ''
          }
        }
      } else {
        const endIdx = input.indexOf('</think>')
        if (endIdx !== -1) {
          const thinking = input.slice(0, endIdx)
          if (thinking) yield { type: 'thinking', text: thinking }
          this.inThink = false
          input = input.slice(endIdx + 8)
        } else {
          const match = input.match(/<(?:\/(?:t(?:h(?:i(?:n(?:k)?)?)?)?)?)?$/)
          if (match) {
            const thinking = input.slice(0, match.index)
            if (thinking) yield { type: 'thinking', text: thinking }
            this.pending = match[0]
            input = ''
          } else {
            yield { type: 'thinking', text: input }
            input = ''
          }
        }
      }
    }
  }

  *flush() {
    if (this.pending) {
      yield { type: this.inThink ? 'thinking' : 'text', text: this.pending }
      this.pending = ''
    }
  }
}

/** The longest line a provider stream may send; a longer one is refused. */
const MAX_STREAM_LINE_CHARS = 16 * 1024 * 1024

/**
 * The lines of a provider's byte stream, as they arrive. A chunk is searched
 * only for its own line breaks, so a long line costs its length once rather
 * than once per chunk that extends it.
 */
async function* streamLines(stream, onActivity) {
  const reader = stream[Symbol.asyncIterator]()
  const decoder = new TextDecoder()
  let buffer = ''
  const unfinished = () => {
    if (buffer.length > MAX_STREAM_LINE_CHARS) {
      throw new ProviderError('The provider sent a line that is too long.', {
        code: 'providerError',
      })
    }
  }
  const withoutCr = line => (line.endsWith('\r') ? line.slice(0, -1) : line)

  try {
    while (true) {
      const { value, done } = await reader.next()
      if (done) break
      if (onActivity) onActivity()
      const chunk = decoder.decode(value, { stream: true })
      if (!chunk.includes('\n')) {
        buffer += chunk
        unfinished()
        continue
      }
      const lines = (buffer + chunk).split('\n')
      buffer = lines.pop() ?? ''
      unfinished()
      for (const line of lines) yield withoutCr(line)
    }

    if (buffer) yield withoutCr(buffer)
  } finally {
    // The consumer stopped early, or a read failed: release the connection
    try {
      await reader.return?.()
    } catch {}
  }
}

async function* parseNdjsonLines(stream, onActivity) {
  for await (const line of streamLines(stream, onActivity)) {
    const trimmed = line.trim()
    if (trimmed) yield trimmed
  }
}

/** The images a tool message carries (view_compiled_pdf_page), if any. */
function toolImages(message) {
  return Array.isArray(message?.images)
    ? message.images.filter(
        image =>
          typeof image?.data === 'string' &&
          image.data &&
          typeof image.mediaType === 'string'
      )
    : []
}

/** The Anthropic image block for one image, base64 inline. */
function anthropicImageBlock(image) {
  return {
    type: 'image',
    source: {
      type: 'base64',
      media_type: image.mediaType,
      data: image.data,
    },
  }
}

/** The chat-completions image part for one image, as a data URL. */
function openAiImagePart(image) {
  return {
    type: 'input_image',
    image_url: `data:${image.mediaType};base64,${image.data}`,
    detail: image.detail ?? 'high',
  }
}

/** A tool result as sent to the provider: an empty one is marked, not sent bare. */
function toolResultText(content) {
  return typeof content === 'string' && content.trim().length > 0
    ? content
    : '(empty result)'
}

/** A tool call's arguments as an object, from the object or JSON text a turn kept. */
function parseCallArgs(args) {
  let parsed = args ?? {}
  if (typeof parsed === 'string') {
    try {
      parsed = JSON.parse(parsed)
    } catch {
      parsed = {}
    }
  }
  return parsed
}

/** The tool_call event for a streamed Anthropic tool_use block. */
function anthropicToolCall(tool) {
  return {
    type: 'tool_call',
    id: tool.id,
    name: tool.name,
    args: safeParseToolArgs(tool.rawArgs),
  }
}

/**
 * Chat-completions APIs (OpenAI and compatible servers, Ollama) only take
 * text in a tool message, so a tool's images follow its results as a user
 * turn. It goes after the last tool message of the step: a tool result has
 * to follow the assistant turn that asked for it directly.
 */
export function toolImageTurns(messages) {
  const turns = new Map()
  let pending = []
  messages.forEach((message, index) => {
    if (message.role === 'tool') {
      for (const image of toolImages(message)) {
        pending.push({ image, name: message.name || 'tool' })
      }
    }
    const endsToolRun = messages[index + 1]?.role !== 'tool'
    if (message.role === 'tool' && endsToolRun && pending.length > 0) {
      turns.set(index, pending)
      pending = []
    }
  })
  return turns
}

function imageTurnLabel(entries) {
  const names = [...new Set(entries.map(entry => entry.name))].join(', ')
  return `[The image${entries.length > 1 ? 's' : ''} returned by ${names} above.]`
}

export function toOllamaMessages(system, messages) {
  const wire = []
  if (system) {
    wire.push({ role: 'system', content: system })
  }
  const imageTurns = toolImageTurns(messages)
  for (const [index, message] of messages.entries()) {
    if (message.role === 'tool') {
      const safeContent = toolResultText(message.content)
      wire.push({
        role: 'tool',
        content: safeContent,
        ...(message.toolCallId ? { tool_call_id: message.toolCallId } : {}),
        ...(message.name ? { name: message.name } : {}),
      })
      const shown = imageTurns.get(index)
      if (shown) {
        wire.push({
          role: 'user',
          content: imageTurnLabel(shown),
          images: shown.map(entry => entry.image.data),
        })
      }
    } else if (message.role === 'assistant' && message.toolCalls?.length) {
      wire.push({
        role: 'assistant',
        content: message.content || '',
        tool_calls: message.toolCalls.map(call => ({
          id: call.id,
          type: 'function',
          function: {
            name: call.name,
            arguments: parseCallArgs(call.args),
          },
        })),
      })
    } else {
      const images =
        message.role === 'user' &&
        Array.isArray(message.images) &&
        message.images.length > 0
          ? { images: message.images.map(image => image.data) }
          : {}
      wire.push({ role: message.role, content: message.content || '', ...images })
    }
  }
  return wire
}

export function safeParseToolArgs(rawArgs) {
  if (!rawArgs || typeof rawArgs !== 'string' || !rawArgs.trim()) {
    return {}
  }
  try {
    return JSON.parse(rawArgs)
  } catch {
    const trimmed = rawArgs.trim()
    const candidates = [
      trimmed + '"}',
      trimmed + '}',
      trimmed + '"}}',
      trimmed + '}}',
      trimmed + '"]}',
    ]
    for (const candidate of candidates) {
      try {
        // Marked so the agent loop can refuse to act on a call whose
        // arguments were cut off: a repaired newText parses, but it is short.
        return { ...JSON.parse(candidate), _repaired: true }
      } catch {}
    }
    return { _parseError: true, _raw: rawArgs }
  }
}

export async function* parseSseLines(stream, onActivity) {
  for await (const line of streamLines(stream, onActivity)) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith(':')) continue
    if (trimmed.startsWith('data:')) {
      const rawData = line.slice(line.indexOf('data:') + 5)
      yield rawData.startsWith(' ') ? rawData.slice(1) : rawData
    }
  }
}

/**
 * The one usage chunk a request yields, whatever the provider called its
 * counts. A count the provider did not report is 0; a request it reported
 * nothing for yields no chunk, so the meter keeps its estimate instead of
 * reading an exact zero.
 */
function* usageChunks({
  inputTokens,
  outputTokens,
  cacheReadTokens,
  cacheCreationTokens,
  // Informational: already counted in outputTokens by every provider
  reasoningTokens,
  partialInput = false,
}) {
  const count = value => {
    const n = Number(value)
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0
  }
  const usage = {
    inputTokens: count(inputTokens),
    outputTokens: count(outputTokens),
    cacheReadTokens: count(cacheReadTokens),
    cacheCreationTokens: count(cacheCreationTokens),
  }
  if (Object.values(usage).some(n => n > 0)) {
    const reasoning = count(reasoningTokens)
    if (reasoning > 0) usage.reasoningTokens = Math.min(reasoning, usage.outputTokens)
    yield {
      type: 'usage',
      usage: partialInput ? { ...usage, partialInput: true } : usage,
    }
  }
}

/**
 * OpenAI-compatible usage. prompt_tokens includes the cached and cache-written
 * parts, which gateways report under different names: OpenAI and most
 * gateways use prompt_tokens_details, DeepSeek prompt_cache_hit_tokens, and
 * Anthropic-backed gateways may pass Anthropic's own field names through.
 */
export function openAiUsage(reported) {
  const num = value => {
    const n = Number(value)
    return Number.isFinite(n) && n > 0 ? n : 0
  }
  const details = reported.input_tokens_details ?? reported.prompt_tokens_details ?? {}
  const prompt = num(reported.input_tokens ?? reported.prompt_tokens)
  const cached = Math.min(prompt, num(
    details.cached_tokens ??
      reported.prompt_cache_hit_tokens ??
      reported.cache_read_input_tokens
  ))
  const written = Math.min(prompt - cached, num(
    details.cache_write_tokens ??
      details.cache_creation_tokens ??
      details.cached_creation_tokens ??
      reported.cache_creation_input_tokens
  ))
  return {
    inputTokens: prompt - cached - written,
    outputTokens: reported.output_tokens ?? reported.completion_tokens,
    cacheReadTokens: cached,
    cacheCreationTokens: written,
    reasoningTokens:
      reported.output_tokens_details?.reasoning_tokens ??
      reported.completion_tokens_details?.reasoning_tokens ??
      reported.reasoning_tokens,
  }
}

// A gateway can advertise both a model-family limit and a smaller deployed
// limit. Do not ignore the tighter one or invent an output cap from input.
function reportedLimit(...values) {
  const limits = values.map(v => typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : v)
    .filter(v => Number.isSafeInteger(v) && v > 0)
  return limits.length ? Math.min(...limits) : undefined
}

function parseModelLimits(entry) {
  const contextWindow = reportedLimit(
    entry?.max_input_tokens, entry?.context_window, entry?.details?.context_length,
    entry?.context_length, entry?.max_context_length, entry?.max_model_len,
    entry?.top_provider?.context_length, entry?.input_token_limit, entry?.inputTokenLimit,
    entry?.contextWindow, entry?.limits?.context, entry?.limits?.max_context_window_tokens,
    entry?.meta?.n_ctx,
  )
  const maxOutputTokens = reportedLimit(
    entry?.max_tokens, entry?.max_output_tokens, entry?.details?.max_output_tokens,
    entry?.max_completion_tokens, entry?.top_provider?.max_completion_tokens,
    entry?.output_token_limit, entry?.outputTokenLimit, entry?.maxOutputTokens,
    entry?.limits?.max_output_tokens, entry?.limits?.output,
  )
  const inputs = entry?.architecture?.input_modalities ?? entry?.input_modalities
  const capabilities = entry?.capabilities
  // Anthropic's object form and LM Studio's object form; the array form stays too
  const supportsImages = (Array.isArray(inputs) && inputs.includes('image')) ||
    (Array.isArray(capabilities) && capabilities.includes('vision')) ||
    capabilities?.image_input?.supported === true || capabilities?.vision === true
  return { ...(contextWindow && { contextWindow }), ...(maxOutputTokens && { maxOutputTokens }), ...(supportsImages && { supportsImages: true }) }
}

async function fetchModelList(fetchFn, url, headers, signal) {
  const timeoutMs = defaultConnectMs()
  const combined = AbortSignal.any(
    [signal, AbortSignal.timeout(timeoutMs)].filter(Boolean)
  )
  let res
  try {
    res = await fetchFn(url, {
      method: 'GET',
      headers,
      signal: combined,
      // A listing URL the user chose must not redirect to a server they could not name
      redirect: 'error',
    })
  } catch (err) {
    if (signal?.aborted) {
      throw new ProviderError('Request was cancelled', { code: 'aborted' })
    }
    const refused = refusedDestination(err)
    if (refused) throw refused
    const origin = new URL(url).origin
    throw new ProviderError(
      `Could not reach ${origin}: ${err.cause?.message || err.message}`,
      {
        code: 'network',
        status: 502,
      }
    )
  }
  if (!res.ok) {
    let msg = `Provider returned ${res.status} when listing models`
    try {
      const body = await readJsonReply(res)
      const upstream =
        body?.error?.message ||
        (typeof body?.error === 'string' ? body.error : null)
      if (upstream) msg = providerErrorText(upstream)
    } catch {}
    const code =
      res.status === 401 || res.status === 403
        ? 'providerAuth'
        : res.status === 404 || res.status === 405
          ? 'modelsUnsupported'
          : 'providerError'
    throw new ProviderError(providerErrorText(msg), { code, status: res.status })
  }
  return await readJsonReply(res).catch(() => null)
}

export function cacheControlValue() {
  return Settings.aiAssist?.promptCacheTtl === '1h'
    ? { type: 'ephemeral', ttl: '1h' }
    : { type: 'ephemeral' }
}

/**
 * Marks up to two message cache breakpoints on Anthropic wire messages.
 *
 * Positions come from `wire`, not from the agent message list: consecutive
 * tool results are merged into one user message on the wire, so an index
 * counted on the agent messages points at the wrong message (or past the end)
 * whenever a turn made more than one tool call.
 *
 * - The newest message: the whole request is written to the cache, and the
 *   next step, which only appends to it, reads it back.
 * - The message before the newest assistant turn: where the previous request
 *   put its breakpoint. Anthropic looks back at most 20 content blocks for an
 *   earlier cache entry, and one turn with many tool calls adds more blocks
 *   than that.
 *
 * Together with the system and tools breakpoints this stays within the API's
 * limit of four.
 */
export function markMessageCacheBreakpoints(wire) {
  const ephemeral = cacheControlValue()
  const mark = index => {
    const entry = wire[index]
    if (!entry) return
    if (typeof entry.content === 'string') {
      entry.content = [
        { type: 'text', text: entry.content, cache_control: ephemeral },
      ]
    } else if (Array.isArray(entry.content) && entry.content.length > 0) {
      const last = entry.content.length - 1
      entry.content[last] = { ...entry.content[last], cache_control: ephemeral }
    }
  }

  const newest = wire.length - 1
  if (newest < 0) return
  mark(newest)

  let lastAssistant = -1
  for (let index = newest; index >= 0; index--) {
    if (wire[index].role === 'assistant') {
      lastAssistant = index
      break
    }
  }
  const previous = lastAssistant - 1
  if (previous >= 0 && previous !== newest) mark(previous)
}

export { REASONING_EFFORTS }

function reasoningEffortFor(type, effort) {
  return REASONING_EFFORTS[type].includes(effort) ? effort : null
}

/** Editor tools and older clients can still send an explicit boolean. */
function thinkingFor(thinking) {
  return typeof thinking === 'boolean' ? thinking : null
}

// Gemini 2.5 takes a token budget rather than a level; the Pro model cannot
// turn thinking off, so its lowest budget stands in for off and "minimal".
const GEMINI_THINKING_BUDGETS = {
  minimal: 0,
  low: 1024,
  medium: 8192,
  high: 24576,
}

function geminiThinkingBudget(effort, model) {
  const budget = GEMINI_THINKING_BUDGETS[effort]
  return budget === 0 && model.includes('pro') ? 128 : budget
}

/**
 * The Anthropic `system` field. With a `systemPrefix` hint the prefix is its
 * own cached block, so it is shared by every chat that has it, and what
 * follows (the project's AGENTS.md) is a second, uncached block covered by
 * the message breakpoints. Other providers get the joined string.
 */
export function anthropicSystemField(system, cacheHints) {
  if (!cacheHints?.cacheSystem) return system
  const ephemeral = cacheControlValue()
  const prefix = cacheHints.systemPrefix
  if (
    typeof prefix === 'string' &&
    prefix &&
    system.length > prefix.length &&
    system.startsWith(prefix)
  ) {
    const rest = system.slice(prefix.length).replace(/^\n+/, '')
    if (rest) {
      return [
        { type: 'text', text: prefix, cache_control: ephemeral },
        { type: 'text', text: rest },
      ]
    }
  }
  return [{ type: 'text', text: system, cache_control: ephemeral }]
}

/**
 * One tool spec in the provider's wire shape. The clients send these, and the
 * context meter prices the same objects (AiAssistContextUsage), so the two
 * cannot drift apart.
 */
export function toolWireSpec(type, tool) {
  if (type === 'anthropic') {
    return {
      name: tool.name,
      description: tool.description,
      input_schema: sanitizeToolSchema(tool.parameters),
    }
  }
  if (type === 'google') {
    // Gemini rejects an object schema with no properties, so a no-argument
    // tool must omit `parameters` rather than send `{}`.
    const parameters = sanitizeToolSchema(tool.parameters, {
      emptyObject: 'omit',
    })
    return {
      name: tool.name,
      description: tool.description,
      ...(parameters ? { parameters } : {}),
    }
  }
  if (type === 'openai') {
    return {
      type: 'function',
      name: tool.name,
      description: tool.description,
      parameters: sanitizeToolSchema(tool.parameters),
      strict: false,
    }
  }
  // Ollama
  return {
    type: 'function',
    function: {
      name: tool.name,
      description: tool.description,
      parameters: sanitizeToolSchema(tool.parameters),
    },
  }
}

/** The one-word user turn a count of the fixed parts alone is sent with. */
const COUNT_BASE_MESSAGES = [{ role: 'user', content: 'x' }]

/**
 * The error of a count request that failed. The provider's own message is kept
 * when its reply has one, since a 400 says whether the route is unsupported.
 */
async function countReplyError(label, res) {
  let detail = ''
  if (typeof res.text === 'function') {
    const text = await res.text().catch(() => '')
    try {
      detail = JSON.parse(text)?.error?.message ?? ''
    } catch {
      detail = ''
    }
    if (!detail) detail = text
  }
  detail = providerErrorText(detail)
  return new ProviderError(
    `${label} error (${res.status})${detail ? `: ${detail}` : ''}`,
    {
      status: res.status,
      code: 'providerError',
      ...httpRetryFields(res),
    }
  )
}

/** The count a count reply reports: a positive safe integer, else the "gave no count" error. */
function replyCount(reply, field, label) {
  const count = reply?.[field]
  if (Number.isSafeInteger(count) && count > 0) return count
  throw new ProviderError(`${label} gave no count`, { code: 'providerError' })
}

// A 400 about the request itself refuses only that request, not the route
const REQUEST_REJECTION = /\b(?:tools?|parameters?|params?|documents?|files?|media|pdf|attachments?)\b/i

/**
 * True when a count failure says the route does not exist: 404, 405 or 501, or
 * a 400 that says the route, endpoint, method or model is not found or not
 * supported. A 400 about images or other request content is not one.
 */
export function isCountUnsupported(err) {
  if ([404, 405, 501].includes(err?.status)) return true
  const message = String(err?.message ?? '')
  return (
    err?.status === 400 &&
    !isImageRejection(err) &&
    !REQUEST_REJECTION.test(message) &&
    /not found|not supported|unsupported/i.test(message)
  )
}

// Base URLs of OpenAI-compatible servers that count on /messages/count_tokens
// (see OpenAiServerClient.countTokens), so the next count asks that route first
const messagesCountBaseUrls = new Set()
const MESSAGES_COUNT_BASE_LIMIT = 32

function rememberMessagesCountRoute(baseURL) {
  messagesCountBaseUrls.delete(baseURL)
  messagesCountBaseUrls.add(baseURL)
  if (messagesCountBaseUrls.size > MESSAGES_COUNT_BASE_LIMIT) {
    messagesCountBaseUrls.delete(messagesCountBaseUrls.keys().next().value)
  }
}

export function clearCompatCountRoutes() {
  messagesCountBaseUrls.clear()
}

function isOfficialHost(url, host) {
  try {
    return new URL(url).hostname === host
  } catch {
    return false
  }
}

/**
 * Ollama serves the Anthropic API (/v1/messages) without its count endpoint:
 * ollama.com, or a local server on its default port.
 */
function isOllamaHost(url) {
  try {
    const { hostname, port } = new URL(url)
    return hostname === 'ollama.com' || port === '11434'
  } catch {
    return false
  }
}

/**
 * The thinking blocks a stored assistant turn carries, in the wire form the API
 * issued them: thinking with its signature, or redacted_thinking with its data.
 * They are sent back as they were; anything else is dropped.
 */
function anthropicThinkingBlocks(message) {
  const blocks = message.providerState?.anthropicThinking
  if (!Array.isArray(blocks)) return []
  return blocks.filter(
    block =>
      (block?.type === 'thinking' &&
        typeof block.thinking === 'string' &&
        typeof block.signature === 'string') ||
      (block?.type === 'redacted_thinking' && typeof block.data === 'string')
  )
}

/** The agent messages in the Anthropic Messages API shape, for a request or its count. */
function anthropicWireMessages(messages) {
  const wire = []

  for (const message of messages) {
    if (message.role === 'tool') {
      const safeContent = toolResultText(message.content)
      // Anthropic takes images inside the tool result itself
      const images = toolImages(message)
      const block = {
        type: 'tool_result',
        tool_use_id: message.toolCallId,
        content:
          images.length > 0
            ? [
                { type: 'text', text: safeContent },
                ...images.map(anthropicImageBlock),
              ]
            : safeContent,
        is_error: Boolean(message.isError),
      }
      const previous = wire.at(-1)
      if (
        previous?.role === 'user' &&
        Array.isArray(previous.content) &&
        previous.content[0]?.type === 'tool_result'
      ) {
        previous.content.push(block)
      } else {
        wire.push({ role: 'user', content: [block] })
      }
      continue
    }

    if (message.role === 'assistant' && message.toolCalls?.length) {
      // With extended thinking, the API rejects a tool-use turn whose thinking
      // blocks (signed, unchanged) are missing, so they go back first
      const content = anthropicThinkingBlocks(message)
      if (message.content)
        content.push({ type: 'text', text: message.content })
      for (const call of message.toolCalls) {
        content.push({
          type: 'tool_use',
          id: call.id,
          name: call.name,
          input: parseCallArgs(call.args),
        })
      }
      wire.push({ role: 'assistant', content })
      continue
    }

    // A message the user sent while tools ran shares the turn of their
    // results, after them, as Claude Code sends it. The API merges
    // consecutive user turns anyway; some gateways reject them instead.
    const imageBlocks =
      message.role === 'user' && Array.isArray(message.images)
        ? message.images.map(anthropicImageBlock)
        : []
    const lastTurn = wire.at(-1)
    if (message.role === 'user' && lastTurn?.role === 'user') {
      if (typeof lastTurn.content === 'string') {
        lastTurn.content = [{ type: 'text', text: lastTurn.content }]
      }
      lastTurn.content.push(...imageBlocks, {
        type: 'text',
        text: message.content || ' ',
      })
      continue
    }

    wire.push({
      role: message.role,
      content:
        imageBlocks.length > 0
          ? [...imageBlocks, { type: 'text', text: message.content || ' ' }]
          : message.content || ' ',
    })
  }
  return wire
}

class AnthropicServerClient {
  constructor({
    apiKey,
    model,
    baseURL,
    baseUrl,
    fetchFn = providerFetch,
    connectTimeoutMs,
    streamIdleTimeoutMs,
    reasoningEffort,
    thinking,
  } = {}) {
    this.apiKey = (apiKey || '').trim()
    this.model = (model || '').trim()
    const url = normalizeProviderBaseUrl('anthropic', baseURL || baseUrl)
    this.baseURL = resolveDockerHostUrl(url)
    this.fetch = fetchFn
    this.connectTimeoutMs =
      connectTimeoutMs ??
      defaultConnectMs()
    this.streamIdleTimeoutMs =
      streamIdleTimeoutMs ??
      defaultIdleMs()
    this.reasoningEffort = reasoningEffortFor('anthropic', reasoningEffort)
    this.thinking = thinkingFor(thinking)
  }

  /**
   * api.anthropic.com takes x-api-key. Compatible endpoints such as Ollama
   * cloud (https://ollama.com) reject it alone and want a bearer token, so
   * any other host gets both.
   */
  headers(extra = {}) {
    const headers = {
      'x-api-key': this.apiKey,
      'anthropic-version': '2023-06-01',
      ...extra,
    }
    if (this.apiKey && !isOfficialHost(this.baseURL, 'api.anthropic.com')) {
      headers.authorization = `Bearer ${this.apiKey}`
    }
    return headers
  }

  /**
   * Exact counts are asked on any base URL of this type but Ollama's, which
   * has no count endpoint and keeps the estimate: a gateway that routes the
   * count endpoint answers, and one that does not is marked unsupported on
   * first failure (see AiAssistContextUsage).
   */
  get exactCountsSupported() {
    return !isOllamaHost(this.baseURL)
  }

  /**
   * The input tokens the API counts for a request: the messages as streamChat
   * sends them, or a one-word user turn when there are none, so the caller
   * can take that base count away. One request, no retry (see
   * AiAssistContextUsage for the fallback to the local count).
   */
  async countTokens({ system = '', messages, tools = [], signal } = {}) {
    const body = {
      model: this.model,
      messages: anthropicWireMessages(messages?.length ? messages : COUNT_BASE_MESSAGES),
    }
    if (system) body.system = system
    if (tools.length) body.tools = tools.map(t => toolWireSpec('anthropic', t))
    const res = await fetchWithRetry(
      `${this.baseURL}/v1/messages/count_tokens`,
      {
        method: 'POST',
        headers: this.headers({ 'content-type': 'application/json' }),
        body: JSON.stringify(body),
        signal,
        providerRequest: true,
      },
      { fetchFn: this.fetch, maxRetries: 0 }
    )
    if (!res.ok) throw await countReplyError('Anthropic count API', res)
    return replyCount(await readJsonReply(res), 'input_tokens', 'Anthropic count API')
  }

  async listModels({ signal } = {}) {
    const headers = this.headers()
    const models = []
    let cursor = null
    for (let page = 0; page < 10; page++) {
      const url = new URL(`${this.baseURL}/v1/models`)
      url.searchParams.set('limit', '1000')
      if (cursor) url.searchParams.set('after_id', cursor)
      const payload = await fetchModelList(
        this.fetch,
        url.toString(),
        headers,
        signal
      )
      for (const entry of Array.isArray(payload?.data) ? payload.data : []) {
        if (entry && typeof entry.id === 'string') {
          const label =
            entry.display_name ||
            entry.name ||
            entry.title ||
            entry.description ||
            entry.id
          models.push({ id: entry.id, label, ...parseModelLimits(entry) })
        }
      }
      if (!payload?.has_more || !payload?.last_id) break
      cursor = payload.last_id
    }
    return models
  }

  async *streamChat({
    system,
    messages,
    maxTokens = 8192,
    tools = [],
    cacheHints,
    toolChoice,
    signal,
  }) {
    const timeouts = withRequestTimeouts(signal, {
      connectMs: this.connectTimeoutMs,
      idleMs: this.streamIdleTimeoutMs,
    })

    const ephemeral = cacheControlValue()
    const systemField = anthropicSystemField(system, cacheHints)

    const wire = anthropicWireMessages(messages)

    // `cacheHints.lastStableMessage` is an index into the agent messages and
    // is not valid on `wire`; the breakpoints are placed on `wire` directly.
    if (cacheHints) {
      markMessageCacheBreakpoints(wire)
    }

    const isClaude37 =
      this.model.includes('claude-3-7') ||
      this.model.includes('claude-3.7') ||
      (this.model.includes('claude') && this.model.includes('thinking'))
    const effectiveMaxTokens = maxTokens
    let thinkingPayload = null
    // None is a switch on this API, not a valid output_config.effort.
    const disabled = this.reasoningEffort === 'none'
    const effort = disabled || this.thinking === false ? null : this.reasoningEffort
    if (disabled) {
      thinkingPayload = { type: 'disabled' }
    } else if (this.thinking || effort) {
      if (!isClaude37) {
        thinkingPayload = { type: 'adaptive' }
      } else if (maxTokens > 1024) {
        thinkingPayload = { type: 'enabled', budget_tokens: Math.min(4096, maxTokens - 1) }
      }
    }

    let wireTools = undefined
    if (tools?.length) {
      wireTools = tools.map((t, index) => ({
        ...toolWireSpec('anthropic', t),
        ...(cacheHints?.cacheTools && index === tools.length - 1
          ? { cache_control: ephemeral }
          : {}),
      }))
    }

    const payload = {
      model: this.model,
      system: systemField,
      messages: wire,
      max_tokens: effectiveMaxTokens,
      stream: true,
      ...(thinkingPayload ? { thinking: thinkingPayload } : {}),
      ...(effort ? { output_config: { effort } } : {}),
      ...(wireTools ? { tools: wireTools } : {}),
      // Tools stay in the request so the cached prefix is unchanged; 'none'
      // only forbids calling them on this request
      ...(wireTools && toolChoice === 'none'
        ? { tool_choice: { type: 'none' } }
        : {}),
    }

    let res
    try {
      res = await fetchWithRetry(
        `${this.baseURL}/v1/messages`,
        {
          method: 'POST',
          headers: this.headers({ 'content-type': 'application/json' }),
          body: JSON.stringify(payload),
          signal: timeouts.signal,
          providerRequest: true,
        },
        { fetchFn: this.fetch, maxRetries: 0 }
      )
    } catch (err) {
      timeouts.checkAbortReason()
      throw err
    } finally {
      timeouts.clearConnectTimeout()
    }

    if (!res.ok) {
      let msg = `Anthropic API error (${res.status})`
      let code =
        res.status === 401 || res.status === 403
          ? 'providerAuth'
          : 'providerError'
      const retry = httpRetryFields(res)
      try {
        timeouts.resetIdleTimer()
        const body = await readJsonReply(res)
        if (body?.error?.message) msg = providerErrorText(body.error.message)
        if (body?.error?.type === 'authentication_error') code = 'providerAuth'
      } catch (err) {
        timeouts.checkAbortReason()
        if (err.name === 'AbortError' || err.code === 'aborted') throw err
      } finally {
        timeouts.clearAllTimeouts()
      }
      throw new ProviderError(msg, {
        status: res.status,
        code,
        ...retry,
      })
    }

    let activeTool = null
    let truncated = false
    let finished = false
    // Thinking blocks are kept whole (with their signatures) for the next turn
    let thinkingBlock = null
    const thinkingBlocks = []
    // message_start carries the input counts, message_delta the output count
    let reported = null
    try {
      timeouts.resetIdleTimer()
      for await (const data of parseSseLines(res.body, () =>
        timeouts.resetIdleTimer()
      )) {
        timeouts.resetIdleTimer()
        if (data === '[DONE]') break
        let parsed
        try {
          parsed = JSON.parse(data)
        } catch {
          continue
        }

        if (parsed.type === 'message_start') {
          reported = { ...reported, ...parsed.message?.usage }
        } else if (parsed.type === 'message_delta' && parsed.usage) {
          reported = { ...reported, ...parsed.usage }
        }

        if (parsed.type === 'error') {
          throw new ProviderError(
            providerErrorText(parsed.error?.message) || 'Anthropic stream error',
            {
              code:
                parsed.error?.type === 'authentication_error'
                  ? 'providerAuth'
                  : 'providerError',
              status: streamErrorStatus(parsed.error?.type),
            }
          )
        }

        if (parsed.type === 'content_block_start') {
          const block = parsed.content_block
          if (block?.type === 'tool_use') {
            activeTool = {
              id: block.id,
              name: block.name,
              rawArgs: '',
            }
          } else if (block?.type === 'thinking') {
            thinkingBlock = { type: 'thinking', thinking: '', signature: '' }
          } else if (block?.type === 'redacted_thinking') {
            thinkingBlocks.push({ type: 'redacted_thinking', data: block.data })
          }
        } else if (parsed.type === 'content_block_delta') {
          const delta = parsed.delta
          if (delta?.type === 'thinking_delta') {
            if (thinkingBlock) thinkingBlock.thinking += delta.thinking ?? ''
            yield { type: 'thinking', text: delta.thinking }
          } else if (delta?.type === 'signature_delta') {
            if (thinkingBlock) thinkingBlock.signature += delta.signature ?? ''
          } else if (delta?.type === 'text_delta') {
            yield { type: 'text', text: delta.text }
          } else if (delta?.type === 'input_json_delta' && activeTool) {
            activeTool.rawArgs += delta.partial_json ?? ''
          }
        } else if (parsed.type === 'content_block_stop') {
          if (thinkingBlock) {
            thinkingBlocks.push(thinkingBlock)
            thinkingBlock = null
          } else if (activeTool) {
            yield anthropicToolCall(activeTool)
            activeTool = null
          }
        } else if (parsed.type === 'message_delta') {
          const reason = parsed.delta?.stop_reason
          if (reason === 'max_tokens') truncated = true
          // A refusal is the model's answer, not a fault to retry
          if (reason === 'refusal') {
            throw new ProviderError('The model declined to answer this request.', {
              code: 'providerRefused',
              shouldRetry: false,
            })
          }
          // pause_turn is for server-side tools, which this module does not run
          if (reason === 'pause_turn') {
            throw new ProviderError('The provider paused the reply, which is not supported.', {
              code: 'providerPaused',
              shouldRetry: false,
            })
          }
        } else if (parsed.type === 'message_stop') {
          finished = true
          break
        }
      }
    } catch (err) {
      timeouts.checkAbortReason()
      throw err
    } finally {
      timeouts.clearAllTimeouts()
    }

    if (!finished) throw truncatedStreamError('Anthropic')

    if (activeTool) {
      yield anthropicToolCall(activeTool)
    }
    if (thinkingBlocks.length > 0) {
      yield {
        type: 'providerState',
        provider: 'anthropic',
        anthropicThinking: thinkingBlocks,
      }
    }

    if (reported) {
      yield* usageChunks({
        inputTokens: reported.input_tokens,
        outputTokens: reported.output_tokens,
        cacheReadTokens: reported.cache_read_input_tokens,
        cacheCreationTokens: reported.cache_creation_input_tokens,
      })
    }

    if (truncated) yield { type: 'stop', reason: 'max_tokens' }
  }
}

/**
 * OpenAI-only request fields go only to OpenAI's own API. Compatible gateways
 * and local servers reject or mishandle fields they do not know.
 */
export function isOfficialOpenAiUrl(url) {
  return isOfficialHost(url, 'api.openai.com')
}

/** Groups requests for OpenAI's cache routing without sending the raw key. */
export function promptCacheKey(key) {
  return crypto
    .createHash('sha256')
    .update(String(key))
    .digest('hex')
    .slice(0, 32)
}

/**
 * The agent messages as Responses API input items, for a request or its count.
 * Reasoning items go back only to OpenAI itself (`official`).
 */
function responsesInput(messages, official) {
  const imageTurns = toolImageTurns(messages)
  return messages.flatMap((m, index) => {
    if (m.role === 'tool') {
      const output =
        typeof m.content === 'string'
          ? m.content
          : JSON.stringify(m.content ?? {})
      const result = {
        type: 'function_call_output',
        call_id: m.toolCallId,
        output: toolResultText(output),
      }
      const shown = imageTurns.get(index)
      return shown
        ? [
            result,
            {
              role: 'user',
              content: [
                { type: 'input_text', text: imageTurnLabel(shown) },
                ...shown.map(({ image }) => openAiImagePart(image)),
              ],
            },
          ]
        : [result]
    }
    if (m.toolCalls?.length) {
      return [
        ...(official && Array.isArray(m.providerState?.openAiReasoning)
          ? m.providerState.openAiReasoning.filter(
              item =>
                item?.type === 'reasoning' &&
                typeof item.encrypted_content === 'string',
            )
          : []),
        ...(m.content ? [{ role: 'assistant', content: m.content }] : []),
        ...m.toolCalls.map(tc => ({
          type: 'function_call',
          call_id: tc.id,
          name: tc.name,
          arguments: JSON.stringify(parseCallArgs(tc.args)),
        })),
      ]
    }
    if (m.role === 'user' && m.images?.length) {
      return [
        {
          role: 'user',
          content: [
            ...m.images.map(openAiImagePart),
            { type: 'input_text', text: m.content || '' },
          ],
        },
      ]
    }
    return [{ role: m.role, content: m.content || '' }]
  })
}

// Where a model's limits were found, per base URL and model (per base URL for a
// native source), so the next lookup is one request. 'none' expires: the model may be loaded or configured later.
const limitSources = new Map()
const LIMIT_SOURCES_MAX = 64
const LIMIT_NONE_MS = 60 * 60 * 1000
// Under the capacity lookup's own 2.5 s, which the catalog request shares
const LIMIT_PROBE_MS = 1500

export function clearModelLimitSources() {
  limitSources.clear()
}

function rememberLimitSource(key, name) {
  limitSources.delete(key)
  if (limitSources.size >= LIMIT_SOURCES_MAX) {
    limitSources.delete(limitSources.keys().next().value)
  }
  limitSources.set(key, {
    name,
    until: name === 'none' ? Date.now() + LIMIT_NONE_MS : Infinity,
  })
}

// Servers outside the OpenAI API, probed after the catalog, in the order they win.
// A `native` route exists on one kind of server only, so an answer identifies it
// even while the model is not loaded.
const rootUrl = baseURL => baseURL.replace(/\/v1$/, '')
const LIMIT_SOURCES = [
  {
    // CLIProxyAPI switches to the Anthropic listing only when asked with this header
    name: 'catalog',
    url: client => `${client.baseURL}/models?limit=1000`,
    headers: client => ({
      ...client._getHeaders(),
      ...(client.apiKey && { 'x-api-key': client.apiKey }),
      'anthropic-version': '2023-06-01',
    }),
    list: payload => payload?.data,
    row: entry => ({ ids: [entry?.id], limits: parseModelLimits(entry) }),
  },
  {
    // Only loaded instances: the model maximum is not what is loaded
    name: 'lmstudio',
    native: true,
    url: client => `${rootUrl(client.baseURL)}/api/v1/models`,
    headers: client => client._getHeaders(),
    list: payload => payload?.models,
    row: model => {
      const loaded = model?.loaded_instances ?? []
      return {
        ids: [model?.key, ...loaded.map(instance => instance?.id)],
        limits: parseModelLimits({
          context_length: reportedLimit(
            ...loaded.map(instance => instance?.config?.context_length)
          ),
          capabilities: model?.capabilities,
        }),
      }
    },
  },
  {
    // The context loaded now; /api/show would report the model maximum
    name: 'ollama',
    native: true,
    url: client => `${rootUrl(client.baseURL)}/api/ps`,
    headers: client => client._getHeaders(),
    list: payload => payload?.models,
    row: model => ({
      ids: [model?.name, model?.model],
      limits: parseModelLimits({ context_length: model?.context_length }),
    }),
  },
]

// Limits by exact id from one source, or null when it fails, times out or
// answers in another shape.
async function probeLimitSource(client, source, signal) {
  const probeSignal = AbortSignal.any(
    [signal, AbortSignal.timeout(LIMIT_PROBE_MS)].filter(Boolean)
  )
  try {
    const payload = await fetchModelList(
      client.fetch,
      source.url(client),
      source.headers(client),
      probeSignal
    )
    const list = source.list(payload)
    if (!Array.isArray(list)) return null
    const byId = new Map()
    for (const { ids, limits } of list.map(source.row)) {
      for (const id of ids) {
        if (typeof id === 'string' && id && !byId.has(id)) byId.set(id, limits)
      }
    }
    return byId
  } catch (err) {
    if (signal?.aborted) throw err
    return null
  }
}

// Fills only the fields the catalog row lacks; ids are never changed.
function fillLimits(row, found) {
  for (const field of ['contextWindow', 'maxOutputTokens', 'supportsImages']) {
    if (!row[field] && found?.[field]) row[field] = found[field]
  }
}

export class OpenAiServerClient {
  constructor({
    apiKey,
    model,
    baseURL,
    baseUrl,
    fetchFn = providerFetch,
    connectTimeoutMs,
    streamIdleTimeoutMs,
    reasoningEffort,
  } = {}) {
    this.apiKey = (apiKey || '').trim()
    this.model = (model || '').trim()
    const url = normalizeProviderBaseUrl('openai', baseURL || baseUrl)
    this.baseURL = resolveDockerHostUrl(url)
    this.fetch = fetchFn
    this.connectTimeoutMs = connectTimeoutMs ?? defaultConnectMs()
    this.streamIdleTimeoutMs = streamIdleTimeoutMs ?? defaultIdleMs()
    this.reasoningEffort = reasoningEffortFor('openai', reasoningEffort)
  }

  _getHeaders() {
    return {
      Authorization: `Bearer ${this.apiKey}`,
      'content-type': 'application/json',
    }
  }

  // baseURL is the configured base URL (see normalizeProviderBaseUrl)
  _getChatEndpoint() {
    return `${this.baseURL}/responses`
  }

  _getModelsEndpoint() {
    return `${this.baseURL}/models`
  }

  /** Exact counts are asked on any base URL of this type but Ollama's (see the Anthropic client). */
  get exactCountsSupported() {
    return !isOllamaHost(this.baseURL)
  }

  /**
   * The input tokens the Responses API counts for a request
   * (POST /responses/input_tokens; see the Anthropic client). A compatible
   * server may lack that route: then the Anthropic count route is asked, and
   * remembered for its base URL so later counts make one request.
   */
  async countTokens({ system = '', messages, tools = [], signal } = {}) {
    const countMessages = messages?.length ? messages : COUNT_BASE_MESSAGES
    const official = isOfficialOpenAiUrl(this.baseURL)
    const responsesBody = {
      model: this.model,
      input: responsesInput(countMessages, official),
      ...(system ? { instructions: system } : {}),
      ...(tools.length ? { tools: tools.map(t => toolWireSpec('openai', t)) } : {}),
    }
    const responsesCount = () =>
      this._postCount(
        `${this.baseURL}/responses/input_tokens`,
        responsesBody,
        this._getHeaders(),
        signal
      )
    if (official) return responsesCount()
    if (!messagesCountBaseUrls.has(this.baseURL)) {
      try {
        return await responsesCount()
      } catch (err) {
        if (!isCountUnsupported(err)) throw err
      }
    }
    // Anthropic's headers: a key goes as Bearer and as x-api-key, both optional
    const headers = { 'content-type': 'application/json', 'anthropic-version': '2023-06-01' }
    if (this.apiKey) {
      headers.Authorization = `Bearer ${this.apiKey}`
      headers['x-api-key'] = this.apiKey
    }
    try {
      const count = await this._postCount(
        `${this.baseURL}/messages/count_tokens`,
        {
          model: this.model,
          messages: anthropicWireMessages(countMessages),
          ...(system ? { system } : {}),
          ...(tools.length ? { tools: tools.map(t => toolWireSpec('anthropic', t)) } : {}),
        },
        headers,
        signal
      )
      rememberMessagesCountRoute(this.baseURL)
      return count
    } catch (err) {
      if (isCountUnsupported(err)) messagesCountBaseUrls.delete(this.baseURL)
      throw err
    }
  }

  async _postCount(url, body, headers, signal) {
    const res = await fetchWithRetry(
      url,
      {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal,
        providerRequest: true,
      },
      { fetchFn: this.fetch, maxRetries: 0 }
    )
    if (!res.ok) throw await countReplyError('OpenAI count API', res)
    return replyCount(await readJsonReply(res), 'input_tokens', 'OpenAI count API')
  }

  async listModels({ signal } = {}) {
    const rows = await this._listWithLimits(signal)
    return rows.sort((a, b) => a.label.localeCompare(b.label))
  }

  // Step 1: the catalog. `stop` when it already reports what the selected model needs.
  async _catalog(signal) {
    const payload = await fetchModelList(
      this.fetch,
      this._getModelsEndpoint(),
      this._getHeaders(),
      signal,
    )
    const data = Array.isArray(payload?.data) ? payload.data : []
    const rows = data
      .filter(entry => entry && typeof entry.id === 'string')
      .map(entry => ({
        id: entry.id,
        label:
          entry.name ||
          entry.display_name ||
          entry.title ||
          entry.description ||
          entry.id,
        ...parseModelLimits(entry),
      }))
    const selected = rows.find(row => row.id === this.model)
    // vLLM and llama.cpp put their limits in this same reply
    const reports = data.some(entry =>
      ['vllm', 'llamacpp'].includes(entry?.owned_by)
    )
    const stop =
      !rows.length ||
      reports ||
      (selected ? !!selected.contextWindow : rows.some(row => row.contextWindow))
    return { rows, stop }
  }

  // Step 2 is skipped for api.openai.com, which never reports limits.
  async _listWithLimits(signal) {
    const { rows, stop } = await this._catalog(signal)
    if (!stop && !isOfficialOpenAiUrl(this.baseURL)) {
      await this._fillLimits(rows, signal)
    }
    return rows
  }

  get _limitKey() {
    return `${this.baseURL}|${this.model}`
  }

  // Step 2: every source at once. The one that knows the selected model is remembered.
  async _fillLimits(rows, signal) {
    const probes = await Promise.all(
      LIMIT_SOURCES.map(source => probeLimitSource(this, source, signal))
    )
    const answered =
      LIMIT_SOURCES.find((source, i) => probes[i]?.get(this.model)?.contextWindow) ??
      LIMIT_SOURCES.find((source, i) => source.native && probes[i])
    rememberLimitSource(
      answered?.native ? this.baseURL : this._limitKey,
      answered?.name ?? 'none'
    )
    for (const row of rows) {
      for (const probe of probes) fillLimits(row, probe?.get(row.id))
    }
  }

  async getModelLimits({ signal } = {}) {
    // api.openai.com never reports limits, so it is not asked at all.
    if (isOfficialOpenAiUrl(this.baseURL)) return undefined
    const known = limitSources.get(this.baseURL) ?? limitSources.get(this._limitKey)
    let rows
    if (known?.name === 'none' && known.until > Date.now()) {
      rows = (await this._catalog(signal)).rows
    } else {
      const source = LIMIT_SOURCES.find(({ name }) => name === known?.name)
      const found = source && (await probeLimitSource(this, source, signal))
      if (found) return found.get(this.model)
      rows = await this._listWithLimits(signal)
    }
    return rows.find(row => row.id === this.model)
  }

  async *streamChat({
    system,
    messages,
    maxTokens = 8192,
    tools = [],
    cacheHints,
    toolChoice,
    signal,
  }) {
    const timeouts = withRequestTimeouts(signal, {
      connectMs: this.connectTimeoutMs,
      idleMs: this.streamIdleTimeoutMs,
    })
    const official = isOfficialOpenAiUrl(this.baseURL)
    const input = responsesInput(messages, official)
    const payload = {
      model: this.model,
      input,
      stream: true,
      store: false,
      max_output_tokens: maxTokens,
      ...(system ? { instructions: system } : {}),
      // Stateless OpenAI tool continuations need the preceding reasoning items.
      ...(official && tools.length
        ? { include: ['reasoning.encrypted_content'] }
        : {}),
      ...(this.reasoningEffort
        ? {
            reasoning:
              this.reasoningEffort === 'none' && !official
                ? { enabled: false }
                : { effort: this.reasoningEffort },
          }
        : {}),
      ...(official && cacheHints?.cacheKey
        ? { prompt_cache_key: promptCacheKey(cacheHints.cacheKey) }
        : {}),
      ...(tools.length
        ? { tools: tools.map(t => toolWireSpec('openai', t)) }
        : {}),
      ...(tools.length && toolChoice === 'none' ? { tool_choice: 'none' } : {}),
    }
    let res
    try {
      res = await fetchWithRetry(
        this._getChatEndpoint(),
        {
          method: 'POST',
          headers: this._getHeaders(),
          body: JSON.stringify(payload),
          signal: timeouts.signal,
          providerRequest: true,
        },
        { fetchFn: this.fetch, maxRetries: 0 },
      )
      if (!res.ok) throw await openAiError(res)
    } catch (err) {
      timeouts.clearAllTimeouts()
      timeouts.checkAbortReason()
      throw err
    } finally {
      timeouts.clearConnectTimeout()
    }

    const thinkParser = new StreamingThinkParser()
    const calls = new Map()
    let terminal
    try {
      timeouts.resetIdleTimer()
      for await (const data of parseSseLines(res.body, () =>
        timeouts.resetIdleTimer(),
      )) {
        if (data === '[DONE]') break
        let event
        try {
          event = JSON.parse(data)
        } catch {
          continue
        }
        if (
          event.type === 'response.failed' ||
          event.type === 'error' ||
          event.error
        ) {
          const error = event.response?.error ?? event.error ?? event
          throw new ProviderError(
            providerErrorText(error.message ?? error) || 'OpenAI stream error',
            {
              code: 'providerError',
              status:
                typeof error.code === 'number'
                  ? error.code
                  : streamErrorStatus(error.code ?? error.type),
            },
          )
        }
        if (
          event.type === 'response.output_text.delta' ||
          event.type === 'response.refusal.delta'
        ) {
          yield* thinkParser.feed(event.delta || '')
        } else if (
          event.type === 'response.reasoning_text.delta' ||
          event.type === 'response.reasoning_summary_text.delta'
        ) {
          if (event.delta) yield { type: 'thinking', text: event.delta }
        } else if (
          event.type === 'response.output_item.done' &&
          event.item?.type === 'function_call'
        ) {
          calls.set(event.item.call_id, event.item)
        } else if (
          event.type === 'response.completed' ||
          event.type === 'response.incomplete'
        ) {
          terminal = event
          break
        }
      }
    } catch (err) {
      timeouts.checkAbortReason()
      throw err
    } finally {
      timeouts.clearAllTimeouts()
    }
    if (!terminal) throw truncatedStreamError('OpenAI')
    const response = terminal.response
    if (response?.incomplete_details?.reason === 'content_filter') {
      throw new ProviderError('The provider blocked this reply.', {
        code: 'providerBlocked',
        shouldRetry: false,
      })
    }
    yield* thinkParser.flush()
    for (const item of response?.output ?? []) {
      if (item.type === 'function_call') calls.set(item.call_id, item)
    }
    if (official && calls.size) {
      const items = response?.output?.filter(
        item => item.type === 'reasoning' && item.encrypted_content,
      )
      if (items?.length)
        yield {
          type: 'providerState',
          provider: 'openai',
          openAiReasoning: items,
        }
    }
    for (const call of calls.values()) {
      if (call.status !== 'incomplete')
        yield {
          type: 'tool_call',
          id: call.call_id,
          name: call.name,
          args: safeParseToolArgs(call.arguments),
        }
    }
    if (response?.usage) yield* usageChunks(openAiUsage(response.usage))
    if (terminal.type === 'response.incomplete')
      yield { type: 'stop', reason: 'max_tokens' }
  }
}

/**
 * A picture for a Gemini request. Gemini 3 and later take a per-part media
 * resolution; the field name follows the generateContent REST shape and is not
 * yet confirmed against the live API (see AiAssistImagePolicy.mjs).
 */
function geminiImagePart(image) {
  const part = { inlineData: { mimeType: image.mediaType, data: image.data } }
  if (image.mediaResolution) {
    part.mediaResolution = { level: 'MEDIA_RESOLUTION_HIGH' }
  }
  return part
}

export function toGeminiContents(messages) {
  const contents = []
  let pendingImageParts = []

  for (const [index, message] of messages.entries()) {
    if (message.role === 'tool') {
      let responseObj
      if (typeof message.content === 'string') {
        try {
          const parsed = JSON.parse(message.content)
          responseObj =
            parsed !== null &&
            typeof parsed === 'object' &&
            !Array.isArray(parsed)
              ? parsed
              : { output: parsed }
        } catch {
          responseObj = { output: message.content }
        }
      } else if (
        message.content !== null &&
        typeof message.content === 'object' &&
        !Array.isArray(message.content)
      ) {
        responseObj = message.content
      } else {
        responseObj = { output: message.content ?? '' }
      }

      const part = {
        functionResponse: {
          name: message.name || 'tool',
          response: responseObj,
        },
      }
      const prev = contents.at(-1)
      if (prev && prev.role === 'user') {
        prev.parts.push(part)
      } else {
        contents.push({ role: 'user', parts: [part] })
      }
      // Images go after the step's last function response, in the same turn,
      // so parallel responses stay together in the order of their calls.
      for (const image of toolImages(message)) {
        pendingImageParts.push(geminiImagePart(image))
      }
      if (messages[index + 1]?.role !== 'tool' && pendingImageParts.length) {
        contents.at(-1).parts.push(...pendingImageParts)
        pendingImageParts = []
      }
      continue
    }

    if (message.role === 'assistant') {
      const parts = []
      if (message.content) {
        parts.push({ text: message.content })
      }
      if (message.toolCalls?.length) {
        for (const tc of message.toolCalls) {
          // The signature is a sibling of functionCall in the part, as sent
          parts.push({
            functionCall: {
              name: tc.name,
              args: parseCallArgs(tc.args),
            },
            ...(typeof tc.thoughtSignature === 'string'
              ? { thoughtSignature: tc.thoughtSignature }
              : {}),
          })
        }
      }
      if (parts.length > 0) {
        contents.push({ role: 'model', parts })
      }
      continue
    }

    // role === 'user'
    const parts = [
      ...(Array.isArray(message.images)
        ? message.images.map(geminiImagePart)
        : []),
      { text: message.content || ' ' },
    ]
    const prev = contents.at(-1)
    if (prev && prev.role === 'user') {
      prev.parts.push(...parts)
    } else {
      contents.push({ role: 'user', parts })
    }
  }

  return contents
}

/** A Gemini model id as a URL path segment, without its `models/` prefix. */
function geminiModelSegment(model) {
  return encodeURIComponent(model.replace(/^models\//, ''))
    .replace(/\(/g, '%28')
    .replace(/\)/g, '%29')
}

/**
 * Google Gemini native REST API (v1beta) client.
 * Calls `POST /models/{model}:streamGenerateContent?alt=sse` directly with native
 * contents, systemInstruction, thinkingConfig, and functionDeclarations schemas.
 */
export class GoogleServerClient {
  constructor({
    apiKey,
    model,
    baseURL,
    baseUrl,
    fetchFn = providerFetch,
    connectTimeoutMs,
    streamIdleTimeoutMs,
    reasoningEffort,
    thinking,
  } = {}) {
    this.apiKey = (apiKey || '').trim()
    this.model = (model || 'gemini-2.0-flash').trim()
    const url = normalizeProviderBaseUrl('google', baseURL || baseUrl)
    this.baseURL = resolveDockerHostUrl(url)
    this.fetch = fetchFn
    this.connectTimeoutMs =
      connectTimeoutMs ??
      defaultConnectMs()
    this.streamIdleTimeoutMs =
      streamIdleTimeoutMs ??
      defaultIdleMs()
    this.reasoningEffort = reasoningEffortFor('google', reasoningEffort)
    this.thinking = thinkingFor(thinking)
  }

  /** Exact counts are asked on any base URL of this type (see the Anthropic client). */
  get exactCountsSupported() {
    return true
  }

  /**
   * The total tokens the API counts for a request (see the Anthropic client).
   */
  async countTokens({ system = '', messages, tools = [], signal } = {}) {
    const model = this.model.replace(/^models\//, '')
    const generateContentRequest = {
      model: `models/${model}`,
      contents: toGeminiContents(messages?.length ? messages : COUNT_BASE_MESSAGES),
    }
    if (system) {
      generateContentRequest.systemInstruction = { parts: [{ text: system }] }
    }
    if (tools.length) {
      generateContentRequest.tools = [
        { functionDeclarations: tools.map(t => toolWireSpec('google', t)) },
      ]
    }
    const res = await fetchWithRetry(
      `${this.baseURL}/models/${geminiModelSegment(this.model)}:countTokens`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-goog-api-key': this.apiKey,
        },
        body: JSON.stringify({ generateContentRequest }),
        signal,
        providerRequest: true,
      },
      { fetchFn: this.fetch, maxRetries: 0 }
    )
    if (!res.ok) throw await countReplyError('Google count API', res)
    return replyCount(await readJsonReply(res), 'totalTokens', 'Google count API')
  }

  async getModelLimits({ signal } = {}) {
    // The selected model may not be on the first page of the catalog.
    const id = this.model.replace(/^models\//, '')
    const row = await fetchModelList(this.fetch, `${this.baseURL}/models/${encodeURIComponent(id)}`,
      { 'x-goog-api-key': this.apiKey }, signal)
    return row?.name === `models/${id}` ? parseModelLimits(row) : undefined
  }

  async listModels({ signal } = {}) {
    // Gemini returns 50 models per page unless asked for more (max 1000).
    const rows = []
    let pageToken = null
    for (let page = 0; page < 10; page++) {
      const url = new URL(`${this.baseURL}/models`)
      url.searchParams.set('pageSize', '1000')
      if (pageToken) url.searchParams.set('pageToken', pageToken)
      const payload = await fetchModelList(
        this.fetch,
        url.toString(),
        { 'x-goog-api-key': this.apiKey },
        signal
      )
      if (Array.isArray(payload?.models)) rows.push(...payload.models)
      pageToken = payload?.nextPageToken
      if (!pageToken) break
    }
    return rows
      .filter(
        m =>
          m &&
          Array.isArray(m.supportedGenerationMethods) &&
          m.supportedGenerationMethods.includes('generateContent')
      )
      .map(m => {
        const id = (m.name || '').replace(/^models\//, '')
        return {
          id,
          label: m.displayName || id,
          ...parseModelLimits(m),
        }
      })
      .sort((a, b) => a.id.localeCompare(b.id))
  }

  async *streamChat({
    system,
    messages,
    maxTokens = 8192,
    tools = [],
    toolChoice,
    signal,
  }) {
    const timeouts = withRequestTimeouts(signal, {
      connectMs: this.connectTimeoutMs,
      idleMs: this.streamIdleTimeoutMs,
    })

    const cleanModel = geminiModelSegment(this.model)
    const url = `${this.baseURL}/models/${cleanModel}:streamGenerateContent?alt=sse`

    const contents = toGeminiContents(messages)
    const isThinkingModel =
      cleanModel.includes('thinking') ||
      cleanModel.includes('2.5') ||
      cleanModel.includes('pro')

    // Gemini 3 Pro bottoms out at low; Flash supports minimal.
    const off = this.reasoningEffort === 'none' || this.thinking === false
    const effort = off ? 'minimal' : this.reasoningEffort
    const thinkingConfig = effort
      ? {
          includeThoughts: !off,
          ...(cleanModel.includes('2.5')
            ? { thinkingBudget: geminiThinkingBudget(effort, cleanModel) }
            : { thinkingLevel: off && cleanModel.includes('pro') ? 'low' : effort }),
        }
      : this.thinking && isThinkingModel
        ? { includeThoughts: true }
        : null

    const payload = {
      contents,
      generationConfig: {
        maxOutputTokens: maxTokens,
        temperature: 0.2,
        ...(thinkingConfig ? { thinkingConfig } : {}),
      },
    }

    if (system) {
      payload.systemInstruction = {
        parts: [{ text: system }],
      }
    }

    if (tools?.length) {
      payload.tools = [
        {
          functionDeclarations: tools.map(t => toolWireSpec('google', t)),
        },
      ]
      if (toolChoice === 'none') {
        payload.toolConfig = { functionCallingConfig: { mode: 'NONE' } }
      }
    }

    const headers = {
      'content-type': 'application/json',
      'x-goog-api-key': this.apiKey,
    }

    let res
    try {
      res = await fetchWithRetry(
        url,
        {
          method: 'POST',
          headers,
          body: JSON.stringify(payload),
          signal: timeouts.signal,
          providerRequest: true,
        },
        { fetchFn: this.fetch, maxRetries: 0 }
      )
    } catch (err) {
      timeouts.checkAbortReason()
      throw err
    } finally {
      timeouts.clearConnectTimeout()
    }

    if (!res.ok) {
      let msg = `Google Gemini API error (${res.status})`
      let code =
        res.status === 401 || res.status === 403
          ? 'providerAuth'
          : 'providerError'
      const retry = httpRetryFields(res)
      try {
        timeouts.resetIdleTimer()
        const body = await readJsonReply(res)
        if (body?.error?.message) msg = providerErrorText(body.error.message)
        if (
          body?.error?.status === 'UNAUTHENTICATED' ||
          body?.error?.status === 'PERMISSION_DENIED'
        ) {
          code = 'providerAuth'
        }
      } catch (err) {
        timeouts.checkAbortReason()
        if (err.name === 'AbortError' || err.code === 'aborted') throw err
      } finally {
        timeouts.clearAllTimeouts()
      }
      throw new ProviderError(providerErrorText(msg), {
        status: res.status,
        code,
        ...retry,
      })
    }

    const thinkParser = new StreamingThinkParser()
    let toolCallIndex = 0
    let truncated = false
    let finished = false
    let reported = null

    try {
      timeouts.resetIdleTimer()
      for await (const data of parseSseLines(res.body, () =>
        timeouts.resetIdleTimer()
      )) {
        timeouts.resetIdleTimer()
        if (data === '[DONE]') break
        let parsed
        try {
          parsed = JSON.parse(data)
        } catch {
          continue
        }

        if (parsed.error) {
          throw new ProviderError(
            typeof parsed.error === 'string'
              ? providerErrorText(parsed.error)
              : providerErrorText(parsed.error.message) || 'Gemini error',
            {
              code: 'providerError',
              // Google's error body carries the HTTP status as a number
              status:
                typeof parsed.error?.code === 'number'
                  ? parsed.error.code
                  : undefined,
            }
          )
        }

        // Counted on every chunk, the last one to carry it wins
        if (parsed.usageMetadata) reported = parsed.usageMetadata

        if (parsed.promptFeedback?.blockReason) {
          throw new ProviderError('The provider blocked this request.', {
            code: 'providerBlocked',
            shouldRetry: false,
          })
        }

        // The finish reason can ride on a chunk with no parts, so it is read first
        const candidate = parsed.candidates?.[0]
        const parts = candidate?.content?.parts
        const partList = Array.isArray(parts) ? parts : []

        for (const part of partList) {
          if (part.thought) {
            yield { type: 'thinking', text: part.text || '' }
            continue
          }

          if (part.text) {
            for (const item of thinkParser.feed(part.text)) {
              yield item
            }
          }

          if (part.functionCall) {
            toolCallIndex++
            const id = `call_gemini_${Date.now()}_${toolCallIndex}`
            yield {
              type: 'tool_call',
              id,
              name: part.functionCall.name,
              args: part.functionCall.args || {},
              // Gemini 3 wants this signature sent back with the call
              ...(typeof part.thoughtSignature === 'string'
                ? { thoughtSignature: part.thoughtSignature }
                : {}),
            }
          }
        }

        if (candidate?.finishReason) {
          if (candidate.finishReason === 'MAX_TOKENS') truncated = true
          if (BLOCKED_FINISH_REASONS.has(candidate.finishReason)) {
            throw new ProviderError(
              `The provider stopped the reply (${candidate.finishReason}).`,
              { code: 'providerBlocked', shouldRetry: false }
            )
          }
          finished = true
          break
        }
      }
    } catch (err) {
      timeouts.checkAbortReason()
      throw err
    } finally {
      timeouts.clearAllTimeouts()
    }

    if (!finished) throw truncatedStreamError('Gemini')

    for (const item of thinkParser.flush()) {
      yield item
    }

    if (reported) {
      // promptTokenCount includes the cached part; thoughts bill as output
      const cached = Number(reported.cachedContentTokenCount) || 0
      yield* usageChunks({
        inputTokens: Math.max(
          0,
          (Number(reported.promptTokenCount) || 0) - cached
        ),
        outputTokens:
          (Number(reported.candidatesTokenCount) || 0) +
          (Number(reported.thoughtsTokenCount) || 0),
        cacheReadTokens: cached,
        reasoningTokens: reported.thoughtsTokenCount,
      })
    }

    if (truncated) yield { type: 'stop', reason: 'max_tokens' }
  }
}

/**
 * `baseURL|model` pairs that answered "does not support thinking". Sending
 * think: true to such a model is an HTTP 400, so after the first refusal the
 * flag is left out for that model.
 */
const ollamaThinkUnsupported = new Set()
// Cleared past this many, so user-chosen model names cannot grow it forever
const OLLAMA_THINK_UNSUPPORTED_MAX = 500

async function ollamaErrorMessage(res) {
  let msg = `Ollama error (${res.status})`
  try {
    const json = await readJsonReply(res)
    if (json?.error) {
      msg = providerErrorText(
        typeof json.error === 'string' ? json.error : json.error.message
      ) || msg
    }
  } catch {}
  return msg
}

// Ollama's header wait covers loading the model, so it gets this many times the connect limit
const OLLAMA_HEADER_TIMEOUT_FACTOR = 2

export class OllamaServerClient {
  constructor({
    apiKey,
    model,
    baseURL,
    baseUrl,
    fetchFn = providerFetch,
    connectTimeoutMs,
    streamIdleTimeoutMs,
    reasoningEffort,
    thinking,
  } = {}) {
    this.apiKey = (apiKey || '').trim()
    this.model = (model || '').trim()
    const url = normalizeProviderBaseUrl('ollama', baseURL || baseUrl)
    this.baseURL = resolveDockerHostUrl(url)
    this.fetch = fetchFn
    // A model can take a while to load before the headers come back
    this.connectTimeoutMs =
      connectTimeoutMs ?? defaultConnectMs() * OLLAMA_HEADER_TIMEOUT_FACTOR
    this.streamIdleTimeoutMs =
      streamIdleTimeoutMs ??
      defaultIdleMs()
    this.reasoningEffort = reasoningEffortFor('ollama', reasoningEffort)
    this.thinking = thinkingFor(thinking)
  }

  // /api/tags usually returns names, not the context length. Ask about
  // the selected model, not the first model loaded by the daemon.
  async getModelLimits({ signal } = {}) {
    const res = await this.fetch(`${this.baseURL}/api/show`, {
      method: 'POST', redirect: 'error', signal,
      headers: { 'content-type': 'application/json', ...(this.apiKey && { authorization: `Bearer ${this.apiKey}` }) },
      body: JSON.stringify({ model: this.model }),
    })
    if (!res.ok && ![404, 405, 501].includes(res.status)) throw await countReplyError('Ollama model metadata', res)
    if (res.ok) {
      const data = await readJsonReply(res)
      const info = data?.model_info
      const architecture = info?.['general.architecture']
      const contextWindow = reportedLimit(
        typeof architecture === 'string' ? info[`${architecture}.context_length`] : undefined,
        typeof data?.parameters === 'string' ? /^\s*num_ctx\s+(\d+)\s*$/m.exec(data.parameters)?.[1] : undefined,
        parseModelLimits(data).contextWindow,
      )
      const limits = parseModelLimits(data)
      if (contextWindow || limits.supportsImages) return { ...limits, ...(contextWindow && { contextWindow }) }
    } else {
      await res.body?.cancel?.()
    }
    return (await this.listModels({ signal })).find(row => row.id === this.model)
  }

  async listModels({ signal } = {}) {
    const headers = {}
    if (this.apiKey) headers.authorization = `Bearer ${this.apiKey}`
    const payload = await fetchModelList(
      this.fetch,
      `${this.baseURL}/api/tags`,
      headers,
      signal
    )
    const rawList = Array.isArray(payload?.models)
      ? payload.models
      : Array.isArray(payload?.data)
        ? payload.data
        : []
    return rawList
      .map(entry => {
        const id = entry?.name || entry?.model || entry?.id
        const label =
          entry?.name ||
          entry?.display_name ||
          entry?.title ||
          entry?.model ||
          entry?.id
        return { id, label, ...parseModelLimits(entry) }
      })
      .filter(entry => typeof entry.id === 'string' && entry.id)
      .sort((a, b) => a.label.localeCompare(b.label))
  }

  async *streamChat({
    system,
    messages,
    maxTokens = 8192,
    tools = [],
    contextWindow,
    signal,
  }) {
    const timeouts = withRequestTimeouts(signal, {
      connectMs: this.connectTimeoutMs,
      idleMs: this.streamIdleTimeoutMs,
    })

    const wireMessages = toOllamaMessages(system, messages)
    const wireTools = tools?.map(tool => toolWireSpec('ollama', tool))

    const thinkKey = `${this.baseURL}|${this.model}`
    const think = this.reasoningEffort === 'none' || this.thinking === false
      ? false
      : (this.reasoningEffort ?? this.thinking)
    const numCtx =
      Number(contextWindow) > 0 ? Math.floor(Number(contextWindow)) : null
    const body = {
      model: this.model,
      messages: wireMessages,
      stream: true,
      ...(think != null && !ollamaThinkUnsupported.has(thinkKey) ? { think } : {}),
      options: {
        num_predict: maxTokens,
        // Without num_ctx Ollama uses its small default window and silently
        // drops the start of the prompt, while the harness budgets for this one.
        ...(numCtx ? { num_ctx: numCtx } : {}),
      },
      ...(wireTools?.length ? { tools: wireTools } : {}),
    }

    const headers = { 'content-type': 'application/json' }
    if (this.apiKey) headers.authorization = `Bearer ${this.apiKey}`

    const send = async () => {
      try {
        return await fetchWithRetry(
          `${this.baseURL}/api/chat`,
          {
            method: 'POST',
            headers,
            body: JSON.stringify(body),
            signal: timeouts.signal,
            providerRequest: true,
            // The socket must not give up before the header limit above
            timeoutMs: this.connectTimeoutMs,
          },
          { fetchFn: this.fetch, maxRetries: 0 }
        )
      } catch (err) {
        timeouts.checkAbortReason()
        if (
          err instanceof ProviderError ||
          err.name === 'AbortError' ||
          err.code === 'aborted' ||
          err.code === 'EREDIRECTREFUSED'
        ) {
          throw err
        }
        const refused = refusedDestination(err)
        if (refused) throw refused
        let safeOrigin = 'Ollama'
        try {
          safeOrigin = new URL(this.baseURL).origin
        } catch {}
        throw new ProviderError(
          `Could not reach ${safeOrigin}: ${err.message}`,
          {
            code: 'network',
          }
        )
      }
    }

    let res
    try {
      res = await send()
      if (!res.ok && body.think !== undefined) {
        const retry = httpRetryFields(res)
        const message = await ollamaErrorMessage(res)
        if (!/does not support thinking/i.test(message)) {
          throw new ProviderError(message, {
            status: res.status,
            code: 'providerError',
            ...retry,
          })
        }
        if (ollamaThinkUnsupported.size >= OLLAMA_THINK_UNSUPPORTED_MAX) {
          ollamaThinkUnsupported.clear()
        }
        ollamaThinkUnsupported.add(thinkKey)
        delete body.think
        res = await send()
      }
    } finally {
      timeouts.clearConnectTimeout()
    }

    if (!res.ok) {
      const retry = httpRetryFields(res)
      let msg
      try {
        timeouts.resetIdleTimer()
        msg = await ollamaErrorMessage(res)
      } catch (err) {
        timeouts.checkAbortReason()
        throw err
      } finally {
        timeouts.clearAllTimeouts()
      }
      throw new ProviderError(msg, {
        status: res.status,
        code: 'providerError',
        ...retry,
      })
    }

    const pendingToolCalls = new Map()
    let nextToolCallSeq = 0
    const thinkParser = new StreamingThinkParser()
    let truncated = false
    let finished = false
    let reported = null

    try {
      timeouts.resetIdleTimer()
      for await (const chunk of parseNdjsonLines(res.body, () =>
        timeouts.resetIdleTimer()
      )) {
        timeouts.resetIdleTimer()
        if (!chunk) continue
        let parsed
        try {
          parsed = JSON.parse(chunk)
        } catch {
          continue
        }

        if (parsed.error) {
          throw new ProviderError(
            providerErrorText(
              typeof parsed.error === 'string'
                ? parsed.error
                : parsed.error.message
            ) || 'Ollama returned an error.',
            { code: 'providerError' }
          )
        }

        // The done chunk carries the counts, and may have no message
        if (parsed.done) {
          reported = parsed
          finished = true
        }

        const msg = parsed.message
        if (msg) {
          if (msg.thinking) {
            yield { type: 'thinking', text: msg.thinking }
          } else if (msg.reasoning) {
            yield { type: 'thinking', text: msg.reasoning }
          }

          if (msg.content) {
            for (const item of thinkParser.feed(msg.content)) {
              yield item
            }
          }

          if (Array.isArray(msg.tool_calls)) {
            for (let i = 0; i < msg.tool_calls.length; i++) {
              const tc = msg.tool_calls[i]
              const seq = nextToolCallSeq++
              const name = tc.function?.name || tc.name || ''
              const args = tc.function?.arguments ?? tc.args ?? {}
              const id =
                tc.id ||
                (name ? `call_${name}_${seq}` : `call_tool_${seq}`)
              pendingToolCalls.set(id, { id, name, args })
            }
          }
        }

        if (parsed.done) {
          if (parsed.done_reason === 'length') truncated = true
          break
        }
      }
    } catch (err) {
      timeouts.checkAbortReason()
      throw err
    } finally {
      timeouts.clearAllTimeouts()
    }

    if (!finished) throw truncatedStreamError('Ollama')

    for (const item of thinkParser.flush()) {
      yield item
    }

    for (const tool of pendingToolCalls.values()) {
      yield {
        type: 'tool_call',
        id: tool.id,
        name: tool.name,
        args:
          typeof tool.args === 'string'
            ? safeParseToolArgs(tool.args)
            : tool.args,
      }
    }

    if (reported) {
      // prompt_eval_count leaves out the prefix Ollama served from its
      // KV cache, so the input count is a floor
      yield* usageChunks({
        inputTokens: reported.prompt_eval_count,
        outputTokens: reported.eval_count,
        partialInput: true,
      })
    }

    if (truncated) yield { type: 'stop', reason: 'max_tokens' }
  }
}

export function createProviderClient(settings) {
  const type = settings?.type
  const rawUrl = settings?.baseUrl || settings?.baseURL
  const normalizedUrl = normalizeProviderBaseUrl(type, rawUrl)
  if (normalizedUrl) {
    validateSafeProviderBaseUrl(normalizedUrl)
  }
  const normalizedSettings = {
    ...settings,
    fetchFn: settings.fetchFn ?? ((url, init) => providerFetch(url, { ...init, aiModel: settings.model })),
    baseUrl: normalizedUrl,
    baseURL: normalizedUrl,
  }
  if (settings.type === 'anthropic') {
    return new AnthropicServerClient(normalizedSettings)
  }
  if (settings.type === 'ollama') {
    return new OllamaServerClient(normalizedSettings)
  }
  if (settings.type === 'google') {
    return new GoogleServerClient(normalizedSettings)
  }
  return new OpenAiServerClient(normalizedSettings)
}
