import dns from 'node:dns'
import os from 'node:os'
import { describe, it, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { expect } from 'chai'
import sinon from 'sinon'
import { AiAssistWebTools } from '../../../app/src/AiAssistWebTools.mjs'
import { renderToolResult } from '../../../app/src/AiAssistToolRender.mjs'
import { createSearchBilling } from '../../../app/src/web-fetch/search-billing.mjs'
import { openWebCache, clearWebCacheStore } from '../../../app/src/web-fetch/cache-store.mjs'
import { clearEndpointHealth } from '../../../app/src/web-fetch/routing.mjs'
import { apiRequest } from '../../../app/src/web-fetch/api.mjs'
import { searchViaMcp } from '../../../app/src/web-fetch/mcp.mjs'
import { scrubSecrets } from '../../../app/src/web-fetch/util.mjs'
import { WebFetcher } from '../../../app/src/web-fetch/WebFetcher.mjs'
import { WebRouter } from '../../../app/src/web-fetch/routing.mjs'
import {
  guardedLookup,
  isPublicAddress,
} from '../../../app/src/web-fetch/transport.mjs'

const unmetered = { fresh: (_user, run) => run(), cached: async () => {} }

function makeTools(providers, options) {
  return new AiAssistWebTools(
    { type: 'searxng', providers, rotationStrategy: 'provider-priority', primaryProvider: 'searxng' },
    { billing: unmetered, cacheOwner: 'deadline', ...options }
  )
}

const searx = (...baseUrls) => ({ searxng: { enabled: true, baseUrls } })

/** A provider that answers only when its request is aborted. */
function hang(url, { signal }) {
  return new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => reject(new Error('aborted')), {
      once: true,
    })
  })
}

const found = () =>
  new Response(
    JSON.stringify({
      results: [{ title: 'A', url: 'https://example.org/a', content: 'latex' }],
    }),
    { status: 200 }
  )

const down = async () => new Response('{"error":"down"}', { status: 500 })

async function rejection(promise) {
  try {
    await promise
  } catch (err) {
    return err
  }
  throw new Error('expected a rejection')
}

