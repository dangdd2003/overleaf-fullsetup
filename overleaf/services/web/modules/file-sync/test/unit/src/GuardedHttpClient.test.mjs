import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest'
import { execFile, execFileSync } from 'node:child_process'
import fs from 'node:fs'
import https from 'node:https'
import os from 'node:os'
import path from 'node:path'
import tls from 'node:tls'
import zlib from 'node:zlib'
import { promisify } from 'node:util'
import { Readable } from 'node:stream'
import logger from '@overleaf/logger'
import {
  createGuardedHttpClient,
  createHostLimiter,
  gitRemoteConfig,
} from '../../../app/src/GuardedHttpClient.mjs'

const execFileAsync = promisify(execFile)

const HOST = 'files.example.org'
const PUBLIC = '93.184.216.34'

let tmpDir
let certPem
let server
let serverPort
let hits
const openSockets = new Set()

function startServer(key, cert) {
  hits = { connections: 0, inFlight: 0, maxInFlight: 0, target: 0 }
  const srv = https.createServer({ key, cert }, (req, res) => {
    hits.inFlight += 1
    hits.maxInFlight = Math.max(hits.maxInFlight, hits.inFlight)
    res.on('close', () => {
      hits.inFlight -= 1
    })
    const url = new URL(req.url, 'https://localhost')
    const route = url.pathname
    if (route === '/ok') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      return res.end('{"ok":true}')
    }
    if (route === '/echo') {
      let received = 0
      req.on('data', chunk => {
        received += chunk.length
      })
      req.on('end', () => {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ received }))
      })
      return
    }
    if (route === '/redirect') {
      res.writeHead(302, { Location: '/target' })
      return res.end()
    }
    if (route === '/target') {
      hits.target += 1
      return res.end('target')
    }
    if (route === '/fail') {
      res.writeHead(401)
      return res.end('no')
    }
    if (route === '/big') {
      res.writeHead(200)
      return res.end(Buffer.alloc(2 * 1024 * 1024, 97))
    }
    if (route === '/bomb') {
      res.writeHead(200, { 'Content-Encoding': 'gzip' })
      return res.end(zlib.gzipSync(Buffer.alloc(4 * 1024 * 1024)))
    }
    if (route === '/stacked') {
      res.writeHead(200, { 'Content-Encoding': 'gzip, gzip' })
      return res.end(zlib.gzipSync(zlib.gzipSync('x')))
    }
    if (route === '/zstd') {
      res.writeHead(200, { 'Content-Encoding': 'zstd' })
      return res.end('x')
    }
    if (route === '/download') {
      res.writeHead(200)
      return res.end(Buffer.alloc(1024, 98))
    }
    if (route.startsWith('/endless')) {
      const status = route === '/endless-redirect' ? 302 : 500
      if (status === 302) res.setHeader('Location', '/target')
      if (route === '/endless-zstd') res.setHeader('Content-Encoding', 'zstd')
      res.writeHead(route === '/endless-zstd' ? 200 : status)
      const timer = setInterval(() => res.write('x'.repeat(1024)), 10)
      res.on('close', () => {
        clearInterval(timer)
        hits.endlessClosed = true
      })
      return
    }
    if (route === '/limited') {
      res.writeHead(429, { 'Retry-After': '30' })
      return res.end('{"code":"rate_limited"}')
    }
    if (route === '/big-error') {
      res.writeHead(500)
      return res.end(Buffer.alloc(1024 * 1024, 101))
    }
    if (route === '/slow-reply') {
      req.resume()
      req.on('end', () => setTimeout(() => res.end('late'), 400))
      return
    }
    if (route === '/git/info/refs') {
      res.setHeader('content-type', 'application/x-git-upload-pack-advertisement')
      const line = s => (s.length + 4).toString(16).padStart(4, '0') + s
      return res.end(
        line('# service=git-upload-pack\n') +
          '0000' +
          line('1111111111111111111111111111111111111111 refs/heads/main\0 agent=t\n') +
          '0000'
      )
    }
    if (route === '/git/redirect/info/refs') {
      hits.gitRedirectTarget = false
      res.writeHead(302, { Location: '/git/target/info/refs' })
      return res.end()
    }
    if (route === '/git/target/info/refs') {
      hits.gitRedirectTarget = true
      return res.end('')
    }
    if (route === '/stall') {
      res.writeHead(200)
      res.write('x')
      openSockets.add(res)
      res.on('close', () => openSockets.delete(res))
      return
    }
    if (route === '/drip') {
      res.writeHead(200)
      const timer = setInterval(() => res.write('.'), 50)
      res.on('close', () => clearInterval(timer))
      return
    }
    if (route === '/slow') {
      setTimeout(() => res.end('done'), 300)
      return
    }
    res.writeHead(404)
    res.end()
  })
  srv.on('connection', () => {
    hits.connections += 1
  })
  return new Promise(resolve => {
    srv.listen(0, '127.0.0.1', () => resolve(srv))
  })
}

