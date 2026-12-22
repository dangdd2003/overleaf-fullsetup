import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import DropboxClient, {
  dropboxApiArg,
  parseRetryAfter,
  DropboxCursorResetError,
  DropboxReconnectRequiredError,
  DropboxRateLimitedError,
  DropboxUploadConflictError,
  DropboxContentHashMismatchError,
  UPLOAD_CHUNK_SIZE,
} from '../../../app/src/DropboxClient.mjs'
import { contentHashOfBuffer } from '../../../app/src/DropboxContentHash.mjs'

// Captures the rejection so the assertion can use plain vitest matchers
async function rejectionOf(promise) {
  try {
    await promise
  } catch (err) {
    return err
  }
  throw new Error('expected the promise to reject')
}


const MiB = 1024 * 1024

function json(status, body, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  })
}

function errorResponse(status, summary, tag, headers = {}) {
  return json(status, { error_summary: summary, error: { '.tag': tag } }, headers)
}

// Returns a fetch stub that answers from a queue and records every request
function fakeFetch(responses) {
  const calls = []
  const fetch = async (url, init) => {
    calls.push({ url, init })
    if (init.body && typeof init.body.getReader === "function") {
      await new Response(init.body).arrayBuffer()
    }
    const next = responses.shift()
    if (!next) throw new Error(`unexpected request to ${url}`)
    return typeof next === 'function' ? next(url, init) : next
  }
  return { fetch, calls }
}

function makeClient({ responses, refreshed = 'fresh-token', sleeps = [], now } = {}) {
  const { fetch, calls } = fakeFetch(responses)
  let refreshCount = 0
  const client = new DropboxClient({
    apiBase: 'https://api.test',
    contentBase: 'https://content.test',
    getAccessToken: async () => 'old-token',
    refreshAccessToken: async () => {
      refreshCount++
      return refreshed
    },
    fetch,
    sleep: async ms => {
      sleeps.push(ms)
    },
    now: now ?? (() => Date.parse('2026-01-01T00:00:00Z')),
  })
  return { client, calls, sleeps, refreshCount: () => refreshCount }
}

describe('dropboxApiArg', function () {
  it('escapes non-ASCII as \\u escapes and round-trips', function () {
    const original = { path: '/Résumé ü 😀/ß.tex' }
    const header = dropboxApiArg(original)
    expect(/^[\x00-\x7f]*$/.test(header)).to.equal(true)
    expect(JSON.parse(header)).to.deep.equal(original)
    expect(header).to.contain('\\u00e9')
  })
})

describe('parseRetryAfter', function () {
  it('reads delta seconds including zero, and HTTP dates', function () {
    expect(parseRetryAfter('0')).to.equal(0)
    expect(parseRetryAfter('7')).to.equal(7)
    expect(parseRetryAfter('garbage')).to.equal(null)
    expect(parseRetryAfter(null)).to.equal(null)
    const date = new Date(Date.parse('2026-01-01T00:00:10Z')).toUTCString()
    expect(parseRetryAfter(date, Date.parse('2026-01-01T00:00:00Z'))).to.equal(10)
  })
})

