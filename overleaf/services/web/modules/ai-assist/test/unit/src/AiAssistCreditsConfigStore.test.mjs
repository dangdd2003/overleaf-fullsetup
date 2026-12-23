import assert from 'node:assert/strict'
import { describe, expect, it } from 'vitest'
import { CreditsConfigStore } from '../../../app/src/AiAssistCreditsConfigStore.mjs'

function store() {
  let doc = null
  const query = run => ({ lean: () => query(run), exec: async () => run() })
  return new CreditsConfigStore({
    model: {
      findById: () => query(() => doc),
      updateOne: (_query, { $set }) => query(() => { doc = { ...doc, ...$set } }),
    },
  })
}

describe('AI credit settings', () => {
  it('gives 100 credits a month and keeps extra credits a year until an admin changes it', async () => {
    expect(await store().getCreditsConfig()).toEqual({ monthlyAllowance: 100, topUpExpiryDays: 365 })
  })

  it('saves only the settings it gets, including zero credits and no expiry', async () => {
    const s = store()
    expect(await s.saveCreditsConfig({ monthlyAllowance: '0' })).toEqual({ monthlyAllowance: 0, topUpExpiryDays: 365 })
    expect(await s.saveCreditsConfig({ topUpExpiryDays: null })).toEqual({ monthlyAllowance: 0, topUpExpiryDays: null })
  })

  it('refuses values out of range and saves nothing', async () => {
    const s = store()
    for (const input of [
      null, { monthlyAllowance: -1 }, { monthlyAllowance: 1.5 }, { monthlyAllowance: '' }, { monthlyAllowance: null },
      { monthlyAllowance: 1_000_001 }, { monthlyAllowance: 5, topUpExpiryDays: 0 }, { topUpExpiryDays: 3651 },
    ]) {
      await assert.rejects(s.saveCreditsConfig(input), { status: 400 })
    }
    expect((await s.getCreditsConfig()).monthlyAllowance).toBe(100)
  })
})
