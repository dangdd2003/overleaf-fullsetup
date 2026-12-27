import { v4 as uuid } from 'uuid'
import { ToolSpec } from '../../providers/types'
import { isWebToolsAvailable } from '../../provider-store'
import { csrfHeaders } from '../../utils/csrf'
import { AgentTool } from './registry'

const ALLOWED_WEB_TOOLS = new Set(['web_search', 'web_fetch'])

type KnownCall = { name: string; args: unknown; result: unknown }

function pickWebResult(result: unknown): unknown {
  if (!result || typeof result !== 'object') return result
  const src = result as Record<string, unknown>
  const picked: Record<string, unknown> = {}
  for (const key of [
    'error',
    'source',
    'url',
    'title',
    'snippet',
    'published',
    'page',
    'totalPages',
  ] as const) {
    if (src[key] !== undefined) picked[key] = src[key]
  }
  if (Array.isArray(src.results)) {
    picked.results = src.results.map(pickWebResult)
  }
  return picked
}

async function postJson(
  fetchImpl: typeof fetch,
  path: string,
  body: unknown,
  signal?: AbortSignal,
  retrySearch = false
): Promise<any> {
  const init = {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...csrfHeaders() },
    body: JSON.stringify(body),
    signal,
  }
  // Only retry a transport failure on a receipted search; reuse the exact body.
  const response = await fetchImpl(path, init).catch(error => {
    if (!retrySearch || signal?.aborted) throw error
    return fetchImpl(path, init)
  })
  const payload = await response.json().catch(() => null)
  if (!response.ok) {
    throw new Error(payload?.error || `Request failed (${response.status})`)
  }
  return payload
}

/**
 * web_search and web_fetch for one fix run, executed by the server. A fresh
 * set per run holds that run's earlier calls, which the server needs to keep
 * source numbers stable and to spot a repeated search.
 */
export function createFixWebTools({
  projectId,
  specs,
  searchTurn,
  contextWindow,
  fetchImpl = fetch,
}: {
  projectId: string
  specs: ToolSpec[]
  searchTurn?: string
  contextWindow: number
  fetchImpl?: typeof fetch
}): Record<string, AgentTool> {
  const knownCalls: KnownCall[] = []
  const requestIds = new Map<string, string>()
  // The model reads the server's rendering; the transcript keeps the result
  const texts = new WeakMap<object, string>()

  const tools: Record<string, AgentTool> = {}
  for (const spec of specs) {
    if (!ALLOWED_WEB_TOOLS.has(spec.name)) continue
    tools[spec.name] = {
      spec,
      suspends: false,
      mutates: false,
      async execute(args, _handle, options) {
        let requestId: string | undefined
        if (spec.name === 'web_search') {
          const callId = options?.callId
          requestId = (callId && requestIds.get(callId)) || `${Date.now()}:${uuid()}`
          if (callId) requestIds.set(callId, requestId)
        }
        const payload = await postJson(
          fetchImpl,
          `/ai-assist/projects/${encodeURIComponent(projectId)}/web-tools/${spec.name}`,
          { args, contextWindow, knownCalls, requestId, ...(spec.name === 'web_search' && searchTurn ? { searchTurn } : {}) },
          options?.signal,
          requestId !== undefined
        )
        const result = payload?.result ?? { error: 'The web request failed.' }
        if (result && typeof result === 'object') {
          if (typeof payload?.text === 'string') texts.set(result, payload.text)
          knownCalls.push({ name: spec.name, args, result: pickWebResult(result) })
          if (knownCalls.length > 50) {
            knownCalls.splice(0, knownCalls.length - 50)
          }
        }
        return result
      },
      render(result) {
        const text =
          result && typeof result === 'object' ? texts.get(result) : undefined
        return text ?? JSON.stringify(result)
      },
    }
  }
  return tools
}

/**
 * The fix run's web tools, or null when this instance or this user has none.
 * Never throws: a fix without the web is still a fix.
 */
export async function prepareFixWebTools({
  projectId,
  contextWindow,
  fetchImpl = fetch,
  signal,
}: {
  projectId: string
  contextWindow: number
  signal?: AbortSignal
  fetchImpl?: typeof fetch
}): Promise<{ tools: Record<string, AgentTool>; search: boolean } | null> {
  if (!isWebToolsAvailable()) return null
  try {
    const payload = await postJson(
      fetchImpl,
      `/ai-assist/projects/${encodeURIComponent(projectId)}/web-tools`,
      {},
      signal
    )
    const specs: ToolSpec[] = Array.isArray(payload?.specs) ? payload.specs : []
    const tools = createFixWebTools({
      projectId,
      specs,
      searchTurn: payload?.searchTurn,
      contextWindow,
      fetchImpl,
    })
    if (!Object.keys(tools).length) return null
    return { tools, search: 'web_search' in tools }
  } catch {
    return null
  }
}