beforeAll(async () => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'file-sync-test-'))
  const key = path.join(tmpDir, 'key.pem')
  const cert = path.join(tmpDir, 'cert.pem')
  execFileSync('openssl', [
    'req',
    '-x509',
    '-newkey',
    'ec',
    '-pkeyopt',
    'ec_paramgen_curve:prime256v1',
    '-nodes',
    '-keyout',
    key,
    '-out',
    cert,
    '-days',
    '2',
    '-subj',
    `/CN=${HOST}`,
    '-addext',
    `subjectAltName=DNS:${HOST}`,
  ])
  certPem = fs.readFileSync(cert)
  server = await startServer(fs.readFileSync(key), certPem)
  serverPort = server.address().port
})

afterEach(() => {
  for (const res of openSockets) res.destroy()
  openSockets.clear()
})

afterAll(async () => {
  server.closeAllConnections()
  await new Promise(resolve => server.close(resolve))
  fs.rmSync(tmpDir, { recursive: true, force: true })
})

// Test-only wiring. The answers come from the injected lookup, and the TCP
// socket goes to the local test server, which has a certificate for HOST.
function makeClient({ answers, ...overrides } = {}) {
  const lookups = []
  const dialled = []
  const lookupFn = (name, options, cb) => {
    lookups.push(name)
    const list = answers ? answers(name) : [{ address: PUBLIC, family: 4 }]
    cb(null, list)
  }
  const client = createGuardedHttpClient({
    lookupFn,
    settings: {},
    ownAddresses: new Set(),
    ca: certPem,
    connect: options => {
      dialled.push(options.vettedAddress)
      return tls.connect({ ...options, host: '127.0.0.1', port: serverPort })
    },
    ...overrides,
  })
  return { client, lookups, dialled }
}

function codeOf(promise) {
  return promise.then(
    () => null,
    err => err.code
  )
}

