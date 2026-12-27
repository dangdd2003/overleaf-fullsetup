import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Settings from '@overleaf/settings'
import { InFlight } from '../../../app/src/InFlight.mjs'
import { documentToEntry } from '../../../app/src/MendeleyEntries.mjs'
import { ProviderError, withCollections } from '../../../app/src/ProviderError.mjs'
import { ProviderQueue } from '../../../app/src/ProviderQueue.mjs'
import {
  zoteroItemToEntry,
  zoteroItemToResult,
} from '../../../app/src/ZoteroEntries.mjs'
import { sign } from '../../../app/src/ZoteroOAuth.mjs'

const rejection = promise =>
  promise.then(
    () => {
      throw new Error('expected a rejection')
    },
    err => err
  )

const store = vi.hoisted(() => ({ credentials: null, saved: [] }))

vi.mock('../../../app/src/ReferencesCredentials.mjs', () => ({
  requireCredentials: async () => store.credentials,
  replaceTokens: async (userId, provider, accountId, tokens) => {
    store.saved.push(tokens)
  },
}))

const MendeleyOAuth = await import('../../../app/src/MendeleyOAuth.mjs')
const ZoteroClient = await import('../../../app/src/ZoteroClient.mjs')
const MendeleyClient = await import('../../../app/src/MendeleyClient.mjs')

describe('Zotero OAuth 1.0a', () => {
  it('signs the example request of the OAuth specification', () => {
    expect(
      sign({
        method: 'GET',
        url: 'http://photos.example.net/photos',
        params: {
          file: 'vacation.jpg',
          size: 'original',
          oauth_consumer_key: 'dpf43f3p2l4k3l03',
          oauth_token: 'nnch734d00sl2jdk',
          oauth_signature_method: 'HMAC-SHA1',
          oauth_timestamp: '1191242096',
          oauth_nonce: 'kllo9940pd9333jh',
          oauth_version: '1.0',
        },
        clientSecret: 'kd94hf93k423kf44',
        tokenSecret: 'pfkkdhi9sl3r4s00',
      })
    ).toBe('tR3+Ty81lMeYAr/Fid0kMTYa/WM=')
  })
})

