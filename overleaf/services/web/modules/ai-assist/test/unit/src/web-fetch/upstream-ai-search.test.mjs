import assert from 'node:assert/strict'
import { describe, it, beforeAll, beforeEach, afterEach } from 'vitest'
import sinon from 'sinon'
import {
  AiAssistWebTools,
  fetchOnlyWebSettings,
  normalizeWebSearchSettings,
} from '../../../../app/src/AiAssistWebTools.mjs'
import { clearWebCacheStore, openWebCache } from '../../../../app/src/web-fetch/cache-store.mjs'
import { clearWorkingSet } from '../../../../app/src/web-fetch/working-set.mjs'
import { clearEndpointHealth } from '../../../../app/src/web-fetch/routing.mjs'
import {
  isUpstreamAiSearchSupported,
  parseAnthropicMessagesBody,
  parseGoogleGenerateContentBody,
  parseOpenAiChatCompletionsBody,
  parseOpenAiResponsesBody,
  searchViaUpstreamAi,
  upstreamAiSearchCacheIdentity,
} from '../../../../app/src/web-fetch/upstream-ai-search.mjs'

function jsonResponse(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  })
}

function sseResponse(events) {
  const payload = events
    .map(ev => `data: ${typeof ev === 'string' ? ev : JSON.stringify(ev)}\n\n`)
    .join('')
  return new Response(payload, {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream' },
  })
}