describe('GuardedHttpClient request', () => {
  it('asks for TLS 1.2 or later', async () => {
    let minVersion
    const { client } = makeClient({
      connect: options => {
        minVersion = options.minVersion
        return tls.connect({ ...options, host: '127.0.0.1', port: serverPort })
      },
    })
    await client.request(`https://${HOST}/ok`)
    expect(minVersion).toBe('TLSv1.2')
  })

  it('returns the body and dials the vetted address with one lookup', async () => {
    const { client, lookups, dialled } = makeClient()
    const res = await client.request(`https://${HOST}:8443/ok`)
    expect(res.status).toBe(200)
    expect(res.body.toString()).toBe('{"ok":true}')
    expect(dialled).toEqual([PUBLIC])
    expect(lookups.filter(name => name === HOST)).toHaveLength(1)
  })

  it('checks again on every request, so an answer that turns private is refused', async () => {
    let call = 0
    const { client, dialled } = makeClient({
      answers: () => {
        call += 1
        return [{ address: call === 1 ? PUBLIC : '192.168.7.7', family: 4 }]
      },
    })
    expect((await client.request(`https://${HOST}/ok`)).status).toBe(200)
    expect(await codeOf(client.request(`https://${HOST}/ok`))).toBe(
      'blocked_address'
    )
    expect(dialled).toHaveLength(1)
  })

  it('refuses a name when any answer is private', async () => {
    const { client, dialled } = makeClient({
      answers: () => [
        { address: PUBLIC, family: 4 },
        { address: '10.9.8.7', family: 4 },
      ],
    })
    expect(await codeOf(client.request(`https://${HOST}/ok`))).toBe(
      'blocked_address'
    )
    expect(dialled).toHaveLength(0)
  })

  it.each([
    'https://10.0.0.1:8443/ok',
    'https://127.0.0.1/ok',
    'https://0x7f000001:8443/ok',
    'https://2130706433/ok',
    'https://[::ffff:127.0.0.1]/ok',
    'https://[::1]/ok',
  ])('refuses the IP literal %s before any lookup', async url => {
    const { client, lookups, dialled } = makeClient()
    expect(await codeOf(client.request(url))).toBe('blocked_address')
    expect(lookups).toHaveLength(0)
    expect(dialled).toHaveLength(0)
  })

  it('refuses an internal service name even when it resolves publicly', async () => {
    const { client, dialled } = makeClient({
      settings: { apis: { docstore: { url: 'https://docstore.example.net:8443' } } },
      answers: () => [{ address: PUBLIC, family: 4 }],
    })
    // Both names answer with the address that the internal service uses.
    expect(await codeOf(client.request(`https://${HOST}/ok`))).toBe(
      'blocked_address'
    )
    expect(dialled).toHaveLength(0)
  })

  it('refuses this host own interface addresses', async () => {
    const { client, dialled } = makeClient({
      ownAddresses: new Set([PUBLIC]),
    })
    expect(await codeOf(client.request(`https://${HOST}/ok`))).toBe(
      'blocked_address'
    )
    expect(dialled).toHaveLength(0)
  })

  it.each([
    [`http://${HOST}/ok`, 'invalid_url'],
    [`https://${HOST}:8080/ok`, 'invalid_url'],
    [`https://user:pw@${HOST}/ok`, 'invalid_url'],
    ['https://localhost:8443/ok', 'invalid_url'],
    ['https://files/ok', 'invalid_url'],
  ])('refuses %s as %s', async (url, code) => {
    const { client, lookups } = makeClient()
    expect(await codeOf(client.request(url))).toBe(code)
    expect(lookups).toHaveLength(0)
  })

  it('rejects a certificate that is not trusted, so verification cannot be switched off', async () => {
    const { client } = makeClient({ ca: undefined })
    expect(await codeOf(client.request(`https://${HOST}/ok`))).toBe('tls_error')
  })

  it('never follows a redirect and reports redirect_refused', async () => {
    const { client } = makeClient()
    expect(await codeOf(client.request(`https://${HOST}/redirect`))).toBe(
      'redirect_refused'
    )
    expect(hits.target).toBe(0)
  })

  it('reports an HTTP error status on the error object', async () => {
    const { client } = makeClient()
    const err = await client.request(`https://${HOST}/fail`).catch(e => e)
    expect(err.code).toBe('http_error')
    expect(err.status).toBe(401)
  })

  it('fails with response_too_large instead of truncating', async () => {
    const { client } = makeClient()
    expect(
      await codeOf(
        client.request(`https://${HOST}/big`, { maxBytes: 1024 * 1024 })
      )
    ).toBe('response_too_large')
  })

  it('applies the size cap after decompression', async () => {
    const { client } = makeClient()
    expect(
      await codeOf(
        client.request(`https://${HOST}/bomb`, { maxBytes: 1024 * 1024 })
      )
    ).toBe('response_too_large')
  })

  it('refuses stacked encodings', async () => {
    const { client } = makeClient()
    expect(await codeOf(client.request(`https://${HOST}/stacked`))).toBe(
      'unsupported_encoding'
    )
  })

  it('refuses an encoding it cannot decode', async () => {
    const { client } = makeClient()
    expect(await codeOf(client.request(`https://${HOST}/zstd`))).toBe(
      'unsupported_encoding'
    )
  })

  it('times out when the body stalls', async () => {
    const { client } = makeClient()
    expect(
      await codeOf(
        client.request(`https://${HOST}/stall`, {
          idleTimeoutMs: 200,
          timeoutMs: 5000,
        })
      )
    ).toBe('timeout')
  })

  it('enforces a wall-clock deadline across a slow body', async () => {
    const { client } = makeClient()
    expect(
      await codeOf(
        client.request(`https://${HOST}/drip`, {
          timeoutMs: 300,
          idleTimeoutMs: 5000,
        })
      )
    ).toBe('timeout')
  })

  it('cancels on the caller abort signal', async () => {
    const { client } = makeClient()
    const controller = new AbortController()
    const pending = client.request(`https://${HOST}/stall`, {
      signal: controller.signal,
      idleTimeoutMs: 5000,
      timeoutMs: 5000,
    })
    setTimeout(() => controller.abort(), 100)
    expect(await codeOf(pending)).toBe('aborted')
  })

  it('does not reuse a connection across requests', async () => {
    const { client } = makeClient()
    const before = hits.connections
    await client.request(`https://${HOST}/ok`)
    await client.request(`https://${HOST}/ok`)
    expect(hits.connections - before).toBe(2)
  })

  it('queues callers past the per-host limit and honours abort while queued', async () => {
    const { client } = makeClient({ maxConcurrentPerHost: 1 })
    const first = client.request(`https://${HOST}/slow`)
    const controller = new AbortController()
    const queued = client.request(`https://${HOST}/ok`, {
      signal: controller.signal,
    })
    setTimeout(() => controller.abort(), 50)
    expect(await codeOf(queued)).toBe('aborted')
    expect((await first).status).toBe(200)
    expect(hits.maxInFlight).toBe(1)
  })

  it('never runs more than the per-host limit at once', async () => {
    const { client } = makeClient({ maxConcurrentPerHost: 2 })
    hits.maxInFlight = 0
    await Promise.all([1, 2, 3, 4].map(() => client.request(`https://${HOST}/slow`)))
    expect(hits.maxInFlight).toBeLessThanOrEqual(2)
  })
})

