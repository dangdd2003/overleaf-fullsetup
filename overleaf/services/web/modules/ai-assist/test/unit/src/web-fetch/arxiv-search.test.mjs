import { describe, it, expect, vi } from 'vitest'
import { rejects } from 'node:assert/strict'
import { searchArxiv } from '../../../../app/src/web-fetch/arxiv-search.mjs'

const feed = entries =>
  `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom">${entries}</feed>`
const entry = (id, title = 'A &amp; B') =>
  `<entry><id>${id}</id><title>${title}</title><summary> First\n second </summary><published>2024-01-03T00:00:00Z</published><author><name>Alice</name></author></entry>`

describe('searchArxiv', () => {
  it('uses injected transport and normalizes Atom records', async () => {
    const getText = vi
      .fn()
      .mockResolvedValue(feed(entry('http://arxiv.org/abs/2401.01234v2')))
    const hits = await searchArxiv({
      query: ' quantum & gravity ',
      limit: 3,
      getText,
    })
    const url = new URL(getText.mock.calls[0][0])
    expect(url.origin + url.pathname).toBe('https://export.arxiv.org/api/query')
    expect(url.searchParams.get('search_query')).toBe('all:quantum & gravity')
    expect(url.searchParams.get('max_results')).toBe('3')
    expect(hits).toEqual([
      {
        id: 'arxiv:2401.01234v2',
        url: 'https://arxiv.org/abs/2401.01234v2',
        title: 'A & B',
        snippet: 'First second',
        authors: ['Alice'],
        published: '2024-01-03',
        year: 2024,
      },
    ])
  })

  it('accepts legacy identifiers and skips invalid or hostile URLs', async () => {
    const xml = feed(
      [
        entry('https://arxiv.org/abs/hep-th/9901001'),
        entry('https://arxiv.org.evil.test/abs/2401.01234'),
        entry('https://arxiv.org/abs/../../2401.01234'),
        entry('https://arxiv.org/abs/2401.01234?redirect=evil'),
        entry('https://arxiv.org/abs/2401.01234', ''),
      ].join('')
    )
    const hits = await searchArxiv({ query: 'test', getText: async () => xml })
    expect(hits).toHaveLength(1)
    expect(hits[0].url).toBe('https://arxiv.org/abs/hep-th/9901001')
  })

  it('rejects malformed XML, entity declarations and error feeds', async () => {
    for (const xml of [
      '<feed><entry>',
      '<!DOCTYPE feed [<!ENTITY x "value">]><feed/>',
      feed(entry('http://arxiv.org/api/errors#incorrect_id_format')),
    ]) {
      await rejects(searchArxiv({ query: 'x', getText: async () => xml }))
    }
    expect(
      await searchArxiv({ query: 'x', getText: async () => feed('') })
    ).toEqual([])
  })

  it('validates arguments before calling transport and propagates transport failures', async () => {
    const getText = vi.fn().mockRejectedValue(new Error('transport'))
    for (const args of [
      { query: '' },
      { query: 'x\ny' },
      { query: 'x', limit: 21 },
    ]) {
      await rejects(searchArxiv({ ...args, getText }))
    }
    expect(getText).not.toHaveBeenCalled()
    await rejects(searchArxiv({ query: 'x', getText }), /transport/)
  })
})