describe('web search time limit and failures', function () {
  beforeAll(function () {
    openWebCache(':memory:')
  })

  beforeEach(function () {
    clearWebCacheStore()
    clearEndpointHealth()
  })

  afterEach(function () {
    vi.useRealTimers()
    sinon.restore()
  })

  it('leaves a slow provider time for the next one', async function () {
    vi.useFakeTimers()
    const fetchFn = sinon.stub().callsFake((url, init) =>
      url.startsWith('http://slow') ? hang(url, init) : Promise.resolve(found())
    )
    const tools = makeTools(
      {
        ...searx('http://slow.example'),
        firecrawlSelfHosted: { enabled: true, baseUrls: ['http://fast.example'] },
      },
      {
        fetchFn: (url, init) =>
          url.startsWith('http://fast')
            ? Promise.resolve(
                new Response(
                  JSON.stringify({ data: [{ title: 'B', url: 'https://example.org/b' }] }),
                  { status: 200 }
                )
              )
            : fetchFn(url, init),
      }
    )
    const pending = tools.search({ query: 'latex' }, { useCache: false })
    await vi.advanceTimersByTimeAsync(22_501)
    expect((await pending).results).to.have.length(1)
    expect(vi.getTimerCount()).to.equal(0)
  })

  it('ends the whole call after 45s and says it timed out', async function () {
    vi.useFakeTimers()
    const fetchFn = sinon.stub().callsFake(hang)
    const tools = makeTools(
      searx('http://a.example', 'http://b.example', 'http://c.example', 'http://d.example', 'http://e.example'),
      { fetchFn }
    )
    let settled
    tools.search({ query: 'latex' }, { useCache: false }).catch(err => {
      settled = err
    })
    await vi.advanceTimersByTimeAsync(45_001)
    expect(settled?.message).to.match(/^Web search timed out after 45s: \[searxng:0\]/)
  })

  it('settles the credit reservation when time runs out', async function () {
    vi.useFakeTimers()
    const ledger = {
      reserveCredits: sinon.stub().resolves({ reservation: 'r1' }),
      markReservationDispatched: sinon.stub().resolves(),
      settleReservation: sinon.stub().resolves(),
      debitCredits: sinon.stub().resolves(),
    }
    const tools = makeTools(searx('http://a.example'), {
      fetchFn: hang,
      userId: 'aaaaaaaaaaaaaaaaaaaaaaaa',
      billing: createSearchBilling(ledger),
      isAiEnabled: async () => true,
    })
    const pending = rejection(tools.search({ query: 'latex' }, { useCache: false }))
    await vi.advanceTimersByTimeAsync(45_001)
    await pending
    expect(ledger.settleReservation.calledOnce).to.equal(true)
    expect(ledger.settleReservation.firstCall.args[2]).to.equal(0)
  })

  it('reports a user abort as an abort, not a provider failure', async function () {
    const controller = new AbortController()
    const fetchFn = sinon.stub().callsFake((url, init) => {
      setImmediate(() => controller.abort())
      return hang(url, init)
    })
    const tools = makeTools(searx('http://a.example', 'http://b.example'), { fetchFn })
    const err = await rejection(
      tools.search({ query: 'latex' }, { useCache: false, signal: controller.signal })
    )
    expect(err.code).to.equal('aborted')
    expect(fetchFn.callCount).to.equal(1)
  })

  it('keeps read pages but says the live search failed', async function () {
    const tools = makeTools(searx('http://a.example'), {
      fetchFn: down,
      cacheOwner: 'deadline-pages',
    })
    tools.caches.documents.set('https://ctan.org/pkg/siunitx', {
      url: 'https://ctan.org/pkg/siunitx',
      title: 'siunitx manual',
      text: 'The range-phrase option of siunitx.',
    })
    const result = await tools.execute('web_search', { query: 'siunitx' })
    expect(result.liveSearchFailed).to.equal(true)
    expect(result.results).to.have.length(1)
    expect(renderToolResult('web_search', result)).to.match(/live web search failed/)
    expect(tools.searchedQueries.size).to.equal(0)
  })

  it('tells the model not to invent results when the search failed', async function () {
    const tools = makeTools(searx('http://a.example'), { fetchFn: down })
    const result = await tools.execute('web_search', { query: 'some paper' })
    expect(result.error).to.match(/All web search endpoints failed/)
    expect(result.error).to.match(/Do not name or cite any paper/)
  })

  describe('credentials in errors', function () {
    it('removes an echoed key from an upstream error', async function () {
      const err = await rejection(
        apiRequest(
          'https://api.example.com/search',
          { headers: { 'x-api-key': 'key-0123456789' } },
          {
            label: 'Exa',
            fetchFn: async () =>
              new Response('{"error":"bad key key-0123456789"}', { status: 401 }),
          }
        )
      )
      expect(err.message).to.include('HTTP 401')
      expect(err.message).not.to.include('key-0123456789')
    })

    it('takes the query off each URL, in linear time', function () {
      expect(
        scrubSecrets('GET https://a.example/x?key=1 and http://b.example/y failed')
      ).to.equal('GET https://a.example/x and http://b.example/y failed')
      const started = performance.now()
      scrubSecrets('https://'.repeat(40_000))
      expect(performance.now() - started).to.be.below(2000)
    })

    it('keeps the path and query of an MCP server URL out of errors', async function () {
      const err = await rejection(
        searchViaMcp(
          {
            url: 'https://mcp.example.com/tok-abcdef/mcp?apiKey=secret-123456',
            headers: {},
            toolNames: {},
            fetchFn: async () => {
              throw new Error('fetch failed')
            },
          },
          'latex'
        )
      )
      expect(err.message).not.to.match(/secret-123456|tok-abcdef/)
    })
  })

  describe('addresses a fetch may reach', function () {
    it('refuses this machine’s own public address and the Azure endpoint', function () {
      sinon.stub(os, 'networkInterfaces').returns({
        eth0: [{ address: '93.184.216.34' }],
      })
      expect(isPublicAddress('93.184.216.34')).to.equal(false)
      expect(isPublicAddress('168.63.129.16')).to.equal(false)
      expect(isPublicAddress('8.8.8.8')).to.equal(true)
    })

    it('does not tell the resolved internal address', async function () {
      sinon.stub(dns, 'lookup').callsFake((host, options, cb) =>
        cb(null, [{ address: '10.1.2.3', family: 4 }])
      )
      const err = await new Promise(resolve =>
        guardedLookup('db.corp.example', { all: true }, resolve)
      )
      expect(err.code).to.equal('EADDRBLOCKED')
      expect(err.message).not.to.include('10.1.2.3')
    })

    it('does not hand a name pointing inside to a self-hosted reader', async function () {
      sinon.stub(dns, 'lookup').callsFake((host, options, cb) =>
        cb(null, [{ address: '127.0.0.1', family: 4 }])
      )
      const fetchFn = sinon.stub().resolves(found())
      const fetcher = new WebFetcher({
        fetchPage: sinon.stub().rejects(new Error('unused')),
        fetchFn,
        rotator: new WebRouter(
          { providers: { firecrawlSelfHosted: { enabled: true, baseUrls: ['http://reader.local'] } } },
          { cacheOwner: 'deadline' }
        ),
      })
      const err = await rejection(fetcher.read('http://rebind.example.com/admin'))
      expect(err.message).to.match(/not a public address/)
      expect(fetchFn.called).to.equal(false)
    })
  })
})
