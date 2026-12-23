import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  QUERY_TIMEOUT_MS,
  daysBefore,
  fillDays,
  firstOpenDay,
  knownCounts,
  seriesStart,
} from '../../../app/src/stats/StatsQueries.mjs'
import CompileStatsReader from '../../../app/src/stats/CompileStatsReader.mjs'
import { db } from '../../../../../app/src/infrastructure/mongodb.mjs'

vi.mock('@overleaf/settings', () => ({
  default: { mongo: { options: { socketTimeoutMS: 10000 } } },
}))
vi.mock('../../../../../app/src/infrastructure/mongodb.mjs', () => ({
  ObjectId: {},
  READ_PREFERENCE_SECONDARY: 'secondaryPreferred',
  db: { compileStats: { aggregate: vi.fn(), find: vi.fn() } },
}))

describe('statistics helpers', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: new Date('2026-03-15T23:30:00Z') })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('fills 30 UTC days, newest first, and adds up rows of the same day', () => {
    const days = fillDays(
      [
        { day: '2026-03-15', a: 1 },
        { day: '2026-03-15', a: 2, b: 5 },
        { day: '2026-02-14', a: 9 }, // the first day
        { day: '2026-02-13', a: 9 }, // too old
        { day: null, a: 9 },
      ],
      ['a', 'b']
    )
    expect(days).toHaveLength(30)
    expect(days[0]).toEqual({ day: '2026-03-15', a: 3, b: 5 })
    expect(days[1]).toEqual({ day: '2026-03-14', a: 0, b: 0 })
    expect(days[29]).toEqual({ day: '2026-02-14', a: 9, b: 0 })
    expect(seriesStart()).toEqual(new Date('2026-02-14T00:00:00Z'))
  })

  it('never returns a value that is not known', () => {
    expect(
      knownCounts(
        [
          { _id: 'dark', count: 1 },
          { _id: '<b>text of a user</b>', count: 2 },
          { _id: null, count: 3 },
        ],
        ['dark', 'default'],
        'default'
      )
    ).toEqual([
      { key: 'default', count: 3 },
      { key: 'other', count: 2 },
      { key: 'dark', count: 1 },
    ])
  })

  it('ends a query before the driver gives up on its socket', () => {
    expect(QUERY_TIMEOUT_MS).toBe(8000)
  })

  it('reads again only the days that were not over at the last run', () => {
    const open = at => firstOpenDay(at && { at: new Date(at) }).toISOString()
    expect(open()).toBe('2026-02-14T00:00:00.000Z')
    expect(open('2026-03-14T12:00:00Z')).toBe('2026-03-14T00:00:00.000Z')
    // entries of the evening may have come in late
    expect(open('2026-03-15T00:30:00Z')).toBe('2026-03-14T00:00:00.000Z')
    expect(open('2025-01-01T12:00:00Z')).toBe('2026-02-14T00:00:00.000Z')

    const rows = [
      { day: '2026-03-14', a: 1, b: 1 },
      { day: '2026-03-13', a: 2, b: 2 },
    ]
    const since = firstOpenDay({ at: new Date('2026-03-14T12:00:00Z') })
    expect(daysBefore(rows, since, ['a'])).toEqual([
      { day: '2026-03-13', a: 2 },
    ])
    expect(daysBefore(undefined, since, ['a'])).toEqual([])
  })

  describe('compiles', () => {
    const day = (_id, values) => ({
      _id,
      success: 0,
      failure: 0,
      timedout: 0,
      stopped: 0,
      ms: 0,
      timed: 0,
      ...values,
    })
    const today = day('2026-03-15', {
      success: 3,
      failure: 1,
      ms: 8000,
      timed: 4,
    })
    const yesterday = day('2026-03-14', { success: 1, ms: 2000, timed: 1 })
    const summary = previous => CompileStatsReader.parts().summary({ previous })
    const matched = () =>
      db.compileStats.aggregate.mock.calls.at(-1)[0][0].$match

    beforeEach(() => {
      vi.clearAllMocks()
      db.compileStats.find.mockReturnValue({
        toArray: async () => [yesterday, today],
      })
    })

    it('adds the days that are over to the total only once', async () => {
      db.compileStats.aggregate.mockReturnValue({
        toArray: async () => [
          { ...day(null, { success: 10 }), since: '2026-01-05' },
        ],
      })
      const value = await summary()
      expect(matched()).toEqual({ _id: { $lt: '2026-03-14' } })
      expect(value.since).toBe('2026-01-05')
      expect(value.periods.map(row => [row.key, row.total])).toEqual([
        ['today', 4],
        ['week', 5],
        ['month', 5],
        ['all', 15],
      ])
      expect(value.periods[0].averageMs).toBe(2000)

      // the same day: nothing new to add
      const again = await summary({ at: new Date(), value })
      expect(db.compileStats.aggregate).toHaveBeenCalledTimes(1)
      expect(again.periods[3].total).toBe(15)

      vi.setSystemTime(new Date('2026-03-16T10:00:00Z'))
      db.compileStats.aggregate.mockReturnValue({
        toArray: async () => [{ ...yesterday, _id: null, since: '2026-03-14' }],
      })
      const next = await summary({ at: new Date(), value })
      expect(matched()).toEqual({
        _id: { $gte: '2026-03-14', $lt: '2026-03-15' },
      })
      expect(next.since).toBe('2026-01-05')
      expect(next.periods[3].total).toBe(15)
    })

    it('shows zeros before the first compile is counted', async () => {
      db.compileStats.aggregate.mockReturnValue({ toArray: async () => [] })
      db.compileStats.find.mockReturnValue({ toArray: async () => [] })
      const value = await summary()
      expect(value.since).toBe(null)
      expect(value.periods[3]).toMatchObject({ total: 0, averageMs: null })
      const [first] = await CompileStatsReader.parts().perDay()
      expect(first).toMatchObject({ day: '2026-03-15', total: 0 })
    })
  })
})