describe('Mendeley access token', () => {
  const original = Settings.references

  beforeEach(() => {
    Settings.references = {
      mendeley: { clientId: 'id', clientSecret: 's', callbackUrl: 'https://x/cb' },
    }
    store.saved = []
  })

  afterEach(() => {
    Settings.references = original
    vi.unstubAllGlobals()
  })

  it('is reused until it expires', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    store.credentials = {
      accountId: 'a',
      tokens: { accessToken: 'old', expiresAt: Date.now() + 600_000 },
    }
    expect(await MendeleyOAuth.getAccessToken('u1')).toBe('old')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('is refreshed once for concurrent requests, keeping the new refresh token', async () => {
    const fetchMock = vi.fn(async () =>
      Response.json({
        access_token: 'new',
        refresh_token: 'rotated',
        expires_in: 3600,
      })
    )
    vi.stubGlobal('fetch', fetchMock)
    store.credentials = {
      accountId: 'a',
      tokens: { accessToken: 'old', refreshToken: 'first', expiresAt: 0 },
    }
    const tokens = await Promise.all([
      MendeleyOAuth.getAccessToken('u1'),
      MendeleyOAuth.getAccessToken('u1'),
    ])
    expect(tokens).toEqual(['new', 'new'])
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(store.saved).toEqual([
      expect.objectContaining({ refreshToken: 'rotated' }),
    ])
  })

  it('asks to link again when the refresh token is refused', async () => {
    vi.stubGlobal('fetch', async () => new Response('', { status: 400 }))
    store.credentials = { accountId: 'a', tokens: { expiresAt: 0 } }
    expect(await rejection(MendeleyOAuth.getAccessToken('u1'))).toMatchObject({
      code: 'relink',
    })
  })
})

describe('Zotero requests', () => {
  const account = { userId: 'u1', accountId: '1', apiKey: 'key' }
  const library = { libraryType: 'user', libraryId: '1' }

  afterEach(() => vi.unstubAllGlobals())

  it('sends the known version and downloads nothing on a 304', async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 304 }))
    vi.stubGlobal('fetch', fetchMock)
    const result = await ZoteroClient.exportLibrary(account, library, {
      format: 'bibtex',
      version: 42,
    })
    expect(result.notModified).toBe(true)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [, { headers }] = fetchMock.mock.calls[0]
    expect(headers['If-Modified-Since-Version']).toBe('42')
  })

  it('asks for items 50 keys at a time', async () => {
    const fetchMock = vi.fn(async () => Response.json([]))
    vi.stubGlobal('fetch', fetchMock)
    const keys = Array.from({ length: 120 }, (_, i) => `K${i}`)
    await ZoteroClient.getItems(account, library, keys)
    const sizes = fetchMock.mock.calls.map(
      ([url]) => url.searchParams.get('itemKey').split(',').length
    )
    expect(sizes.sort()).toEqual([20, 50, 50])
  })

  it('searches title, creators and year, and reports the library version', async () => {
    const fetchMock = vi.fn(async () =>
      Response.json([], {
        headers: { 'last-modified-version': '7', 'total-results': '0' },
      })
    )
    vi.stubGlobal('fetch', fetchMock)
    const result = await ZoteroClient.searchItems(account, library, 'lecun')
    expect(result).toEqual({ data: [], version: 7, complete: true })
    const { pathname, searchParams } = fetchMock.mock.calls[0][0]
    expect(pathname).toBe('/users/1/items/top')
    expect(searchParams.get('itemType')).toBe('-attachment')
    expect(searchParams.get('include')).toBe('data')
    expect(searchParams.get('q')).toBe('lecun')
    expect(searchParams.get('qmode')).toBe('titleCreatorYear')
    expect(searchParams.get('limit')).toBe('10')
  })

  it('asks only for what changed since the version it knows', async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 304 }))
    vi.stubGlobal('fetch', fetchMock)
    const result = await ZoteroClient.searchItems(account, library, 'lecun', {
      version: 7,
    })
    expect(result.notModified).toBe(true)
    const [, { headers }] = fetchMock.mock.calls[0]
    expect(headers['If-Modified-Since-Version']).toBe('7')
  })

  it('refuses ids that are not Zotero ids', () => {
    expect(() =>
      ZoteroClient.libraryPath({ libraryType: 'group', libraryId: '1/../2' })
    ).toThrow()
    expect(ZoteroClient.isCollectionId('../items')).toBe(false)
  })
})

describe('Zotero account status', () => {
  const account = { userId: 'status', accountId: '7', apiKey: 'k' }
  const library = { libraryType: 'user', libraryId: '7' }

  afterEach(() => vi.unstubAllGlobals())

  it('counts the references without loading them', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response('ABCD2345', {
          headers: { 'total-results': '1562', 'last-modified-version': '9' },
        })
    )
    vi.stubGlobal('fetch', fetchMock)
    expect(await ZoteroClient.countItems(account, library, {})).toEqual({
      total: 1562,
      version: 9,
    })
    const url = new URL(fetchMock.mock.calls[0][0])
    expect(url.pathname).toBe('/users/7/items/top')
    expect(url.searchParams.get('format')).toBe('keys')
    expect(url.searchParams.get('limit')).toBe('1')
  })

  it('only asks for changes when the version is known', async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 304 }))
    vi.stubGlobal('fetch', fetchMock)
    const result = await ZoteroClient.countItems(account, library, { version: 9 })
    expect(result.notModified).toBe(true)
    expect(fetchMock.mock.calls[0][1].headers['If-Modified-Since-Version']).toBe('9')
  })

  it('reads what the key may do, and that it is gone', async () => {
    vi.stubGlobal('fetch', async () =>
      Response.json({
        userID: 7,
        username: 'ada',
        access: { groups: { all: { library: true } } },
      })
    )
    expect(await ZoteroClient.getKey(account, {})).toEqual({
      username: 'ada',
      canReadLibrary: false,
    })
    vi.stubGlobal('fetch', async () => new Response('Forbidden', { status: 403 }))
    expect((await rejection(ZoteroClient.getKey(account, {}))).code).toBe('relink')
  })
})

