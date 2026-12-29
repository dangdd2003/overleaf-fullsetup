import { expect } from 'chai'
import { act, renderHook, waitFor } from '@testing-library/react'
import fetchMock from 'fetch-mock'
import sinon from 'sinon'
import useCreditBalance from '@/features/subscription/hooks/use-credit-balance'
import { creditRefreshDelay } from '@/features/subscription/util/credit-balance'

const asOf = '2025-01-01T00:00:00Z'
const cycleEnd = '2025-02-01T00:00:00Z'
const topUpNextExpiry = '2025-01-01T00:00:10Z'

describe('credit balance refresh', function () {
  afterEach(function () {
    fetchMock.removeRoutes().clearHistory()
    sinon.restore()
  })

  it('uses server time, the earlier deadline and a browser-safe timeout', function () {
    expect(creditRefreshDelay({ asOf, cycleEnd, topUpNextExpiry }, 10, 60)).to.equal(9950)
    expect(creditRefreshDelay({ asOf, cycleEnd, topUpNextExpiry: null }, 0, 0)).to.equal(2 ** 31 - 1)
    expect(creditRefreshDelay({ asOf, cycleEnd: topUpNextExpiry, topUpNextExpiry: cycleEnd }, 0, 0)).to.equal(10000)
    expect(creditRefreshDelay({ asOf, cycleEnd: asOf, topUpNextExpiry: null }, 0, 0)).to.equal(1000)
  })

  it('refreshes pending charges until they settle', async function () {
    let requests = 0
    fetchMock.get('/ai-assist/credits', () => ({
      asOf, cycleEnd, topUpNextExpiry: null,
      featureUsage: { pending: ++requests === 1 ? 2 : 0 },
    }))
    const clock = sinon.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    const { result, unmount } = renderHook(() => useCreditBalance())
    try {
      await act(async () => { clock.tick(0) })
      expect(result.current.balance?.featureUsage?.pending).to.equal(2)
      await act(async () => { clock.tick(10000) })
      expect(result.current.balance?.featureUsage?.pending).to.equal(0)
      await act(async () => { clock.tick(30000) })
      expect(requests).to.equal(2)
    } finally {
      unmount()
      clock.restore()
    }
  })

  it('refetches at expiry and on wake, and releases its timer on unmount', async function () {
    let requests = 0
    fetchMock.get('/ai-assist/credits', () => ({
      asOf, cycleEnd, topUpNextExpiry: requests === 0 ? topUpNextExpiry : null,
      remaining: ++requests,
    }))
    const clock = sinon.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    const { result, unmount } = renderHook(() => useCreditBalance())
    try {
      await act(async () => { clock.tick(0) })
      expect(result.current.balance?.remaining).to.equal(1)
      await act(async () => { clock.tick(10000) })
      expect(result.current.balance?.remaining).to.equal(2)
      await act(async () => {
        window.dispatchEvent(new Event('focus'))
        document.dispatchEvent(new Event('visibilitychange'))
        clock.tick(0)
      })
      expect(result.current.balance?.remaining).to.equal(3)
      unmount()
      window.dispatchEvent(new Event('focus'))
      clock.tick(2 ** 31 - 1)
      expect(requests).to.equal(3)
    } finally {
      clock.restore()
    }
  })

  it('does not fetch in a sleeping tab but does on return', async function () {
    let hidden = true
    sinon.stub(document, 'hidden').get(() => hidden)
    let requests = 0
    fetchMock.get('/ai-assist/credits', () => ({ asOf, cycleEnd, topUpNextExpiry, remaining: ++requests }))
    const { result, unmount } = renderHook(() => useCreditBalance())
    expect(requests).to.equal(0)
    hidden = false
    act(() => { document.dispatchEvent(new Event('visibilitychange')) })
    await waitFor(() => expect(result.current.balance?.remaining).to.equal(1))
    unmount()
  })
})
