import { describe, it, expect, vi } from 'vitest'
import crypto from 'node:crypto'
import Settings from '@overleaf/settings'
import {
  verifySignature,
  challenge,
  handle,
} from '../../../app/src/DropboxWebhookController.mjs'
import dropboxPollScheduler, {
  createAccountPollScheduler,
} from '../../../app/src/DropboxPollScheduler.mjs'

const SECRET = 'app-secret-for-tests'

function signed(body, secret = SECRET) {
  return crypto.createHmac('sha256', secret).update(body).digest('hex')
}

function fakeRes() {
  const res = {
    headers: {},
    statusCode: 200,
    body: undefined,
    set(name, value) {
      this.headers[name.toLowerCase()] = value
      return this
    },
    sendStatus(code) {
      this.statusCode = code
      return this
    },
    send(body) {
      this.body = body
      return this
    },
  }
  return res
}

describe('Dropbox webhook', function () {
  it('accepts only the HMAC of the exact raw bytes', function () {
    const body = Buffer.from('{"list_folder":{"accounts":["dbid:1"]}}')
    expect(verifySignature(body, signed(body), SECRET)).to.equal(true)
    expect(verifySignature(body, signed(body, 'other'), SECRET)).to.equal(false)
    expect(verifySignature(Buffer.from('{}'), signed(body), SECRET)).to.equal(false)
    expect(verifySignature(body, undefined, SECRET)).to.equal(false)
    expect(verifySignature(body, signed(body), '')).to.equal(false)
    expect(verifySignature('text', signed(body), SECRET)).to.equal(false)
  })

  it('echoes the challenge as text/plain with nosniff', function () {
    const res = fakeRes()
    challenge({ query: { challenge: 'abc-123' } }, res)
    expect(res.body).to.equal('abc-123')
    expect(res.headers['content-type']).to.match(/^text\/plain/)
    expect(res.headers['x-content-type-options']).to.equal('nosniff')
  })

  it('rejects a challenge that is missing or not a plain token', function () {
    expect(challenge({ query: {} }, fakeRes()).statusCode).to.equal(400)
    expect(challenge({ query: { challenge: '<script>' } }, fakeRes()).statusCode).to.equal(400)
  })

  it('answers 403 for a bad signature and schedules nothing', function () {
    Settings.dropboxSync = { clientSecret: SECRET }
    const body = Buffer.from('{"list_folder":{"accounts":["dbid:x"]}}')
    const res = fakeRes()
    handle({ body, get: () => 'bad' }, res)
    expect(res.statusCode).to.equal(403)
    expect(dropboxPollScheduler.pendingCount()).to.equal(0)
  })

  it('answers 200 and schedules a poll per account for a valid signature', function () {
    Settings.dropboxSync = { clientSecret: SECRET }
    const body = Buffer.from('{"list_folder":{"accounts":["dbid:webhook-test"]}}')
    const res = fakeRes()
    handle({ body, get: name => (name === 'X-Dropbox-Signature' ? signed(body) : undefined) }, res)
    expect(res.statusCode).to.equal(200)
    expect(dropboxPollScheduler.pendingCount()).to.equal(1)
    dropboxPollScheduler.stop()
  })
})

describe('createAccountPollScheduler', function () {
  function fakeTimers() {
    let nextId = 1
    const pending = new Map()
    return {
      pending,
      setTimer(fn, ms) {
        const id = nextId++
        pending.set(id, { fn, ms })
        return id
      },
      clearTimer(id) {
        pending.delete(id)
      },
      fireAll() {
        for (const [id, { fn }] of [...pending]) {
          pending.delete(id)
          fn()
        }
      },
    }
  }

  it('debounces repeated notifications for one account into a single poll', async function () {
    const timers = fakeTimers()
    const onPoll = vi.fn(async () => {})
    const scheduler = createAccountPollScheduler({ debounceMs: 2000, ...timers })
    scheduler.setPollHandler(onPoll)
    scheduler.schedule('dbid:a')
    scheduler.schedule('dbid:a')
    scheduler.schedule('dbid:a')
    expect(timers.pending.size).to.equal(1)
    expect([...timers.pending.values()][0].ms).to.equal(2000)
    timers.fireAll()
    await new Promise(resolve => setImmediate(resolve))
    expect(onPoll).toHaveBeenCalledTimes(1)
    expect(onPoll).toHaveBeenCalledWith('dbid:a')
  })

  it('keeps accounts apart and stop clears pending polls', function () {
    const timers = fakeTimers()
    const scheduler = createAccountPollScheduler(timers)
    scheduler.schedule('dbid:a')
    scheduler.schedule('dbid:b')
    expect(scheduler.pendingCount()).to.equal(2)
    scheduler.stop()
    expect(scheduler.pendingCount()).to.equal(0)
    expect(timers.pending.size).to.equal(0)
  })
})