describe('GuardedHttpClient download and upload', () => {
  it('streams the body to a file and leaves no partial file', async () => {
    const { client } = makeClient()
    const filePath = path.join(tmpDir, 'download.bin')
    const res = await client.download(`https://${HOST}/download`, { filePath })
    expect(res.bytes).toBe(1024)
    expect(fs.readFileSync(filePath).equals(Buffer.alloc(1024, 98))).toBe(true)
    expect(fs.existsSync(`${filePath}.partial`)).toBe(false)
  })

  it('removes the partial file when the download exceeds the cap', async () => {
    const { client } = makeClient()
    const filePath = path.join(tmpDir, 'too-big.bin')
    expect(
      await codeOf(
        client.download(`https://${HOST}/big`, { filePath, maxBytes: 1024 })
      )
    ).toBe('response_too_large')
    expect(fs.existsSync(filePath)).toBe(false)
    expect(fs.existsSync(`${filePath}.partial`)).toBe(false)
  })

  it('streams an upload with a known length', async () => {
    const { client } = makeClient()
    const source = Readable.from([Buffer.alloc(50000, 1), Buffer.alloc(50000, 2)])
    const res = await client.upload(`https://${HOST}/echo`, {
      source,
      length: 100000,
    })
    expect(JSON.parse(res.body.toString())).toEqual({ received: 100000 })
  })

  it('fails the upload when the stream does not match the declared length', async () => {
    const { client } = makeClient()
    const source = Readable.from([Buffer.alloc(100, 1)])
    expect(
      await codeOf(client.upload(`https://${HOST}/echo`, { source, length: 10 }))
    ).toBe('upload_length_mismatch')
  })
})

