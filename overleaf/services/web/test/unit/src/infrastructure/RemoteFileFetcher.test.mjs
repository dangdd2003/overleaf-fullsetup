import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { describe, it, expect, vi, beforeEach } from 'vitest'

async function rejection(promise) {
  try {
    await promise
  } catch (err) {
    return err
  }
  throw new Error('expected a rejection')
}

describe('RemoteFileFetcher', function () {
  let RemoteFileFetcher, lookup

  beforeEach(async function () {
    vi.resetModules()
    lookup = vi.fn()
    vi.doMock('node:dns/promises', () => ({
      default: { lookup },
      __esModule: true,
    }))
    vi.doMock('@overleaf/settings', () => ({
      default: { maxUploadSize: 1024 * 1024 },
      __esModule: true,
    }))
    ;({ default: RemoteFileFetcher } =
      await import('../../../../app/src/infrastructure/RemoteFileFetcher.mjs'))
  })

  describe('isBlockedAddress', function () {
    for (const address of [
      '127.0.0.1',
      '10.1.2.3',
      '172.20.0.5',
      '192.168.1.1',
      '169.254.169.254',
      '100.64.0.1',
      '0.0.0.0',
    ]) {
      it(`blocks ${address}`, function () {
        expect(RemoteFileFetcher.isBlockedAddress(address, 4)).to.equal(true)
      })
    }

    for (const address of [
      '::1',
      '::',
      '::7f00:1',
      '::ffff:0:127.0.0.1',
      '2001::1',
      '3fff::1',
      'fec0::1',
      'fd00::1',
      'fe80::1',
      '::ffff:127.0.0.1',
    ]) {
      it(`blocks ${address}`, function () {
        expect(RemoteFileFetcher.isBlockedAddress(address, 6)).to.equal(true)
      })
    }

    it('allows public addresses', function () {
      expect(RemoteFileFetcher.isBlockedAddress('93.184.216.34', 4)).to.equal(
        false
      )
      expect(
        RemoteFileFetcher.isBlockedAddress('2606:4700:4700::1111', 6)
      ).to.equal(false)
    })
  })

  async function read(url, remaining = 1024 * 1024) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'import-fetch-'))
    try {
      const target = path.join(dir, 'file')
      await RemoteFileFetcher.fetchToFile(
        url,
        target,
        { remaining },
        new AbortController().signal
      )
      return await fs.readFile(target)
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
  }

  describe('fetchToFile', function () {
    it('decodes base64 data urls without a network request', async function () {
      const content = '\\documentclass{article}'
      const url = `data:application/x-tex;base64,${Buffer.from(content).toString('base64')}`
      const buffer = await read(url)
      expect(buffer.toString()).to.equal(content)
      expect(lookup).not.toHaveBeenCalled()
    })

    it('decodes plain data urls', async function () {
      const buffer = await read('data:,hello%20world')
      expect(buffer.toString()).to.equal('hello world')
    })

    it('replaces lone surrogates instead of failing', async function () {
      const buffer = await read('data:,a\ud800b')
      expect(buffer.toString()).toBe('a\ufffdb')
    })

    it('preserves arbitrary percent-encoded bytes in data URLs', async () => {
      const bytes = await read('data:application/octet-stream,%FF%00%2B')
      expect([...bytes]).toEqual([255, 0, 43])
    })

    it('rejects invalid base64', async function () {
      expect(await rejection(read('data:;base64,@@@'))).toMatchObject({
        key: 'invalid_data_url',
      })
    })

    it('rejects data urls over the upload limit', async function () {
      const big = Buffer.alloc(1024 * 1024 + 1).toString('base64')
      expect(await rejection(read(`data:;base64,${big}`))).toMatchObject({
        key: 'too_large',
        vars: { size: 1 },
      })
    })

    it('rejects other protocols', async function () {
      expect(await rejection(read('file:///etc/passwd'))).toMatchObject({
        key: 'invalid_url',
      })
      expect(await rejection(read('ftp://example.com/a.tex'))).toMatchObject({
        key: 'invalid_url',
      })
    })

    it('refuses hosts that resolve to a private address', async function () {
      lookup.mockResolvedValue([{ address: '10.0.0.5', family: 4 }])
      expect(
        await rejection(read('https://internal.example/a.tex'))
      ).toMatchObject({ key: 'blocked_url' })
    })

    it('refuses a host when any of its addresses is private', async function () {
      lookup.mockResolvedValue([
        { address: '93.184.216.34', family: 4 },
        { address: '127.0.0.1', family: 4 },
      ])
      expect(
        await rejection(read('https://mixed.example/a.tex'))
      ).toMatchObject({ key: 'blocked_url' })
    })

    it('refuses IP literals in private ranges', async function () {
      lookup.mockImplementation(async host => [
        { address: host, family: host.includes(':') ? 6 : 4 },
      ])
      expect(await rejection(read('http://127.0.0.1:3000/'))).toMatchObject({
        key: 'blocked_url',
      })
      expect(await rejection(read('http://[::1]/'))).toMatchObject({
        key: 'blocked_url',
      })
    })
  })
})
