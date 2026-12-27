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
  it('has no monthly limit and keeps extra credits a year until an admin changes it', async () => {
    expect(await store().getCreditsConfig()).toEqual({ monthlyAllowance: null, topUpExpiryDays: 365 })
  })

  it('keeps a monthly number that was saved, including zero credits', async () => {
    const s = store()
    await s.saveCreditsConfig({ monthlyAllowance: '100' })
    expect((await s.getCreditsConfig()).monthlyAllowance).toBe(100)
    expect(await s.saveCreditsConfig({ monthlyAllowance: '0' })).toEqual({ monthlyAllowance: 0, topUpExpiryDays: 365 })
  })

  it('saves only the settings it gets, and no expiry', async () => {
    const s = store()
    await s.saveCreditsConfig({ monthlyAllowance: 0 })
    expect(await s.saveCreditsConfig({ topUpExpiryDays: null })).toEqual({ monthlyAllowance: 0, topUpExpiryDays: null })
  })

  it('takes a blank monthly value as no limit', async () => {
    const s = store()
    await s.saveCreditsConfig({ monthlyAllowance: 50 })
    expect(await s.saveCreditsConfig({ monthlyAllowance: '' })).toEqual({ monthlyAllowance: null, topUpExpiryDays: 365 })
    expect(await s.saveCreditsConfig({ monthlyAllowance: null })).toEqual({ monthlyAllowance: null, topUpExpiryDays: 365 })
  })

  it('refuses values out of range and saves nothing', async () => {
    const s = store()
    await s.saveCreditsConfig({ monthlyAllowance: 100 })
    for (const input of [
      null, { monthlyAllowance: -1 }, { monthlyAllowance: 1.5 }, { monthlyAllowance: 'many' },
      { monthlyAllowance: 1_000_001 }, { monthlyAllowance: 5, topUpExpiryDays: 0 }, { topUpExpiryDays: 3651 },
    ]) {
      await assert.rejects(s.saveCreditsConfig(input), { status: 400 })
    }
    expect((await s.getCreditsConfig()).monthlyAllowance).toBe(100)
  })
})
