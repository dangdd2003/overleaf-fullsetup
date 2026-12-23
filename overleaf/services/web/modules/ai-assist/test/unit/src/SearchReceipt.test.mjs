import assert from 'node:assert/strict'
import { it } from 'vitest'
import { createSearchReplay } from '../../../app/src/web-fetch/search-receipt.mjs'

it('claims before billing and replays without spending a fresh or cached search debit', async () => {
  let now = Date.now(), charges = 0
  const receipts = new Map()
  const db = {
    async insertOne(doc) {
      if (receipts.has(doc._id)) throw Object.assign(new Error('duplicate key'), { code: 11000 })
      receipts.set(doc._id, doc)
    },
    async findOne({ _id }) { return receipts.get(_id) },
    async updateOne({ _id }, { $set }) { Object.assign(receipts.get(_id), $set) },
  }
  const worker = () => createSearchReplay(async () => db, () => now)
  const req = { userId: 'owner', projectId: 'project', requestId: `${now}:00000000-0000-4000-8000-000000000001`, query: 'q' }
  let finish, started
  const ready = new Promise(resolve => { started = resolve })
  const first = worker()(req, async () => { charges++; started(); return new Promise(resolve => { finish = resolve }) })
  await ready
  const again = () => { throw new Error('duplicate dispatch') }
  await assert.rejects(worker()(req, again), /already started/)
  finish({ results: [{ url: 'https://example.org' }] })
  assert.deepEqual(await worker()(req, again), await first)
  for (const changed of [{ query: 'other' }, { source: 'suggest-fix' }]) {
    await assert.rejects(worker()({ ...req, ...changed }, again), /does not match/)
  }
  assert.equal(charges, 1)
  const cached = { ...req, requestId: req.requestId.replace(/1$/, '2') }
  const cachedResult = await worker()(cached, async () => { charges += 0.1; return { results: [] } })
  assert.deepEqual(await worker()(cached, again), cachedResult)
  assert.equal(charges, 1.1)
  receipts.clear(); now += 86_400_000
  await assert.rejects(worker()(req, again), /expired/)
})