async function waitFor(check, ms) {
  const until = Date.now() + ms
  while (Date.now() < until) {
    if (check()) return true
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  return check()
}

describe('review: unbounded drain', () => {
  it.each(['/endless', '/endless-redirect', '/endless-zstd'])(
    'drops the connection on %s instead of draining it',
    async route => {
      hits.endlessClosed = false
      const { client } = makeClient()
      const start = Date.now()
      const code = await codeOf(
        client.request(`https://${HOST}${route}`, {
          timeoutMs: 5000,
          idleTimeoutMs: 5000,
        })
      )
      expect(['http_error', 'redirect_refused', 'unsupported_encoding']).toContain(
        code
      )
      expect(await waitFor(() => hits.endlessClosed, 1000)).toBe(true)
      expect(Date.now() - start).toBeLessThan(2000)
    }
  )
})

describe('review: error details', () => {
  it('exposes a bounded Retry-After on a 429 and no body by default', async () => {
    const { client } = makeClient()
    const err = await client.request(`https://${HOST}/limited`).catch(e => e)
    expect(err.code).toBe('http_error')
    expect(err.status).toBe(429)
    expect(err.retryAfterMs).toBe(30_000)
    expect(err.body).toBeUndefined()
  })

  it('returns the error body only when the caller asks for it', async () => {
    const { client } = makeClient()
    const err = await client
      .request(`https://${HOST}/limited`, { readErrorBody: true })
      .catch(e => e)
    expect(err.body).toContain('rate_limited')
  })

  it('caps a large error body at 64 KiB and still fails with http_error', async () => {
    const { client } = makeClient()
    const err = await client
      .request(`https://${HOST}/big-error`, { readErrorBody: true, timeoutMs: 5000 })
      .catch(e => e)
    expect(err.code).toBe('http_error')
    expect(err.status).toBe(500)
    expect(Buffer.byteLength(err.body)).toBeLessThanOrEqual(64 * 1024)
  })
})

describe('review: logging', () => {
  it('logs an HTTP status at debug level with no path', async () => {
    const warn = vi.spyOn(logger, 'warn')
    const debug = vi.spyOn(logger, 'debug')
    const { client } = makeClient()
    await client.request(`https://${HOST}/fail?token=secret`).catch(() => {})
    expect(warn).not.toHaveBeenCalled()
    const entry = debug.mock.calls.find(([obj]) => obj?.status === 401)
    expect(entry).toBeDefined()
    expect(entry[0].path).toBeUndefined()
    expect(JSON.stringify(entry)).not.toContain('secret')
    warn.mockRestore()
    debug.mockRestore()
  })

  it('logs a transport failure at warn level with host and code and no path', async () => {
    const warn = vi.spyOn(logger, 'warn')
    const { client } = makeClient({ ca: undefined })
    await client.request(`https://${HOST}/private-name?x=1`).catch(() => {})
    const entry = warn.mock.calls.find(([obj]) => obj?.code === 'tls_error')
    expect(entry[0].host).toBe(HOST)
    expect(entry[0].path).toBeUndefined()
    warn.mockRestore()
  })
})

describe('review: idle timeout for slow server work', () => {
  it('fails an upload whose reply is slower than the idle timeout', async () => {
    const { client } = makeClient()
    const source = Readable.from([Buffer.from('abc')])
    expect(
      await codeOf(
        client.upload(`https://${HOST}/slow-reply`, {
          source,
          length: 3,
          idleTimeoutMs: 100,
          timeoutMs: 5000,
        })
      )
    ).toBe('timeout')
  })

  it('succeeds when the caller raises the idle timeout, still under the deadline', async () => {
    const { client } = makeClient()
    const source = Readable.from([Buffer.from('abc')])
    const res = await client.upload(`https://${HOST}/slow-reply`, {
      source,
      length: 3,
      idleTimeoutMs: 1000,
      timeoutMs: 5000,
    })
    expect(res.body.toString()).toBe('late')
  })
})

describe('review: limiter bookkeeping', () => {
  it('removes a host from the waiting map once its queue is empty', async () => {
    const limiter = createHostLimiter(1)
    const first = await limiter.acquire('a.example.org')
    const second = limiter.acquire('a.example.org')
    expect(limiter.waitingHosts()).toBe(1)
    first()
    const release = await second
    expect(limiter.waitingHosts()).toBe(0)
    release()
  })

  it('removes the host when its only queued caller aborts', async () => {
    const limiter = createHostLimiter(1)
    const first = await limiter.acquire('b.example.org')
    const controller = new AbortController()
    const queued = limiter.acquire('b.example.org', controller.signal)
    controller.abort()
    expect(await codeOf(queued)).toBe('aborted')
    expect(limiter.waitingHosts()).toBe(0)
    first()
  })
})

describe('review: git remote config', () => {
  const lookupOf = ip => (name, options, cb) => cb(null, [{ address: ip, family: 4 }])

  it('pins the vetted address for port 443 and sets the safety flags', async () => {
    const entries = await gitRemoteConfig(`https://${HOST}`, {
      lookupFn: lookupOf(PUBLIC),
      settings: {},
      ownAddresses: new Set(),
    })
    expect(entries).toEqual([
      `http.curloptResolve=${HOST}:443:${PUBLIC}`,
      'http.followRedirects=false',
      'http.sslVerify=true',
      'http.sslVersion=tlsv1.2',
      'protocol.allow=never',
      'protocol.https.allow=always',
      'http.proxy=',
    ])
  })

  it('refuses a name that answers with an internal service address', async () => {
    // The name and the internal service answer the same address: refused.
    const lookupBoth = (name, options, cb) => cb(null, [{ address: PUBLIC, family: 4 }])
    expect(await codeOf(
      gitRemoteConfig(`https://${HOST}`, {
        lookupFn: lookupBoth,
        settings: { apis: { docstore: { url: 'https://docstore.example.net' } } },
        ownAddresses: new Set(),
      })
    )).toBe('blocked_address')
  })

  it('refuses a name that answers with this host own address', async () => {
    expect(await codeOf(
      gitRemoteConfig(`https://${HOST}`, {
        lookupFn: lookupOf(PUBLIC),
        settings: {},
        ownAddresses: new Set([PUBLIC]),
      })
    )).toBe('blocked_address')
  })

  it('refuses the IPv4-mapped form of an own address', async () => {
    expect(await codeOf(
      gitRemoteConfig(`https://[::ffff:${PUBLIC}]`, {
        lookupFn: lookupOf(PUBLIC),
        settings: {},
        ownAddresses: new Set([PUBLIC]),
      })
    )).toBe('blocked_address')
  })

  it('needs no pin for a public IP literal but still runs the same vetting', async () => {
    const entries = await gitRemoteConfig(`https://${PUBLIC}`, {
      lookupFn: () => {
        throw new Error('no lookup for a literal')
      },
      settings: {},
      ownAddresses: new Set(),
    })
    expect(entries.some(e => e.startsWith('http.curloptResolve='))).toBe(false)
    expect(entries).toContain('protocol.https.allow=always')
    expect(await codeOf(
      gitRemoteConfig('https://10.0.0.1', { settings: {}, ownAddresses: new Set() })
    )).toBe('blocked_address')
  })

  it.each([8443, 3000])('refuses port %i before any lookup', async port => {
    const lookupFn = vi.fn()
    expect(await codeOf(
      gitRemoteConfig(`https://${HOST}:${port}`, { lookupFn, settings: {} })
    )).toBe('invalid_url')
    expect(lookupFn).not.toHaveBeenCalled()
  })

  it('refuses a non-https server', async () => {
    expect(await codeOf(
      gitRemoteConfig(`http://${HOST}`, { lookupFn: lookupOf(PUBLIC), settings: {} })
    )).toBe('invalid_url')
  })
})

describe('review: git honours the pinned address and the safety flags', () => {
  let otherCert

  beforeAll(() => {
    const key = path.join(tmpDir, 'other-key.pem')
    otherCert = path.join(tmpDir, 'other-cert.pem')
    execFileSync('openssl', [
      'req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1',
      '-nodes', '-keyout', key, '-out', otherCert, '-days', '2',
      '-subj', '/CN=other.example', '-addext', 'subjectAltName=DNS:other.example',
    ])
  })

  function gitEnv(extra = {}) {
    const env = { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' }
    for (const name of ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'all_proxy']) delete env[name]
    return { ...env, GIT_SSL_CAINFO: path.join(tmpDir, 'cert.pem'), ...extra }
  }

  function lsRemote(url, { pin = null, flags = [], env = {}, caInfo } = {}) {
    const args = [...flags.flatMap(f => ['-c', f])]
    if (pin) args.push('-c', pin)
    args.push('ls-remote', url)
    return execFileAsync('git', args, {
      env: gitEnv({ ...env, ...(caInfo ? { GIT_SSL_CAINFO: caInfo } : {}) }),
      timeout: 20_000,
    }).then(
      r => ({ ok: true, out: r.stdout }),
      e => ({ ok: false, out: `${e.stderr || ''}${e.stdout || ''}` })
    )
  }

  const FLAGS = ['http.followRedirects=false', 'protocol.allow=never', 'protocol.https.allow=always']

  it('lists refs through the pinned address', async () => {
    const r = await lsRemote(`https://${HOST}:${serverPort}/git`, {
      pin: `http.curloptResolve=${HOST}:${serverPort}:127.0.0.1`,
      flags: FLAGS,
    })
    expect(r.ok).toBe(true)
    expect(r.out).toContain('refs/heads/main')
  })

  it('fails without a pin, because the name does not resolve here', async () => {
    const r = await lsRemote(`https://${HOST}:${serverPort}/git`, { flags: FLAGS })
    expect(r.ok).toBe(false)
  })

  it('refuses a certificate that does not match the name', async () => {
    const r = await lsRemote(`https://${HOST}:${serverPort}/git`, {
      pin: `http.curloptResolve=${HOST}:${serverPort}:127.0.0.1`,
      flags: FLAGS,
      caInfo: otherCert,
    })
    expect(r.ok).toBe(false)
  })

  it('does not follow a redirect', async () => {
    hits.gitRedirectTarget = null
    const r = await lsRemote(`https://${HOST}:${serverPort}/git/redirect`, {
      pin: `http.curloptResolve=${HOST}:${serverPort}:127.0.0.1`,
      flags: FLAGS,
    })
    expect(r.ok).toBe(false)
    expect(hits.gitRedirectTarget).not.toBe(true)
  })

  it('an empty http.proxy overrides a proxy variable', async () => {
    const pin = `http.curloptResolve=${HOST}:${serverPort}:127.0.0.1`
    const deadProxy = { HTTPS_PROXY: 'http://127.0.0.1:9', HTTP_PROXY: 'http://127.0.0.1:9' }
    const without = await lsRemote(`https://${HOST}:${serverPort}/git`, {
      pin, flags: FLAGS, env: deadProxy,
    })
    expect(without.ok).toBe(false)
    const withEmpty = await lsRemote(`https://${HOST}:${serverPort}/git`, {
      pin, flags: [...FLAGS, 'http.proxy='], env: deadProxy,
    })
    expect(withEmpty.ok).toBe(true)
    expect(withEmpty.out).toContain('refs/heads/main')
  })
})
