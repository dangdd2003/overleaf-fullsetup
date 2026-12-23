import { describe, it, expect, vi, beforeEach } from 'vitest'

const HistoryManager = {
  promises: {
    flushProject: vi.fn(),
    injectUserDetails: vi.fn(data => data),
  },
}
const fetchJson = vi.fn()

vi.mock('@overleaf/fetch-utils', () => ({ fetchJson }))
vi.mock('../../../../../app/src/Features/History/HistoryManager.mjs', () => ({
  default: HistoryManager,
}))

const { default: McpHistoryController, summariseDiff } = await import(
  '../../../app/src/McpHistoryController.mjs'
)

function res() {
  return {
    statusCode: 200,
    body: null,
    status(s) {
      this.statusCode = s
      return this
    },
    json(b) {
      this.body = b
      return this
    },
    setHeader() {},
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  HistoryManager.promises.injectUserDetails.mockImplementation(data => data)
})

describe('McpHistoryController.listHistory', () => {
  const update = {
    fromV: 4,
    toV: 6,
    meta: {
      start_ts: 1700000000000,
      end_ts: 1700000060000,
      users: [{ first_name: 'Ada', last_name: 'Lovelace', email: 'a@x' }],
    },
    labels: [],
    pathnames: ['main.tex'],
    project_ops: [{ remove: { pathname: 'old.tex' } }],
  }

  it('flushes, then returns versions with paths that carry a leading slash', async () => {
    fetchJson.mockResolvedValue({ updates: [update], nextBeforeTimestamp: 17 })
    const r = res()
    await McpHistoryController.listHistory(
      { params: { projectId: 'p1' }, query: { limit: '5' }, mcpUserId: 'u1' },
      r
    )
    expect(HistoryManager.promises.flushProject).toHaveBeenCalledWith('p1')
    expect(String(fetchJson.mock.calls[0][0])).toContain('min_count=5')
    expect(r.body.nextBefore).toBe(17)
    const [entry] = r.body.entries
    expect(entry.fromVersion).toBe(4)
    expect(entry.toVersion).toBe(6)
    expect(entry.authors).toEqual(['Ada Lovelace'])
    expect(entry.changes).toEqual([
      { path: '/main.tex', change: 'edited' },
      { path: '/old.tex', change: 'deleted' },
    ])
  })

  it('keeps only entries that touched the requested path', async () => {
    fetchJson.mockResolvedValue({ updates: [update] })
    const r = res()
    await McpHistoryController.listHistory(
      { params: { projectId: 'p1' }, query: { path: 'other.tex' } },
      r
    )
    expect(r.body.entries).toEqual([])
    expect(r.body.path).toBe('/other.tex')
  })

  it('rejects a limit below 1 or not a whole number', async () => {
    for (const limit of ['0', '2.5', 'many']) {
      const r = res()
      await McpHistoryController.listHistory(
        { params: { projectId: 'p1' }, query: { limit } },
        r
      )
      expect(r.statusCode, limit).toBe(400)
    }
    expect(fetchJson).not.toHaveBeenCalled()
  })

  it('accepts a limit above 100', async () => {
    fetchJson.mockResolvedValue({ updates: [] })
    const r = res()
    await McpHistoryController.listHistory(
      { params: { projectId: 'p1' }, query: { limit: '500' }, mcpUserId: 'u1' },
      r
    )
    expect(r.statusCode).toBe(200)
    expect(fetchJson.mock.calls[0][0].searchParams.get('min_count')).toBe('500')
  })
})

describe('McpHistoryController.listHistory path filter paging', () => {
  const touching = {
    fromV: 1,
    toV: 2,
    meta: { start_ts: 1, end_ts: 2, users: [] },
    labels: [],
    pathnames: ['main.tex'],
    project_ops: [],
  }
  const elsewhere = { ...touching, pathnames: ['other.tex'] }

  it('keeps reading older pages until the filtered list fills', async () => {
    fetchJson
      .mockResolvedValueOnce({ updates: [elsewhere], nextBeforeTimestamp: 9 })
      .mockResolvedValueOnce({ updates: [touching], nextBeforeTimestamp: 4 })
    const r = res()
    await McpHistoryController.listHistory(
      {
        params: { projectId: 'p1' },
        query: { path: 'main.tex', limit: '1' },
        mcpUserId: 'u1',
      },
      r
    )
    expect(fetchJson).toHaveBeenCalledTimes(2)
    expect(String(fetchJson.mock.calls[1][0])).toContain('before=9')
    expect(r.body.entries).toHaveLength(1)
    expect(r.body.nextBefore).toBe(4)
  })

  it('trims an overshooting page to limit and resumes after the last kept entry', async () => {
    const page = [
      { ...touching, fromV: 30, toV: 31 },
      { ...touching, fromV: 20, toV: 21 },
      { ...touching, fromV: 10, toV: 11 },
    ]
    fetchJson.mockResolvedValueOnce({ updates: page, nextBeforeTimestamp: 5 })
    const r = res()
    await McpHistoryController.listHistory(
      {
        params: { projectId: 'p1' },
        query: { path: 'main.tex', limit: '2' },
        mcpUserId: 'u1',
      },
      r
    )
    expect(fetchJson).toHaveBeenCalledTimes(1)
    expect(r.body.entries.map(e => e.fromVersion)).toEqual([30, 20])
    expect(r.body.nextBefore).toBe(20)
  })

  it('stops when history runs out, returning no nextBefore', async () => {
    fetchJson.mockResolvedValueOnce({ updates: [elsewhere] })
    const r = res()
    await McpHistoryController.listHistory(
      { params: { projectId: 'p1' }, query: { path: 'main.tex' }, mcpUserId: 'u1' },
      r
    )
    expect(fetchJson).toHaveBeenCalledTimes(1)
    expect(r.body.entries).toEqual([])
    expect(r.body.nextBefore).toBeNull()
  })

  it('stops after the page budget and resumes from the last page read', async () => {
    fetchJson.mockResolvedValue({ updates: [elsewhere], nextBeforeTimestamp: 7 })
    const r = res()
    await McpHistoryController.listHistory(
      { params: { projectId: 'p1' }, query: { path: 'main.tex', limit: '5' }, mcpUserId: 'u1' },
      r
    )
    expect(fetchJson).toHaveBeenCalledTimes(10)
    expect(r.body.entries).toEqual([])
    expect(r.body.nextBefore).toBe(7)
  })
})
