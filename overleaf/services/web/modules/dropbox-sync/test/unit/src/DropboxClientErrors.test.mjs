import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import DropboxClient, {
  walkErrorTags,
  DropboxApiError,
  DropboxMissingScopeError,
  DropboxForbiddenError,
  DropboxReconnectRequiredError,
  DropboxCursorResetError,
  DropboxUploadConflictError,
  DropboxContentHashMismatchError,
  DropboxUploadSessionLostError,
  DropboxRateLimitedError,
} from '../../../app/src/DropboxClient.mjs'
import { contentHashOfBuffer } from '../../../app/src/DropboxContentHash.mjs'

const MiB = 1024 * 1024

function json(status, body, headers = {}) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } })
}

function fakeClient(responses, sleeps = []) {
  const calls = []
  const client = new DropboxClient({
    apiBase: 'https://api.test',
    contentBase: 'https://content.test',
    getAccessToken: async () => 'tok',
    refreshAccessToken: async () => 'tok2',
    fetch: async (url, init) => {
      calls.push({ url, init })
      if (init.body && typeof init.body.getReader === 'function') await new Response(init.body).arrayBuffer()
      const next = responses.shift()
      if (!next) throw new Error('unexpected request ' + url)
      return typeof next === 'function' ? next() : next
    },
    sleep: async ms => sleeps.push(ms),
    now: () => Date.parse('2026-01-01T00:00:00Z'),
  })
  return { client, calls, sleeps }
}

// Returns the rejection so the assertion can use plain vitest matchers
async function rejectionOf(promise) {
  try {
    await promise
  } catch (err) {
    return err
  }
  throw new Error('expected the promise to reject')
}

describe('walkErrorTags', function () {
  it('follows nested unions by .tag, including the UploadWriteFailed wrapper', function () {
    expect(walkErrorTags({ '.tag': 'reset' }).tags).to.deep.equal(['reset'])
    expect(
      walkErrorTags({ '.tag': 'path', path: { reason: { '.tag': 'conflict', conflict: { '.tag': 'file' } }, upload_session_id: 'x' } }).tags
    ).to.deep.equal(['path', 'conflict', 'file'])
    expect(
      walkErrorTags({ '.tag': 'lookup_failed', lookup_failed: { '.tag': 'incorrect_offset', incorrect_offset: { correct_offset: 5 } } }).tags
    ).to.deep.equal(['lookup_failed', 'incorrect_offset'])
  })
})

describe('DropboxClient structured errors', function () {
  it('maps list_folder/continue reset by tag, not by summary text', async function () {
    const { client } = fakeClient([json(409, { error_summary: 'something', error: { '.tag': 'reset' } })])
    expect(await rejectionOf(client.listFolderContinue('c'))).toBeInstanceOf(DropboxCursorResetError)
  })

  it('does not treat a summary starting with reset as a reset when the tag differs', async function () {
    const { client } = fakeClient([json(409, { error_summary: 'reset/x', error: { '.tag': 'path', path: { '.tag': 'not_found' } } })])
    const err = await rejectionOf(client.listFolderContinue('c'))
    expect(err).toBeInstanceOf(DropboxApiError)
    expect(err.tags).to.deep.equal(['path', 'not_found'])
  })

  it('maps 401 invalid_access_token (user revoked the app) to reconnect_required without refreshing', async function () {
    const { client } = fakeClient([json(401, { error_summary: 'invalid_access_token/..', error: { '.tag': 'invalid_access_token' } })])
    expect(await rejectionOf(client.getCurrentAccount())).toBeInstanceOf(DropboxReconnectRequiredError)
  })

  it('keeps 403 missing_scope distinct from a reconnect', async function () {
    const { client } = fakeClient([
      json(403, { error_summary: 'missing_scope/..', error: { '.tag': 'missing_scope', required_scope: 'files.content.write' } }),
    ])
    const err = await rejectionOf(client.getCurrentAccount())
    expect(err).toBeInstanceOf(DropboxMissingScopeError)
    expect(err.requiredScope).to.equal('files.content.write')
    expect(err.code).to.equal('missing_scope')
  })

  it('keeps other 403 responses as forbidden, not reconnect', async function () {
    const { client } = fakeClient([json(403, { error_summary: 'access_denied/..', error: { '.tag': 'access_denied' } })])
    expect(await rejectionOf(client.getCurrentAccount())).toBeInstanceOf(DropboxForbiddenError)
  })

  it('retries too_many_write_operations with Retry-After 0 and then succeeds', async function () {
    const sleeps = []
    const { client } = fakeClient(
      [
        json(409, { error_summary: 'too_many_write_operations/..', error: { '.tag': 'too_many_write_operations' } }, { 'retry-after': '0' }),
        json(200, { account_id: 'a' }),
      ],
      sleeps
    )
    expect(await client.getCurrentAccount()).to.deep.equal({ account_id: 'a' })
    expect(sleeps).to.deep.equal([0])
  })

  it('reads retry_after from a RateLimitError body when the header is absent', async function () {
    const sleeps = []
    const { client } = fakeClient(
      [json(429, { error: { reason: { '.tag': 'too_many_requests' }, retry_after: 3 } }), json(200, { account_id: 'a' })],
      sleeps
    )
    await client.getCurrentAccount()
    expect(sleeps).to.deep.equal([3000])
  })

  it('stops with rate_limited when the wait is long', async function () {
    const { client } = fakeClient([new Response('{}', { status: 429, headers: { 'retry-after': '600' } })])
    expect(await rejectionOf(client.getCurrentAccount())).toBeInstanceOf(DropboxRateLimitedError)
  })
})

