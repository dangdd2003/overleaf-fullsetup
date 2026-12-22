import { act, renderHook } from '@testing-library/react'
import { expect } from 'chai'
import sinon from 'sinon'
import {
  ACTION_NOTICE_MS,
  useActionNotice,
  useAutoDismiss,
} from '@/shared/hooks/use-auto-dismiss'

describe('useAutoDismiss', function () {
  let clock: sinon.SinonFakeTimers
  beforeEach(function () {
    clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  })
  afterEach(function () {
    clock.restore()
  })

  it('gives a replacement notice its full delay, without restarting on unrelated renders', function () {
    const dismiss = sinon.spy()
    const { rerender } = renderHook(
      ({ id }) => useAutoDismiss(true, () => dismiss(id), ACTION_NOTICE_MS, id),
      { initialProps: { id: 1 } }
    )
    clock.tick(ACTION_NOTICE_MS - 1)
    rerender({ id: 2 })
    clock.tick(ACTION_NOTICE_MS - 1)
    rerender({ id: 2 })
    expect(dismiss).not.to.have.been.called
    clock.tick(1)
    expect(dismiss).to.have.been.calledOnceWithExactly(2)
  })

  it('restarts for repeated actions that produce the same message', function () {
    const { result } = renderHook(() => useActionNotice())
    act(() => result.current[1]('Saved'))
    act(() => {
      clock.tick(ACTION_NOTICE_MS - 1)
    })
    act(() => result.current[1]('Saved'))
    act(() => {
      clock.tick(ACTION_NOTICE_MS - 1)
    })
    expect(result.current[0]).to.equal('Saved')
    act(() => {
      clock.tick(1)
    })
    expect(result.current[0]).to.equal(null)
  })

  it('cancels pending dismissals when hidden or unmounted', function () {
    const dismiss = sinon.spy()
    const { rerender, unmount } = renderHook(
      ({ active }) => useAutoDismiss(active, dismiss, ACTION_NOTICE_MS),
      { initialProps: { active: true } }
    )
    rerender({ active: false })
    clock.tick(ACTION_NOTICE_MS)
    rerender({ active: true })
    unmount()
    clock.tick(ACTION_NOTICE_MS)
    expect(dismiss).not.to.have.been.called
  })
})