describe('DropboxClient retries and auth', function () {
  it('honours Retry-After 0 with a bounded retry', async function () {
    const sleeps = []
    const { client, calls } = makeClient({
      sleeps,
      responses: [
        new Response('rate', { status: 429, headers: { 'retry-after': '0' } }),
        json(200, { account_id: 'acct' }),
      ],
    })
    expect(await client.getCurrentAccount()).to.deep.equal({ account_id: 'acct' })
    expect(calls).to.have.length(2)
    expect(sleeps).to.deep.equal([0])
  })

  it('gives up with rate_limited and a retryAt when Retry-After is long', async function () {
    const { client, calls } = makeClient({
      responses: [new Response('x', { status: 429, headers: { 'retry-after': '120' } })],
    })
    const err = await client.getCurrentAccount().catch(e => e)
    expect(err).to.be.instanceOf(DropboxRateLimitedError)
    expect(err.code).to.equal('rate_limited')
    expect(err.retryAt).to.equal('2026-01-01T00:02:00.000Z')
    expect(calls).to.have.length(1)
  })

  it('stops after the bounded number of 429 retries', async function () {
    const responses = Array.from({ length: 10 }, () => new Response('x', { status: 429, headers: { 'retry-after': '0' } }))
    const { client, calls } = makeClient({ responses })
    expect(await rejectionOf(client.getCurrentAccount())).toBeInstanceOf(DropboxRateLimitedError)
    expect(calls.length).to.be.lessThan(10)
  })

  it('refreshes once on expired_access_token and retries', async function () {
    const { client, calls, refreshCount } = makeClient({
      responses: [
        errorResponse(401, 'expired_access_token/..', 'expired_access_token'),
        json(200, { account_id: 'acct' }),
      ],
    })
    await client.getCurrentAccount()
    expect(refreshCount()).to.equal(1)
    expect(calls[1].init.headers.Authorization).to.equal('Bearer fresh-token')
  })

  it('reports reconnect_required when the refreshed token is still rejected', async function () {
    const { client, refreshCount } = makeClient({
      responses: [
        errorResponse(401, 'expired_access_token/..', 'expired_access_token'),
        errorResponse(401, 'expired_access_token/..', 'expired_access_token'),
      ],
    })
    const err = await client.getCurrentAccount().catch(e => e)
    expect(err).to.be.instanceOf(DropboxReconnectRequiredError)
    expect(err.code).to.equal('reconnect_required')
    expect(refreshCount()).to.equal(1)
  })

  it('does not refresh for an invalid token, it asks to reconnect', async function () {
    const { client, refreshCount } = makeClient({
      responses: [errorResponse(401, 'invalid_access_token/..', 'invalid_access_token')],
    })
    expect(await rejectionOf(client.getCurrentAccount())).toBeInstanceOf(DropboxReconnectRequiredError)
    expect(refreshCount()).to.equal(0)
  })
})

describe('DropboxClient listing', function () {
  it('pages through list_folder with has_more and keeps the last cursor', async function () {
    const { client, calls } = makeClient({
      responses: [
        json(200, { entries: [{ path_lower: '/a' }], cursor: 'c1', has_more: true }),
        json(200, { entries: [{ path_lower: '/b' }], cursor: 'c2', has_more: false }),
      ],
    })
    const result = await client.listFolderAll('')
    expect(result.entries.map(e => e.path_lower)).to.deep.equal(['/a', '/b'])
    expect(result.cursor).to.equal('c2')
    expect(calls[1].url).to.equal('https://api.test/2/files/list_folder/continue')
    expect(JSON.parse(calls[1].init.body)).to.deep.equal({ cursor: 'c1' })
  })

  it('surfaces a cursor reset as its own error', async function () {
    const { client } = makeClient({
      responses: [errorResponse(409, 'reset/..', 'reset')],
    })
    expect(await rejectionOf(client.listFolderContinue('old'))).toBeInstanceOf(DropboxCursorResetError)
  })
})

