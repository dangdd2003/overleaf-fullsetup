import { beforeEach, describe, expect, it } from 'vitest'
import RedisWebLocker from '@overleaf/redis-wrapper/RedisWebLocker.js'

function fakeRedis() {
  const store = new Map()
  return {
    store,
    set(key, value, _ex, _expiry, _nx, callback) {
      const free = !store.has(key)
      if (free) store.set(key, value)
      setImmediate(callback, null, free ? 'OK' : null)
    },
    eval(_script, _count, key, value, callback) {
      const held = store.get(key) === value
      if (held) store.delete(key)
      setImmediate(callback, null, held ? 1 : 0)
    },
  }
}

function createLocker(rclient, lockTestInterval) {
  return new RedisWebLocker({
    rclient,
    getKey: (namespace, id) => `lock:web:${namespace}:${id}`,
    options: { lockTestInterval, maxLockWaitTime: 1000 },
  })
}

describe('LockManager - running with the lock', function () {
  let rclient
  beforeEach(function () {
    rclient = fakeRedis()
  })

  it('hands the lock over on release, one holder at a time and in order', async function () {
    // Waiting for a single test of the lock would exceed the test's own limit
    const locker = createLocker(rclient, 60_000)
    const order = []
    let holders = 0
    let mostHolders = 0
    await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        locker.promises.runWithLock('ns', 'id', async () => {
          mostHolders = Math.max(mostHolders, ++holders)
          await new Promise(resolve => setTimeout(resolve, 2))
          order.push(i)
          holders--
        })
      )
    )
    expect(mostHolders).to.equal(1)
    expect(order).to.deep.equal([0, 1, 2, 3, 4, 5, 6, 7, 8, 9])
    expect(rclient.store.size).to.equal(0)
  })

  it('hands the lock over when the holder fails', async function () {
    const locker = createLocker(rclient, 60_000)
    const [first, second] = await Promise.allSettled([
      locker.promises.runWithLock('ns', 'id', async () => {
        throw new Error('oops')
      }),
      locker.promises.runWithLock('ns', 'id', async () => 'done'),
    ])
    expect(first.reason.message).to.equal('oops')
    expect(second.value).to.equal('done')
  })

  it('still tests the lock when another process holds it', async function () {
    const locker = createLocker(rclient, 5)
    rclient.store.set('lock:web:ns:id', 'other process')
    setTimeout(() => rclient.store.delete('lock:web:ns:id'), 30)
    expect(
      await locker.promises.runWithLock('ns', 'id', async () => 'done')
    ).to.equal('done')
  })

  it('leaves the lock to other processes after some hand-overs in a row', async function () {
    const locker = createLocker(rclient, 300)
    let done = 0
    const requests = Array.from({ length: 20 }, () =>
      locker.promises.runWithLock('ns', 'id', async () => done++)
    )
    await new Promise(resolve => setTimeout(resolve, 100))
    // One got it at once, ten more by a hand-over. Now anyone can take it
    expect(done).to.equal(11)
    expect(rclient.store.size).to.equal(0)
    await Promise.all(requests)
    expect(done).to.equal(20)
  })

  it('gives up when another process never releases it', async function () {
    const locker = createLocker(rclient, 50)
    rclient.store.set('lock:web:ns:id', 'other process')
    await expect(
      locker.promises.runWithLock('ns', 'id', async () => 'done')
    ).to.be.rejectedWith('Timeout')
  })
})
