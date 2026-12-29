import { runInNewContext } from 'node:vm'
import express from 'express'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  settings: { enablePythonRunner: true },
  state: { override: undefined, userId: 'user-1' },
}))
vi.mock('@overleaf/settings', () => ({ default: mocks.settings }))
vi.mock(
  '../../../../admin-user-management/app/src/AdminUserFeatures.mjs',
  () => ({
    getAdminOverride: async () => ({ pythonRunner: mocks.state.override }),
  })
)
vi.mock(
  '../../../../../app/src/Features/Authentication/SessionManager.mjs',
  () => ({ default: { getLoggedInUserId: () => mocks.state.userId } })
)
vi.mock(
  '../../../../../app/src/Features/Authentication/AuthenticationController.mjs',
  () => ({
    default: {
      requireLogin: () => (req, res, next) =>
        mocks.state.userId ? next() : res.sendStatus(401),
    },
  })
)
const { default: Module } = await import('../../../index.mjs')

async function get(path) {
  const app = express()
  Module.router.apply(app)
  const server = app.listen(0, '127.0.0.1')
  await new Promise(resolve => server.once('listening', resolve))
  try {
    const res = await fetch(`http://127.0.0.1:${server.address().port}${path}`)
    return { status: res.status, headers: res.headers, text: await res.text() }
  } finally {
    server.close()
  }
}

const WORKER = '/python-runner/worker.js?host=latex.example.com:8080'
const JEDI_WORKER = '/python-runner/jedi-worker.js?host=latex.example.com:8080'

describe('python-runner', () => {
  beforeEach(() => {
    mocks.settings.enablePythonRunner = true
    mocks.state.override = undefined
    mocks.state.userId = 'user-1'
  })

  it('turns on the split test upstream checks', () => {
    expect(mocks.settings.splitTestOverrides).toEqual({
      'overleaf-code': 'enabled',
    })
  })

  it('is on for every account', async () => {
    const access = await get('/python-runner/access')
    expect(JSON.parse(access.text)).toEqual({ allowed: true })
    const worker = await get(WORKER)
    expect(worker.status).toBe(200)
    expect(worker.headers.get('content-type')).toMatch(/javascript/)
    expect(worker.text).toContain('loadPyodide')
  })

  it.each([WORKER, JEDI_WORKER])(
    'removes same-origin APIs before Python starts (%s)',
    async path => {
      const worker = await get(path)
      const self = Object.assign(Object.create({ indexedDB: {}, caches: {} }), {
        location: { origin: 'https://latex.example.com' },
        navigator: Object.create({
          locks: {},
          storage: {},
          storageBuckets: {},
        }),
        BroadcastChannel: class {},
        addEventListener() {},
        postMessage() {},
      })
      // Stop the Jedi worker's own start before it loads Pyodide
      const fetch = () => Promise.resolve()
      runInNewContext(worker.text, { self, URL, fetch })
      for (const key of ['BroadcastChannel', 'indexedDB', 'caches']) {
        expect(key in self).toBe(false)
      }
      for (const key of ['locks', 'storage', 'storageBuckets']) {
        expect(key in self.navigator).toBe(false)
      }
    }
  )

  it.each([WORKER, JEDI_WORKER])(
    'refuses to start where the worker policy is not enforced (%s)',
    async path => {
      const worker = await get(path)
      const self = {
        location: { origin: 'https://latex.example.com' },
        addEventListener() {},
        postMessage() {},
      }
      const checkPolicy = fetch =>
        runInNewContext(`${worker.text}\ncheckPolicy()`, { self, URL, fetch })
      // promises and errors of another realm, which .rejects does not know
      const error = await checkPolicy(() => Promise.resolve()).catch(err => err)
      expect(error.message).toContain('does not isolate')
      expect(
        await checkPolicy(() => Promise.reject(new TypeError('Failed to fetch')))
      ).toBe(undefined)
    }
  )

  it('flushes a burst without waiting for the next print or the end of the run', async () => {
    const worker = await get(WORKER)
    const postMessage = vi.fn()
    const self = {
      location: { origin: 'https://latex.example.com' },
      addEventListener() {},
      postMessage,
    }
    vi.useFakeTimers()
    try {
      const output = runInNewContext(`${worker.text}\ncreateOutput()`, {
        self, URL, performance, setTimeout, clearTimeout,
      })
      for (let i = 0; i < 250; i++) output.print('stdout', String(i))
      vi.advanceTimersByTime(100)
      const { lines } = postMessage.mock.lastCall[0]
      expect(lines).toHaveLength(100)
      expect(lines[0].text).toBe('150')
      expect(lines.at(-1).text).toBe('249')
      output.flush()
      vi.advanceTimersByTime(100)
      expect(postMessage).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('limits the worker to the Pyodide files', async () => {
    const { headers } = await get(WORKER)
    const pyodide = 'latex.example.com:8080/js/libs/pyodide/'
    expect(headers.get('content-security-policy').split('; ')).toEqual([
      "default-src 'none'",
      "worker-src 'none'",
      `script-src 'unsafe-eval' 'wasm-unsafe-eval' ${pyodide}`,
      `connect-src ${pyodide}`,
    ])
  })

  it.each([
    '',
    '?host=',
    '?host=*',
    '?host=a.com%20*',
    '?host=a.com;',
    '?host=a.com/x',
    '?host=a&host=b',
  ])('refuses a host that could widen the policy: %s', async query => {
    expect((await get(`/python-runner/worker.js${query}`)).status).toBe(400)
  })

  it('can be switched off for one account', async () => {
    mocks.state.override = false
    const access = await get('/python-runner/access')
    expect(JSON.parse(access.text)).toEqual({ allowed: false })
    const worker = await get(WORKER)
    expect(worker.status).toBe(403)
    expect(JSON.parse(worker.text).code).toBe('python_runner_unavailable')
  })

  it('requires an account', async () => {
    mocks.state.userId = null
    expect((await get(WORKER)).status).toBe(401)
    expect((await get(JEDI_WORKER)).status).toBe(401)
  })

  it('serves the Jedi worker with the same limits and access', async () => {
    const worker = await get(WORKER)
    const jedi = await get(JEDI_WORKER)
    expect(jedi.status).toBe(200)
    expect(jedi.text).toContain('import jedi')
    expect(jedi.headers.get('content-security-policy')).toBe(
      worker.headers.get('content-security-policy')
    )
    mocks.state.override = false
    expect((await get(JEDI_WORKER)).status).toBe(403)
  })

  it('registers nothing when it is off', () => {
    mocks.settings.enablePythonRunner = false
    const router = { get: vi.fn() }
    Module.router.apply(router)
    expect(router.get).not.toHaveBeenCalled()
  })
})