describe('upstream-ai-search', () => {
  beforeAll(() => openWebCache(':memory:'))

  beforeEach(() => {
    clearWebCacheStore()
    clearWorkingSet()
    clearEndpointHealth()
  })

  afterEach(() => {
    sinon.restore()
  })

  describe('support detection & cache identity', () => {
    it('supports openai, anthropic, and google with model and key/baseUrl', () => {
      assert.equal(isUpstreamAiSearchSupported(null), false)
      assert.equal(isUpstreamAiSearchSupported({ type: 'ollama', model: 'llama3', baseUrl: 'http://localhost:11434' }), false)
      assert.equal(isUpstreamAiSearchSupported({ type: 'openai', model: '', apiKey: 'k' }), false)
      assert.equal(isUpstreamAiSearchSupported({ type: 'openai', model: 'gpt-6-luna', apiKey: 'k' }), true)
      assert.equal(isUpstreamAiSearchSupported({ type: 'anthropic', model: 'claude-haiku-5-5', baseUrl: 'https://api.example.com' }), true)
      assert.equal(isUpstreamAiSearchSupported({ type: 'google', model: 'gemini-2.5-flash', apiKey: 'g' }), true)
    })

    it('builds cache identity without exposing apiKey and preserves verbatim model suffixes', () => {
      const id = upstreamAiSearchCacheIdentity({
        type: 'openai',
        baseUrl: 'https://api.example.com/v1',
        apiKey: 'sk-super-secret',
        model: '  gpt-6-luna(high)  ',
      })
      assert.deepEqual(id, ['openai', 'https://api.example.com/v1', 'gpt-6-luna(high)'])
      assert.equal(JSON.stringify(id).includes('sk-super-secret'), false)
    })
  })

  describe('OpenAI Responses & Chat Completions parsing and requests', () => {
    it('merges url_citation, open_page, and action.sources, strips utm_source=openai, and preserves >25 unlimited results', async () => {
      const sources = Array.from({ length: 28 }, (_, i) => ({
        type: 'url',
        url: `https://example.org/doc-${i}`,
        title: `Doc ${i}`,
      }))
      sources[0].url = 'https://tug.org/texlive/?foo=1'

      const body = {
        output: [
          {
            type: 'web_search_call',
            action: {
              type: 'search',
              sources,
            },
          },
          {
            type: 'web_search_call',
            action: {
              type: 'open_page',
              url: 'https://ctan.org/pkg/siunitx',
            },
          },
          {
            type: 'message',
            content: [
              {
                type: 'output_text',
                text: 'TeX Live 2026 was released in March 2026 according to TUG.',
                annotations: [
                  {
                    type: 'url_citation',
                    url: 'https://tug.org/texlive/?foo=1&utm_source=openai',
                    title: 'TeX Live Official',
                    start_index: 0,
                    end_index: 58,
                  },
                ],
              },
            ],
          },
        ],
      }

      const parsed = parseOpenAiResponsesBody(body)
      assert.equal(parsed.results.length, 29)
      assert.equal(parsed.results[0].url, 'https://tug.org/texlive/?foo=1')
      assert.equal(parsed.results[0].title, 'TeX Live Official')
      assert.ok(parsed.results[0].content.includes('TeX Live 2026'))
      assert.equal(parsed.results[1].url, 'https://ctan.org/pkg/siunitx')
      assert.equal(parsed.answers.length, 1)
    })

    it('returns 0 results and no answers when non-search model replies with plain text or markdown links', () => {
      const parsed = parseOpenAiResponsesBody({
        output: [
          {
            type: 'message',
            content: [
              {
                type: 'output_text',
                text: 'I cannot search the web. Try checking [TUG](https://tug.org/texlive/).',
                annotations: [],
              },
            ],
          },
        ],
      })
      assert.deepEqual(parsed, { results: [], answers: [] })
      assert.deepEqual(
        parseOpenAiChatCompletionsBody({
          choices: [{ message: { role: 'assistant', content: 'See https://tug.org' } }],
        }),
        { results: [], answers: [] },
      )
    })

    it('parses SSE stream response when upstream returns text/event-stream and retries with stream:true if required', async () => {
      let calls = 0
      const fetchFn = async (url, init) => {
        calls++
        const payload = JSON.parse(init.body)
        assert.equal(url, 'https://api.example.com/v1/responses')
        assert.equal(payload.model, 'gpt-6-luna(auto)')
        if (calls === 1) {
          assert.equal(payload.stream, undefined)
          return jsonResponse({ error: { message: 'Stream must be set to true' } }, 400)
        }
        assert.equal(payload.stream, true)
        return sseResponse([
          {
            type: 'response.completed',
            response: {
              output: [
                {
                  type: 'web_search_call',
                  action: { sources: [{ type: 'url', url: 'https://tug.org/texlive/', title: 'TUG' }] },
                },
                {
                  type: 'message',
                  content: [{ type: 'output_text', text: 'Released March 2026.', annotations: [] }],
                },
              ],
            },
          },
          '[DONE]',
        ])
      }

      const res = await searchViaUpstreamAi(
        { type: 'openai', baseUrl: 'https://api.example.com/v1', apiKey: 'sk-1', model: '  gpt-6-luna(auto)  ' },
        'TeX Live 2026',
        { fetchFn },
      )
      assert.equal(calls, 2)
      assert.equal(res.results.length, 1)
      assert.equal(res.results[0].url, 'https://tug.org/texlive/')
    })

    it('falls back to /chat/completions with web_search_options when /responses returns 404, and uses chat/completions first for search-preview models', async () => {
      const urls = []
      const fetchFn = async (url, init) => {
        urls.push(url)
        const payload = JSON.parse(init.body)
        if (url.endsWith('/responses')) {
          return jsonResponse({ error: { message: 'Not found' } }, 404)
        }
        assert.deepEqual(payload.web_search_options, {})
        return jsonResponse({
          choices: [
            {
              message: {
                role: 'assistant',
                content: 'TeX Live 2026 is out.',
                annotations: [
                  {
                    type: 'url_citation',
                    url_citation: {
                      url: 'https://tug.org/texlive/?utm_source=openai',
                      title: 'TeX Live',
                      start_index: 0,
                      end_index: 21,
                    },
                  },
                ],
              },
            },
          ],
        })
      }

      const r1 = await searchViaUpstreamAi(
        { type: 'openai', baseUrl: 'https://gateway.example.com/v1', apiKey: 'k', model: 'gpt-4o' },
        'TeX Live 2026',
        { fetchFn },
      )
      assert.deepEqual(urls, [
        'https://gateway.example.com/v1/responses',
        'https://gateway.example.com/v1/chat/completions',
      ])
      assert.equal(r1.results[0].url, 'https://tug.org/texlive/')

      urls.length = 0
      const r2 = await searchViaUpstreamAi(
        { type: 'openai', baseUrl: 'https://gateway.example.com/v1', apiKey: 'k', model: 'gpt-4o-search-preview' },
        'TeX Live 2026',
        { fetchFn },
      )
      assert.deepEqual(urls, ['https://gateway.example.com/v1/chat/completions'])
      assert.equal(r2.results[0].url, 'https://tug.org/texlive/')
    })
  })

  describe('Anthropic Messages API parsing and requests', () => {
    it('sends web_search_20250305, omits Bearer on official host, includes Bearer on gateway, and merges citations + tool_result', async () => {
      const seen = []
      const fetchFn = async (url, init) => {
        seen.push({ url, headers: init.headers, body: JSON.parse(init.body) })
        return jsonResponse({
          content: [
            { type: 'server_tool_use', id: 'srvtoolu_1', name: 'web_search', input: { query: 'siunitx' } },
            {
              type: 'web_search_tool_result',
              tool_use_id: 'srvtoolu_1',
              content: [
                {
                  type: 'web_search_result',
                  url: 'https://ctan.org/pkg/siunitx',
                  title: 'CTAN siunitx',
                  encrypted_content: 'SECRET_CIPHERTEXT',
                  page_age: '2026-03-01',
                },
                {
                  type: 'web_search_tool_result_error',
                  error_code: 'unavailable',
                },
              ],
            },
            {
              type: 'text',
              text: 'The siunitx package formats SI units.',
              citations: [
                {
                  type: 'web_search_result_location',
                  url: 'https://ctan.org/pkg/siunitx',
                  title: 'CTAN siunitx',
                  cited_text: 'formats SI units',
                },
              ],
            },
          ],
        })
      }

      const officialRes = await searchViaUpstreamAi(
        { type: 'anthropic', baseUrl: 'https://api.anthropic.com', apiKey: 'ant-key', model: 'claude-sonnet-5-5' },
        'siunitx',
        { fetchFn },
      )
      assert.equal(seen[0].url, 'https://api.anthropic.com/v1/messages')
      assert.equal(seen[0].headers['x-api-key'], 'ant-key')
      assert.equal(seen[0].headers['anthropic-version'], '2023-06-01')
      assert.equal(seen[0].headers.Authorization, undefined)
      assert.deepEqual(seen[0].body.tools, [{ type: 'web_search_20250305', name: 'web_search' }])
      assert.equal(officialRes.results.length, 1)
      assert.equal(officialRes.results[0].content, 'formats SI units')
      assert.equal(officialRes.results[0].publishedDate, '2026-03-01')
      assert.equal(JSON.stringify(officialRes).includes('SECRET_CIPHERTEXT'), false)

      await searchViaUpstreamAi(
        { type: 'anthropic', baseUrl: 'https://gateway.example.com/v1', apiKey: 'gw-key', model: 'claude-haiku-5-5' },
        'siunitx',
        { fetchFn },
      )
      assert.equal(seen[1].url, 'https://gateway.example.com/v1/messages')
      assert.equal(seen[1].headers.Authorization, 'Bearer gw-key')

      assert.deepEqual(
        parseAnthropicMessagesBody({ content: [{ type: 'text', text: 'No search performed.' }] }),
        { results: [], answers: [] },
      )
    })
  })

  describe('Google AI Studio generateContent parsing and requests', () => {
    it('sends google_search tool and extracts groundingChunks + groundingSupports (camelCase and snake_case)', async () => {
      let seenUrl
      let seenBody
      const fetchFn = async (url, init) => {
        seenUrl = url
        seenBody = JSON.parse(init.body)
        return jsonResponse({
          candidates: [
            {
              content: {
                parts: [
                  { thought: true, text: 'Internal thought' },
                  { text: 'TeX Live 2026 launched on March 1, 2026.' },
                ],
              },
              groundingMetadata: {
                groundingChunks: [
                  { web: { uri: 'https://tug.org/texlive/', title: 'TeX Live - TUG' } },
                ],
                groundingSupports: [
                  {
                    segment: { startIndex: 0, endIndex: 39, text: 'TeX Live 2026 launched on March 1, 2026.' },
                    groundingChunkIndices: [0],
                  },
                ],
              },
            },
          ],
        })
      }

      const res = await searchViaUpstreamAi(
        { type: 'google', baseUrl: 'https://generativelanguage.googleapis.com', apiKey: 'g-key', model: 'gemini-2.5-flash' },
        'TeX Live 2026',
        { fetchFn },
      )
      assert.equal(seenUrl, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent')
      assert.deepEqual(seenBody.tools, [{ google_search: {} }])
      assert.equal(res.results.length, 1)
      assert.equal(res.results[0].url, 'https://tug.org/texlive/')
      assert.equal(res.results[0].title, 'TeX Live - TUG')
      assert.equal(res.results[0].content, 'TeX Live 2026 launched on March 1, 2026.')
      assert.equal(res.answers[0], 'TeX Live 2026 launched on March 1, 2026.')

      const snake = parseGoogleGenerateContentBody({
        candidates: [
          {
            content: { parts: [{ text: 'Hello world' }] },
            grounding_metadata: {
              grounding_chunks: [{ web: { uri: 'https://example.org', title: 'Ex' } }],
              grounding_supports: [{ segment: { start_index: 0, end_index: 5 }, grounding_chunk_indices: [0] }],
            },
          },
        ],
      })
      assert.equal(snake.results[0].content, 'Hello')
      assert.deepEqual(
        parseGoogleGenerateContentBody({ candidates: [{ content: { parts: [{ text: 'No grounding' }] } }] }),
        { results: [], answers: [] },
      )
    })
  })

  describe('SSRF & abort handling', () => {
    it('rejects private/internal provider URLs and propagates caller aborts', async () => {
      await assert.rejects(
        searchViaUpstreamAi(
          { type: 'openai', baseUrl: 'http://169.254.169.254/v1', apiKey: 'k', model: 'gpt-4o' },
          'test',
          { fetchFn: assert.fail },
        ),
        /restricted|forbidden|private|metadata|not allowed/i,
      )

      const ac = new AbortController()
      ac.abort()
      await assert.rejects(
        searchViaUpstreamAi(
          { type: 'openai', baseUrl: 'https://api.example.com/v1', apiKey: 'k', model: 'gpt-4o' },
          'test',
          { signal: ac.signal, fetchFn: assert.fail },
        ),
        err => err.code === 'aborted',
      )
    })
  })

  describe('AiAssistWebTools upstream fallback integration', () => {
    const jinaSettings = () =>
      normalizeWebSearchSettings({
        providers: { jina: { enabled: true, apiKeys: ['jina-key'] } },
      })

    const upstreamOpenAi = {
      type: 'openai',
      baseUrl: 'https://gateway.example.com/v1',
      apiKey: 'gw-key',
      model: 'gpt-6-luna',
    }

    it('uses upstream AI search with unlimited results (>20)', async () => {
      const upstreamSources = Array.from({ length: 25 }, (_, i) => ({
        type: 'url',
        url: `https://example.org/r${i}`,
        title: `Result ${i}`,
      }))
      const fetchFn = sinon.stub().callsFake(async url => {
        if (url.startsWith('https://gateway.example.com/v1/responses')) {
          return jsonResponse({
            output: [
              { type: 'web_search_call', action: { sources: upstreamSources } },
              { type: 'message', content: [{ type: 'output_text', text: 'Summary.', annotations: [] }] },
            ],
          })
        }
        throw new Error(`Unexpected fallback call to ${url}`)
      })

      const fresh = sinon.spy((_user, run) => run())
      const tools = new AiAssistWebTools(jinaSettings(), {
        upstreamProvider: upstreamOpenAi,
        fetchFn,
        userId: 'aaaaaaaaaaaaaaaaaaaaaaaa',
        isAiEnabled: async () => true,
        billing: { fresh },
      })
      const res = await tools.execute('web_search', { query: 'unlimited test' }, { source: 'suggest-fix' })
      assert.deepEqual(fresh.firstCall.args[2], { source: 'suggest-fix', model: upstreamOpenAi.model })
      assert.equal(res.provider, 'ai:openai')
      assert.equal(res.results.length, 25)
      assert.equal(fetchFn.callCount, 1)
    })

    it('falls back to existing search provider when upstream returns 0 results or HTTP error, and caches unsupported state', async () => {
      let mode = 'empty'
      const calledUrls = []
      const fetchFn = async url => {
        calledUrls.push(url)
        if (url.startsWith('https://gateway.example.com/')) {
          if (mode === 'empty') {
            return jsonResponse({
              output: [{ type: 'message', content: [{ type: 'output_text', text: 'Cannot search.', annotations: [] }] }],
            })
          }
          return jsonResponse({ error: { message: 'Unsupported' } }, 400)
        }
        return jsonResponse({
          data: [{ url: 'https://fallback.example.org/1', title: 'Fallback', description: 'ok' }],
        })
      }

      const tools = new AiAssistWebTools(jinaSettings(), {
        upstreamProvider: upstreamOpenAi,
        fetchFn,
      })

      const r1 = await tools.execute('web_search', { query: 'fallback empty' })
      assert.equal(r1.provider, 'jina')
      assert.equal(r1.results[0].url, 'https://fallback.example.org/1')

      mode = 'error400'
      calledUrls.length = 0
      const r2 = await tools.execute('web_search', { query: 'fallback 400' })
      assert.equal(r2.provider, 'jina')
      assert.ok(calledUrls.some(u => u.includes('/responses')))
      assert.ok(calledUrls.some(u => u.includes('/chat/completions')))

      // Third query skips upstream because _upstreamUnsupported was set by 400
      calledUrls.length = 0
      const r3 = await tools.execute('web_search', { query: 'fallback skip' })
      assert.equal(r3.provider, 'jina')
      assert.deepEqual(calledUrls, ['https://s.jina.ai/'])
    })

    it('offers web_search with fetchOnlyWebSettings when upstreamProvider is set', async () => {
      const fetchFn = async () =>
        jsonResponse({
          output: [
            { type: 'web_search_call', action: { sources: [{ type: 'url', url: 'https://tug.org', title: 'TUG' }] } },
          ],
        })
      const tools = new AiAssistWebTools(fetchOnlyWebSettings(), {
        upstreamProvider: upstreamOpenAi,
        fetchFn,
      })
      assert.deepEqual(tools.getToolSpecs().map(s => s.name), ['web_search', 'web_fetch'])

      const res = await tools.execute('web_search', { query: 'only upstream' })
      assert.equal(res.provider, 'ai:openai')
      assert.equal(res.results[0].url, 'https://tug.org/')
    })

    it('prioritizes upstream AI search without calling rotator.plan, and preserves provider name on cache hit', async () => {
      const fetchFn = sinon.stub().callsFake(async url => {
        assert.equal(url.startsWith('https://gateway.example.com/v1/responses'), true)
        return jsonResponse({
          output: [
            { type: 'web_search_call', action: { sources: [{ type: 'url', url: 'https://tug.org/cached', title: 'TUG' }] } },
          ],
        })
      })
      const tools = new AiAssistWebTools(jinaSettings(), {
        upstreamProvider: upstreamOpenAi,
        fetchFn,
      })
      const planSpy = sinon.spy(tools.rotator, 'plan')
      const r1 = await tools.execute('web_search', { query: 'cache priority check' })
      assert.equal(r1.provider, 'ai:openai')
      assert.equal(planSpy.called, false)
      assert.equal(fetchFn.callCount, 1)

      const r2 = await tools.execute('web_search', { query: 'cache priority check' })
      assert.equal(r2.provider, 'ai:openai')
      assert.equal(planSpy.called, false)
      assert.equal(fetchFn.callCount, 1)
    })

    it('fails over from fast upstream AI provider to primary upstream AI provider before touching 3rd-party jina', async () => {
      const fastOpenAi = {
        type: 'openai',
        baseUrl: 'https://vllm.example.com/v1',
        apiKey: 'vllm-key',
        model: 'qwen3.5-9b-fast',
      }
      const called = []
      let failPrimary = false
      const fetchFn = async url => {
        called.push(url)
        if (url.startsWith('https://vllm.example.com/')) {
          return jsonResponse({ error: { message: 'Not supported' } }, 400)
        }
        if (url.startsWith('https://gateway.example.com/')) {
          if (failPrimary) {
            return jsonResponse({ output: [{ type: 'message', content: [{ type: 'output_text', text: 'no search' }] }] })
          }
          return jsonResponse({
            output: [
              { type: 'web_search_call', action: { sources: [{ type: 'url', url: 'https://tug.org/primary', title: 'Primary' }] } },
            ],
          })
        }
        return jsonResponse({
          data: [{ url: 'https://jina.example.org/fallback', title: 'Jina', description: 'ok' }],
        })
      }

      const tools = new AiAssistWebTools(jinaSettings(), {
        upstreamProviders: [fastOpenAi, upstreamOpenAi],
        fetchFn,
      })

      const r1 = await tools.execute('web_search', { query: 'multi upstream 1' })
      assert.equal(r1.provider, 'ai:openai')
      assert.equal(r1.results[0].url, 'https://tug.org/primary')
      assert.equal(called.some(u => u.includes('jina.ai')), false)

      called.length = 0
      failPrimary = true
      const r2 = await tools.execute('web_search', { query: 'multi upstream 2' })
      assert.equal(r2.provider, 'jina')
      assert.equal(r2.results[0].url, 'https://jina.example.org/fallback')
      assert.equal(called.some(u => u.includes('vllm.example.com')), false)
    })

    it('does not fall back when caller aborts', async () => {
      const ac = new AbortController()
      const fetchFn = sinon.stub().callsFake(async () => {
        ac.abort()
        const err = new Error('Aborted')
        err.name = 'AbortError'
        throw err
      })
      const tools = new AiAssistWebTools(jinaSettings(), {
        upstreamProvider: upstreamOpenAi,
        fetchFn,
      })
      const res = await tools.execute('web_search', { query: 'abort query' }, { signal: ac.signal })
      assert.match(res.error, /cancelled|aborted/i)
      assert.equal(fetchFn.callCount, 1)
    })
  })
})