describe('DropboxClient upload hashes and conflicts', function () {
  let dir
  beforeEach(function () {
    dir = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'dbx-err-'))
  })
  afterEach(function () {
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('sends content_hash with a single upload and uses strict update mode', async function () {
    const local = path.join(dir, 'a.tex')
    const content = Buffer.from('abc')
    fs.writeFileSync(local, content)
    const { client, calls } = fakeClient([json(200, { content_hash: contentHashOfBuffer(content) })])
    await client.uploadFile({ localPath: local, path: '/a.tex', mode: { update: 'rev1' } })
    const arg = JSON.parse(calls[0].init.headers['Dropbox-API-Arg'])
    expect(arg.content_hash).to.equal(contentHashOfBuffer(content))
    expect(arg.mode).to.deep.equal({ '.tag': 'update', update: 'rev1' })
    expect(arg.strict_conflict).to.equal(true)
    expect(arg.autorename).to.equal(false)
  })

  it('maps a nested path/conflict on upload to DropboxUploadConflictError', async function () {
    const local = path.join(dir, 'b.tex')
    fs.writeFileSync(local, 'x')
    const body = { error_summary: 'path/...', error: { '.tag': 'path', path: { reason: { '.tag': 'conflict', conflict: { '.tag': 'file' } }, upload_session_id: 's' } } }
    const { client } = fakeClient([json(409, body)])
    expect(await rejectionOf(client.uploadFile({ localPath: local, path: '/b.tex', mode: 'add' }))).toBeInstanceOf(DropboxUploadConflictError)
  })

  it('treats content_hash_mismatch from Dropbox as a retryable corrupt transfer', async function () {
    const local = path.join(dir, 'c.tex')
    fs.writeFileSync(local, 'x')
    const { client } = fakeClient([json(400, { error_summary: 'content_hash_mismatch/..', error: { '.tag': 'content_hash_mismatch' } })])
    const err = await rejectionOf(client.uploadFile({ localPath: local, path: '/c.tex', mode: 'add' }))
    expect(err).toBeInstanceOf(DropboxContentHashMismatchError)
    expect(err.retryable).to.equal(true)
  })

  it('sends content_hash on each session call and finishes with the commit', async function () {
    const local = path.join(dir, 'big.bin')
    const data = crypto.randomBytes(20 * MiB)
    fs.writeFileSync(local, data)
    const { client, calls } = fakeClient([
      json(200, { session_id: 's1' }),
      new Response(null, { status: 200 }),
      json(200, { content_hash: contentHashOfBuffer(data) }),
    ])
    await client._uploadSession(local, data.length, { path: '/big.bin', mode: { '.tag': 'add' }, autorename: false, strict_conflict: true })
    const args = calls.map(c => JSON.parse(c.init.headers['Dropbox-API-Arg']))
    expect(args[0].content_hash).to.equal(contentHashOfBuffer(data.subarray(0, 8 * MiB)))
    expect(args[1].cursor).to.deep.equal({ session_id: 's1', offset: 8 * MiB })
    expect(args[1].content_hash).to.equal(contentHashOfBuffer(data.subarray(8 * MiB, 16 * MiB)))
    expect(args[2].cursor.offset).to.equal(16 * MiB)
    expect(args[2].commit.strict_conflict).to.equal(true)
    expect(args[2].content_hash).to.equal(contentHashOfBuffer(data.subarray(16 * MiB)))
  })

  it('resumes from correct_offset when Dropbox is already ahead, without rewinding', async function () {
    const local = path.join(dir, 'resume.bin')
    const data = crypto.randomBytes(20 * MiB)
    fs.writeFileSync(local, data)
    const incorrect = () =>
      json(409, { error_summary: 'incorrect_offset/..', error: { '.tag': 'incorrect_offset', incorrect_offset: { correct_offset: 12 * MiB } } })
    const { client, calls } = fakeClient([
      json(200, { session_id: 's2' }),
      incorrect(), // append at 8 MiB, server already has 12 MiB
      json(200, { content_hash: contentHashOfBuffer(data) }), // finish from 12 MiB
    ])
    await client._uploadSession(local, data.length, { path: '/resume.bin', mode: { '.tag': 'add' }, autorename: false })
    const cursors = calls.map(c => JSON.parse(c.init.headers['Dropbox-API-Arg']).cursor).filter(Boolean)
    expect(cursors.map(c => c.offset)).to.deep.equal([8 * MiB, 12 * MiB])
  })

  it('reports a lost upload session so the caller can start again', async function () {
    const local = path.join(dir, 'lost.bin')
    fs.writeFileSync(local, crypto.randomBytes(20 * MiB))
    const { client } = fakeClient([
      json(200, { session_id: 's3' }),
      new Response(null, { status: 200 }),
      json(409, { error_summary: 'lookup_failed/not_found', error: { '.tag': 'lookup_failed', lookup_failed: { '.tag': 'not_found' } } }),
    ])
    const err = await rejectionOf(client._uploadSession(local, 20 * MiB, { path: '/lost.bin', mode: { '.tag': 'add' }, autorename: false }))
    expect(err).toBeInstanceOf(DropboxUploadSessionLostError)
  })

  it('downloads by rev: and id: paths, the rev argument is not used', async function () {
    const dest = path.join(dir, 'd.tex')
    const content = Buffer.from('x')
    const { client, calls } = fakeClient([
      new Response(content, { status: 200, headers: { 'dropbox-api-result': JSON.stringify({ content_hash: contentHashOfBuffer(content) }) } }),
    ])
    await client.downloadToFile({ rev: 'r7' }, dest)
    expect(JSON.parse(calls[0].init.headers['Dropbox-API-Arg']).path).to.equal('rev:r7')
  })
})