describe('Mendeley live search', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('searches the personal library with the smallest view', async () => {
    store.credentials = {
      accountId: 'a',
      tokens: { accessToken: 'token', expiresAt: Date.now() + 600_000 },
    }
    const fetchMock = vi.fn(async () => Response.json([{ id: '1' }]))
    vi.stubGlobal('fetch', fetchMock)
    const found = await MendeleyClient.searchDocuments(
      { userId: 'u1', accountId: 'a' },
      'deep learning'
    )
    expect(found).toEqual([{ id: '1' }])
    const [url, { headers }] = fetchMock.mock.calls[0]
    expect(url.pathname).toBe('/search/documents')
    expect(url.searchParams.get('query')).toBe('deep learning')
    // The default view is the one with the fewest fields
    expect(url.searchParams.has('view')).toBe(false)
    expect(headers.Authorization).toBe('Bearer token')
  })
})

describe('Mendeley account status', () => {
  const account = { userId: 'u1', accountId: 'a' }

  beforeEach(() => {
    store.credentials = {
      accountId: 'a',
      tokens: { accessToken: 'token', expiresAt: Date.now() + 600_000 },
    }
  })
  afterEach(() => vi.unstubAllGlobals())

  it('counts the documents by asking for one', async () => {
    const fetchMock = vi.fn(async () =>
      Response.json([{ id: '1' }], { headers: { 'Mendeley-Count': '1234' } })
    )
    vi.stubGlobal('fetch', fetchMock)
    expect(await MendeleyClient.countDocuments(account)).toBe(1234)
    const [url] = fetchMock.mock.calls[0]
    expect(url.pathname + url.search).toBe('/documents?limit=1')
  })

  it('does not make up a count that Mendeley left out', async () => {
    vi.stubGlobal('fetch', async () => Response.json([]))
    expect(await MendeleyClient.countDocuments(account)).toBeUndefined()
  })

  it('reads the name of the account', async () => {
    vi.stubGlobal('fetch', async () =>
      Response.json({ id: 'a', display_name: 'Ada Lovelace' })
    )
    expect(await MendeleyClient.getAccountName(account)).toBe('Ada Lovelace')
  })
})

describe('ProviderQueue', () => {
  const ok = (headers = {}) => new Response('', { headers })

  it('runs at most 4 requests of an account at a time', async () => {
    const queue = new ProviderQueue()
    let running = 0
    let most = 0
    const request = async () => {
      running++
      most = Math.max(most, running)
      await new Promise(resolve => setTimeout(resolve, 5))
      running--
      return ok()
    }
    await Promise.all(
      Array.from({ length: 12 }, () => queue.run('u1', request))
    )
    expect(most).toBe(4)
  })

  it('pauses after Backoff, and does not keep a search waiting', async () => {
    const queue = new ProviderQueue()
    await queue.run('u1', async () => ok({ backoff: '30' }))
    const request = vi.fn(async () => ok())
    expect(
      await rejection(
        queue.run('u1', request, { interactive: true })
      )
    ).toMatchObject({ code: 'rate_limited' })
    expect(request).not.toHaveBeenCalled()
  })

  it('fails a search at a 429, for a longer time after each', async () => {
    const queue = new ProviderQueue()
    const now = vi.spyOn(Date, 'now')
    const start = Date.now()
    const pauseAfter = async at => {
      now.mockReturnValue(start + at)
      const request = async () => new Response('', { status: 429 })
      const error = await queue
        .run('u1', request, { interactive: true })
        .catch(err => err)
      return [error.code, error.info.retryAfter]
    }
    expect(await pauseAfter(0)).toEqual(['rate_limited', 5])
    expect(await pauseAfter(6000)).toEqual(['rate_limited', 10])
    now.mockRestore()
  })

  it('does not start a request that was cancelled while waiting', async () => {
    const queue = new ProviderQueue()
    const answers = []
    const slow = () => new Promise(resolve => answers.push(resolve))
    const running = Array.from({ length: 4 }, () => queue.run('u1', slow))
    const controller = new AbortController()
    const request = vi.fn(async () => ok())
    const waiting = queue
      .run('u1', request, { signal: controller.signal, interactive: true })
      .catch(err => err)
    controller.abort()
    expect((await waiting).name).toBe('AbortError')
    answers.forEach(answer => answer(ok()))
    await Promise.all(running)
    expect(request).not.toHaveBeenCalled()
  })

  it('tries again after Retry-After', async () => {
    const queue = new ProviderQueue()
    const responses = [
      new Response('', { status: 429, headers: { 'retry-after': '0.01' } }),
      ok(),
    ]
    const response = await queue.run('u1', async () => responses.shift())
    expect(response.status).toBe(200)
  })
})

