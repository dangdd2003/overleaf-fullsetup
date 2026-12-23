import assert from 'node:assert/strict'
import { describe, it } from 'vitest'
import { creditCycle, resolveLedger } from '../../../app/src/AiAssistCreditCycle.mjs'

const uid = '0123456789abcdef01234567'
const date = s => new Date(s)
const periodId = start => `${uid}:${start.toISOString()}`

function collection(...initial) {
  const docs = new Map(initial.map(doc => [doc._id, doc]))
  return {
    async findOne({ _id }) { return structuredClone(docs.get(_id)) },
    find({ userId, cycleStart: range }) {
      return { sort: () => ({ toArray: async () => [...docs.values()]
        .filter(d => d.userId === userId && d.cycleStart >= range.$gte && d.cycleStart <= range.$lte)
        .sort((a, b) => b.cycleStart - a.cycleStart) }) }
    },
    async updateOne({ _id }, { $setOnInsert }) {
      if (!docs.has(_id)) docs.set(_id, { _id, ...$setOnInsert })
    },
    async findOneAndUpdate(query, { $set }) {
      const doc = docs.get(query._id)
      if (doc && doc.id === query.id && (!('end' in query) || +doc.end === +query.end) &&
          +(doc.anchor ?? 0) === +(query.anchor ?? 0)) {
        Object.assign(doc, $set)
      }
    },
  }
}

function assertWindow(cycle, start, end, id = periodId(date(start))) {
  assert.deepEqual(cycle, { start: date(start), end: date(end), id, allowance: null })
}

describe('account credit anniversaries', () => {

  it.each([['2025', 28], ['2024', 29]])('preserves the January 31 anniversary across a clamped February in %s', async (year, day) => {
    const anchor = date(`${year}-01-31T13:22:17.129Z`)
    const start = date(`${year}-02-${day}T13:22:17.129Z`)
    const march = date(`${year}-03-31T13:22:17.129Z`)
    const c = collection()
    const current = await resolveLedger(c, uid, date(`${year}-03-01T00:00:00Z`), () => anchor)
    assertWindow(current, start, march)
    const next = await resolveLedger(c, uid, march, () => anchor)
    assertWindow(next, march, `${year}-04-30T13:22:17.129Z`)
  })

  it('initializes the full schedule on first use without searching for prior records', async () => {
    const c = collection()
    c.find = () => assert.fail('unexpected historical lookup')
    const signup = date('2026-01-31T10:23:45Z')
    const current = await resolveLedger(c, uid, date('2026-04-01Z'), () => signup)
    const boundary = date('2026-04-30T10:23:45Z')
    assertWindow(current, '2026-03-31T10:23:45Z', boundary)
    assert.deepEqual(await c.findOne({ _id: `${uid}:current` }), {
      _id: `${uid}:current`, userId: uid, anchor: signup, id: current.id, start: current.start, end: current.end,
    })
    const [ahead, behind] = await Promise.all([
      resolveLedger(c, uid, boundary, () => signup),
      resolveLedger(c, uid, new Date(+boundary - 1), () => signup),
    ])
    assertWindow(ahead, boundary, '2026-05-31T10:23:45Z')
    assert.deepEqual(behind, current)
  })

  it('reads the signup date only to start the schedule', async () => {
    const c = collection()
    let reads = 0
    const resolve = instant =>
      resolveLedger(c, uid, date(instant), async () => { reads++; return date('2025-01-10Z') })
    await resolve('2026-03-11Z')
    await resolve('2026-03-11Z')
    assertWindow(await resolve('2026-05-11Z'), '2026-05-10Z', '2026-06-10Z')
    assert.equal(reads, 1)
  })

  it('returns the monthly credits an admin set for the user in every period', async () => {
    const start = date('2026-04-10Z'), end = date('2026-05-10Z')
    const c = collection({ _id: `${uid}:current`, id: periodId(start), start, end, anchor: date('2025-01-10Z'), allowance: 0 })
    for (const instant of ['2026-03-11Z', '2026-04-11Z', '2026-07-11Z']) {
      assert.equal((await resolveLedger(c, uid, date(instant), assert.fail)).allowance, 0)
    }
  })

  it('clips historical lookup at both the issued start and intervening stored periods', async () => {
    const fixed = date('2025-01-10Z'), start = date('2026-04-05Z'), end = date('2026-05-10Z')
    const oldStart = date('2026-03-04Z'), oldEnd = date('2026-03-20Z')
    const c = collection({ _id: `${uid}:current`, id: periodId(start), start, end, anchor: fixed },
      { _id: periodId(oldStart), userId: uid, cycleStart: oldStart, cycleEnd: oldEnd })
    const at = instant => resolveLedger(c, uid, date(instant), () => fixed)
    assertWindow(await at('2026-03-03Z'), '2026-02-10Z', oldStart)
    assertWindow(await at('2026-03-04Z'), oldStart, oldEnd)
    assertWindow(await at('2026-03-21Z'), oldEnd, start)
    assertWindow(await at('2026-04-05Z'), start, end)
  })

  it('never projects a second cadence into a multi-month historical gap', async () => {
    const fixed = date('2025-01-10Z'), start = date('2026-05-10Z'), end = date('2026-06-10Z')
    const oldStart = date('2026-02-20Z'), oldEnd = date('2026-03-20Z')
    const c = collection({ _id: `${uid}:current`, id: periodId(start), start, end, anchor: fixed },
      { _id: periodId(oldStart), userId: uid, cycleStart: oldStart, cycleEnd: oldEnd })
    const early = await resolveLedger(c, uid, date('2026-03-30Z'), () => fixed)
    const late = await resolveLedger(c, uid, date('2026-04-15Z'), () => fixed)
    assertWindow(early, oldEnd, '2026-04-10Z')
    assertWindow(late, early.end, start)
  })

  it('returns identical ledger IDs for a stable anniversary irrespective of observation order', async () => {
    const c = collection(), signup = date('2024-01-31T16:34:56.789Z')
    await resolveLedger(c, uid, date('2026-03-01Z'), () => signup)
    for (const month of [10, 2, 0, 8, 5, 1, 11, 4, 3, 7, 9, 6]) {
      const now = new Date(Date.UTC(2026, month, 11)), expected = creditCycle(now, signup)
      const resolved = await resolveLedger(c, uid, now, () => signup)
      assertWindow(resolved, expected.start, expected.end)
      const after = await resolveLedger(c, uid, expected.end, () => signup)
      assert.equal(+after.start, +resolved.end)
    }
  })
})
