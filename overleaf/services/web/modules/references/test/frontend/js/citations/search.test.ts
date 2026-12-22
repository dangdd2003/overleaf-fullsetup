import { expect } from 'chai'
import fetchMock from 'fetch-mock'
import sinon from 'sinon'
import {
  clearSearchCaches,
  createLiveSearch,
} from '../../../../frontend/js/citations/search'
import type { ReferencesProvider } from '../../../../types'

const PATH = /\/references\/(zotero|mendeley)\/search/
const calls = () => fetchMock.callHistory.calls(PATH).map(({ url }) => url)
const search = (query: string, provider: ReferencesProvider = 'zotero') =>
  createLiveSearch(provider).search(query)

describe('live citation search', function () {
  let cacheVersion: string
  let complete: boolean

  beforeEach(function () {
    cacheVersion = '0'
    complete = false
    clearSearchCaches()
    fetchMock.removeRoutes().clearHistory()
    fetchMock.get(PATH, () => ({
      hits: ['Deep learning', 'Deep water'].map((title, id) => ({
        source: 'zotero',
        id: `${id}`,
        key: `a${id}`,
        fields: { title },
      })),
      cacheVersion,
      complete,
    }))
  })

  afterEach(function () {
    sinon.restore()
    fetchMock.removeRoutes().clearHistory()
  })

  it('starts at 2 characters', async function () {
    expect((await search('d'))?.hits).to.deep.equal([])
    expect(calls()).to.have.length(0)
    expect((await search('de'))?.hits).to.have.length(2)
  })

  it('waits for a pause in typing and drops the older search', async function () {
    const live = createLiveSearch('zotero')
    const [older, newer] = await Promise.all([
      live.search('de'),
      live.search('dee'),
    ])
    expect(older).to.be.undefined
    expect(newer?.hits).to.have.length(2)
    expect(calls()).to.have.length(1)
    expect(calls()[0]).to.contain('q=dee')
  })

  it('cancels a request that is under way', async function () {
    fetchMock.removeRoutes()
    fetchMock.get(PATH, () => new Promise(() => {}))
    const live = createLiveSearch('zotero')
    const older = live.search('deep')
    await new Promise(resolve => setTimeout(resolve, 350))
    expect(calls()).to.have.length(1)
    live.cancel()
    expect(await older).to.be.undefined
  })

  it('gives up on a reference manager that does not answer', async function () {
    fetchMock.removeRoutes()
    fetchMock.get(PATH, () => new Promise(() => {}))
    const clock = sinon.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout'],
    })
    const result = search('deep')
    clock.tick(300)
    clock.tick(10 * 1000)
    clock.restore()
    expect(await result).to.deep.equal({
      hits: [],
      error: { data: { error: 'timeout' } },
    })
  })

  it('keeps results for 5 minutes, for the list and the picker together', async function () {
    await search('deep')
    await search('Deep ')
    expect(calls()).to.have.length(1)

    sinon.stub(Date, 'now').returns(Date.now() + 5 * 60 * 1000 + 1)
    await search('deep')
    expect(calls()).to.have.length(2)
  })

  it('drops its results when the server reports a newer library', async function () {
    await search('deep')
    cacheVersion = '1'
    await search('other')
    await search('deep')
    expect(calls()).to.have.length(3)
  })

  it('filters a complete result here when the query goes on', async function () {
    complete = true
    await search('deep')
    const narrowed = await search('deep wa')
    expect(narrowed?.hits.map(({ key }) => key)).to.deep.equal(['a1'])
    expect(calls()).to.have.length(1)
    // Nothing left is not proof that there is nothing
    await search('deep x')
    expect(calls()).to.have.length(2)
  })

  it('asks again when the result was not complete', async function () {
    await search('deep')
    await search('deep wa')
    expect(calls()).to.have.length(2)
  })

  it('pauses only the account that asked for it', async function () {
    fetchMock.removeRoutes()
    fetchMock.get(/\/references\/zotero\/search/, {
      status: 429,
      body: { error: 'rate_limited', retryAfter: 30 },
    })
    fetchMock.get(/\/references\/mendeley\/search/, { hits: [] })
    expect((await search('deep'))?.error).to.exist
    expect((await search('other'))?.error).to.exist
    expect(calls()).to.have.length(1)
    expect(await search('other', 'mendeley')).to.deep.equal({ hits: [] })

    sinon.stub(Date, 'now').returns(Date.now() + 31 * 1000)
    await search('other')
    expect(calls()).to.have.length(3)
  })
})