describe('InFlight', () => {
  it('shares a call and cancels it when everyone has left', async () => {
    const inFlight = new InFlight()
    const start = vi.fn(
      signal =>
        new Promise((resolve, reject) =>
          signal.addEventListener('abort', () => reject(signal.reason))
        )
    )
    const [one, two] = [new AbortController(), new AbortController()]
    const calls = [one, two].map(({ signal }) =>
      inFlight.run('key', signal, start).catch(err => err.name)
    )
    expect(start).toHaveBeenCalledTimes(1)
    const [[shared]] = start.mock.calls
    one.abort()
    expect(await calls[0]).toBe('AbortError')
    expect(shared.aborted).toBe(false)
    two.abort()
    expect(await calls[1]).toBe('AbortError')
    expect(shared.aborted).toBe(true)
  })
})

describe('provider entries', () => {
  it('shows only the listed fields of a Zotero item, and no notes', () => {
    expect(
      zoteroItemToResult({
        data: {
          itemType: 'journalArticle',
          title: '<i>Deep</i> learning',
          creators: [
            { creatorType: 'editor', name: 'Someone' },
            { creatorType: 'author', firstName: 'Yann', lastName: 'LeCun' },
          ],
          publicationTitle: 'Nature',
          date: 'May 2015',
          DOI: '10.1/x',
          abstractNote: 'Long',
        },
      })
    ).toEqual({
      key: '',
      fields: {
        title: 'Deep learning',
        author: 'LeCun, Yann',
        journal: 'Nature',
        year: '2015',
        doi: '10.1/x',
      },
    })
    expect(zoteroItemToResult({ data: { itemType: 'note' } })).toBeNull()
  })

  it('leaves out a group the account may not read', async () => {
    const libraries = [
      { libraryType: 'user', libraryId: '1' },
      { libraryType: 'group', libraryId: '2' },
    ]
    const readable = await withCollections(libraries, async library => {
      if (library.libraryId === '2') throw new ProviderError('relink')
      return []
    })
    expect(readable.map(({ libraryId }) => libraryId)).toEqual(['1'])
    expect(
      await rejection(
        withCollections(libraries, async () => {
          throw new ProviderError('relink')
        })
      )
    ).toMatchObject({ code: 'relink' })
  })

  it("keeps the citation key of Zotero's export", () => {
    const keyOf = biblatex => zoteroItemToEntry({ data: {}, biblatex }).key
    expect(keyOf('@article{vaswani_attention_2023,\n  title = {T},\n}')).toBe(
      'vaswani_attention_2023'
    )
    // A key set in Zotero is the one its export writes
    expect(keyOf('@article{Vaswani2017,\n  title = {T},\n}')).toBe(
      'Vaswani2017'
    )
  })

  it('converts a Mendeley document', () => {
    const { type, key, fields } = documentToEntry({
      type: 'journal',
      title: 'R&D at 100%',
      authors: [
        { first_name: 'Igor', last_name: 'Žutić' },
        { last_name: 'World Bank' },
      ],
      year: 2009,
      month: 3,
      pages: '4-8',
      source: 'Nature',
      citation_key: 'Zutic2009',
      identifiers: { doi: '10.1/a_b' },
    })
    expect(type).toBe('article')
    expect(key).toBe('Zutic2009')
    expect(Object.fromEntries(fields.map(f => [f.name, f.value]))).toEqual({
      author: 'Žutić, Igor and {World Bank}',
      title: 'R\\&D at 100\\%',
      journal: 'Nature',
      year: '2009',
      month: 'mar',
      pages: '4--8',
      doi: '10.1/a_b',
    })
  })
})
