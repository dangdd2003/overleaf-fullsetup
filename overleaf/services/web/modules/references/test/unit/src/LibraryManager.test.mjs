import { beforeEach, describe, expect, it, vi } from 'vitest'

const rejection = promise =>
  promise.then(
    () => {
      throw new Error('expected a rejection')
    },
    err => err
  )

const store = { docs: [] }
vi.mock('../../../../../app/src/infrastructure/mongodb.mjs', () => ({
  ObjectId: class {
    constructor(id) {
      this.id = String(id ?? 'x')
    }
    toString() {
      return this.id
    }
  },
  db: {},
}))
vi.mock('../../../../../app/src/infrastructure/LockManager.mjs', () => ({
  default: { promises: { runWithLock: (_namespace, _id, task) => task() } },
}))
vi.mock('../../../app/src/LibraryModels.mjs', () => ({
  getUsedBytes: async () => store.usedBytes ?? 0,
}))

const LibraryManager = await import('../../../app/src/LibraryManager.mjs')

describe('LibraryManager helpers', () => {
  beforeEach(() => {
    store.docs = []
  })

  it('matches search text regardless of case, accents and LaTeX markup', () => {
    expect(LibraryManager.normalizeForSearch('{\\"O}sterreich Caf\u00e9')).toBe(
      'osterreich cafe'
    )
  })

  it('finds DOIs in bare text and links but not inside BibTeX entries', () => {
    const text = [
      'https://doi.org/10.1000/xyz123.',
      'doi:10.5555/abc',
      '@article{k, doi = {10.9999/inside}, title = {t}}',
    ].join('\n')
    expect(LibraryManager.extractDois(text)).toEqual([
      '10.1000/xyz123',
      '10.5555/abc',
    ])
  })

  it('stays fast on text made to slow the DOI search down', () => {
    const started = performance.now()
    for (const text of [
      '@a{'.repeat(50_000),
      `10.1000/${'.'.repeat(200_000)}`,
      `10.1000/${').'.repeat(100_000)}x`,
    ]) {
      LibraryManager.extractDois(text)
    }
    expect(performance.now() - started).toBeLessThan(2000)
  })

  it('builds the citation key from first author and year', () => {
    expect(
      LibraryManager.baseCitationKey({ author: 'Doe, Jane and Roe, R', year: '1994' })
    ).toBe('Doe1994')
    expect(LibraryManager.baseCitationKey({ author: 'Doe', year: 'n.d.' })).toBe('Doe')
    expect(LibraryManager.baseCitationKey({ year: '2015' })).toBe('unknown2015')
    expect(
      LibraryManager.baseCitationKey({ author: 'Müller, Jörg and {LeCun}, Y', year: '2015' })
    ).toBe('Muller2015')
    expect(
      LibraryManager.baseCitationKey({ author: 'van der Berg, A', year: '2001' })
    ).toBe('vanderBerg2001')
  })

  it('reads the year and journal of BibLaTeX entries', () => {
    const fields = { author: 'Doe, J', date: '2020-05', journaltitle: 'Nature' }
    expect(LibraryManager.baseCitationKey(fields)).toBe('Doe2020')
    expect(LibraryManager.searchTextOf('k', fields)).toContain('nature 2020')
  })

  it('rejects values that would break a .bib file', async () => {
    expect(
      await rejection(
        LibraryManager.addEntries(
          'u1',
          [{ type: 'misc', key: 'k', fields: { title: 'a}' } }],
          { limitBytes: 1000 }
        )
      )
    ).toMatchObject({ code: 'invalid_entry' })
    expect(LibraryManager.cleanKey('a, b{c}')).toBe('abc')
  })

  it('rejects an add that would pass the Library size cap', async () => {
    store.usedBytes = 1000
    const error = await LibraryManager.addEntries(
      'u1',
      [{ type: 'misc', key: 'k', fields: { note: 'hello' } }],
      { limitBytes: 1000 }
    ).catch(err => err)
    expect(error.code).toBe('library_size_limit_reached')
  })
})

describe('resolveDoi', () => {
  it('asks doi.org for BibTeX and parses the reply', async () => {
    const fetchMock = vi.fn(async (url, init) => {
      expect(url).toBe('https://doi.org/10.1000/abc')
      expect(init.headers.Accept).toBe('application/x-bibtex')
      return new Response('@article{LeCun_2015, author = {LeCun, Yann}, title = {T}, year = {2015}}\n', {
        status: 200,
        headers: { 'content-type': 'application/x-bibtex' },
      })
    })
    vi.stubGlobal('fetch', fetchMock)
    const entry = await LibraryManager.resolveDoi('10.1000/abc')
    // The agency's key is dropped; one is made when the entry is added
    expect(entry).toEqual({
      type: 'article',
      key: '',
      fields: [
        { name: 'author', value: 'LeCun, Yann' },
        { name: 'title', value: 'T' },
        { name: 'year', value: '2015' },
      ],
    })
    vi.unstubAllGlobals()
  })

  it('follows doi.org only to a DOI registration agency', async () => {
    const visited = []
    const redirectTo = target => async url => {
      visited.push(String(url))
      return visited.length === 1
        ? new Response(null, { status: 302, headers: { location: target } })
        : new Response('@misc{https://doi.org/10.1000/abc, title = {T}}')
    }
    vi.stubGlobal('fetch', redirectTo('https://data.crosscite.org/10.1000/abc'))
    // The link DataCite uses as a key is dropped
    expect((await LibraryManager.resolveDoi('10.1000/abc')).key).toBe('')

    visited.length = 0
    vi.stubGlobal('fetch', redirectTo('http://169.254.169.254/latest'))
    expect(
      await rejection(
        LibraryManager.resolveDoi('10.1000/abc')
      )
    ).toMatchObject({ code: 'doi_unavailable' })
    expect(visited).toHaveLength(1)
    vi.unstubAllGlobals()
  })

  it('stops reading a reply without a length once it is too large', async () => {
    let pulled = 0
    const body = new ReadableStream({
      pull(controller) {
        pulled++
        controller.enqueue(new Uint8Array(16 * 1024).fill(32))
      },
    })
    vi.stubGlobal('fetch', async () => new Response(body, { status: 200 }))
    const error = await LibraryManager.resolveDoi('10.1000/big').catch(e => e)
    expect(error).toMatchObject({ code: 'doi_unavailable', status: 503 })
    expect(pulled).toBeLessThan(10)
    vi.unstubAllGlobals()
  })

  it('reports a DOI that doi.org does not know', async () => {
    vi.stubGlobal('fetch', async () => new Response('', { status: 404 }))
    expect(await rejection(LibraryManager.resolveDoi('10.1000/none'))).toMatchObject({
      code: 'doi_not_found',
    })
    vi.unstubAllGlobals()
  })
})