describe('DropboxClient uploads and downloads', function () {
  let dir

  beforeEach(function () {
    dir = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'dbx-client-'))
  })
  afterEach(function () {
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('sends update mode with the rev, no autorename, and strict conflicts', async function () {
    const local = path.join(dir, 'main.tex')
    const content = Buffer.from('\\documentclass{article}')
    fs.writeFileSync(local, content)
    const hash = contentHashOfBuffer(content)
    const { client, calls } = makeClient({
      responses: [json(200, { path_lower: '/p/main.tex', content_hash: hash, rev: 'r2' })],
    })
    const metadata = await client.uploadFile({
      localPath: local,
      path: '/p/main.tex',
      mode: { update: 'r1' },
    })
    expect(metadata.rev).to.equal('r2')
    const arg = JSON.parse(calls[0].init.headers['Dropbox-API-Arg'])
    expect(arg.mode).to.deep.equal({ '.tag': 'update', update: 'r1' })
    expect(arg.autorename).to.equal(false)
    expect(arg.strict_conflict).to.equal(true)
  })

  it('maps a path conflict to DropboxUploadConflictError', async function () {
    const local = path.join(dir, 'a.tex')
    fs.writeFileSync(local, 'x')
    const { client } = makeClient({
      responses: [json(409, { error_summary: 'path/conflict/file/..', error: { '.tag': 'path', path: { reason: { '.tag': 'conflict', conflict: { '.tag': 'file' } }, upload_session_id: 's' } } })],
    })
    expect(await rejectionOf(
      client.uploadFile({ localPath: local, path: '/a.tex', mode: 'add' })
    )).toBeInstanceOf(DropboxUploadConflictError)
  })

  it('rejects an upload whose returned content hash differs from the local bytes', async function () {
    const local = path.join(dir, 'b.tex')
    fs.writeFileSync(local, 'local bytes')
    const { client } = makeClient({
      responses: [json(200, { content_hash: 'not-the-hash' })],
    })
    expect(await rejectionOf(
      client.uploadFile({ localPath: local, path: '/b.tex', mode: 'add' })
    )).toBeInstanceOf(DropboxContentHashMismatchError)
  })

  it('uses an upload session in chunks of 8 MiB with the commit on the last one', async function () {
    const local = path.join(dir, 'big.bin')
    const data = crypto.randomBytes(20 * MiB)
    fs.writeFileSync(local, data)
    const sent = []
    const { client, calls } = makeClient({
      responses: [
        json(200, { session_id: 'sess-1' }),
        new Response(null, { status: 200 }),
        json(200, { path_lower: '/big.bin', content_hash: contentHashOfBuffer(data) }),
      ],
    })
    const originalFetch = client.fetch
    client.fetch = async (url, init) => {
      sent.push(Buffer.from(init.body))
      return originalFetch(url, init)
    }
    const metadata = await client._uploadSession(local, data.length, {
      path: '/big.bin',
      mode: { '.tag': 'add' },
      autorename: false,
    })
    expect(metadata.path_lower).to.equal('/big.bin')
    expect(calls.map(c => c.url.split('/2/files/')[1])).to.deep.equal([
      'upload_session/start',
      'upload_session/append_v2',
      'upload_session/finish',
    ])
    expect(UPLOAD_CHUNK_SIZE % (4 * MiB)).to.equal(0)
    const finishArg = JSON.parse(calls[2].init.headers['Dropbox-API-Arg'])
    expect(finishArg.cursor).to.deep.equal({ session_id: 'sess-1', offset: 16 * MiB })
    expect(finishArg.commit.path).to.equal('/big.bin')
    expect(Buffer.concat(sent).equals(data)).to.equal(true)
  })

  it('downloads to a file and verifies the content hash', async function () {
    const dest = path.join(dir, 'out.tex')
    const content = Buffer.from('downloaded text')
    const { client } = makeClient({
      responses: [
        new Response(content, {
          status: 200,
          headers: {
            'dropbox-api-result': JSON.stringify({ content_hash: contentHashOfBuffer(content), rev: 'r9' }),
          },
        }),
      ],
    })
    const result = await client.downloadToFile({ path: '/out.tex' }, dest)
    expect(fs.readFileSync(dest).equals(content)).to.equal(true)
    expect(result.metadata.rev).to.equal('r9')
  })

  it('removes the download and fails when the hash does not match', async function () {
    const dest = path.join(dir, 'bad.tex')
    const { client } = makeClient({
      responses: [
        new Response(Buffer.from('tampered'), {
          status: 200,
          headers: { 'dropbox-api-result': JSON.stringify({ content_hash: 'deadbeef' }) },
        }),
      ],
    })
    expect(await rejectionOf(client.downloadToFile({ path: '/bad.tex' }, dest))).toBeInstanceOf(
      DropboxContentHashMismatchError
    )
    expect(fs.existsSync(dest)).to.equal(false)
  })
})
