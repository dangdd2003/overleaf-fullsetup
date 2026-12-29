import { vi, expect, describe, beforeEach, afterEach, it } from 'vitest'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import Path from 'node:path'
import { Duplex, Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import tls from 'node:tls'

/** The first thing that a TLS client sends. */
const helloFor = servername =>
  new Promise(resolve => {
    const socket = new Duplex({
      read() {},
      write(chunk, encoding, callback) {
        resolve(chunk)
        callback()
      },
    })
    tls.connect({ socket, servername }).on('error', () => {})
  })

/** A ClientHello of this many bytes. */
const makeHello = (servername, size) => {
  const uint16 = value => Buffer.from([value >> 8, value & 255])
  const name = Buffer.concat([
    Buffer.from([0, 0]),
    uint16(servername.length + 5),
    uint16(servername.length + 3),
    Buffer.from([0]),
    uint16(servername.length),
    Buffer.from(servername),
  ])
  const padding = Buffer.alloc(size - 52 - name.length)
  padding.writeUInt16BE(21, 0)
  padding.writeUInt16BE(padding.length - 4, 2)
  return Buffer.concat([
    Buffer.from([22, 3, 1]),
    uint16(size - 5),
    Buffer.from([1, 0]),
    uint16(size - 9),
    Buffer.from([3, 3]),
    Buffer.alloc(32),
    Buffer.from([0]), // no session id
    uint16(2),
    Buffer.from([19, 1]),
    Buffer.from([1, 0]),
    uint16(name.length + padding.length),
    name,
    padding,
  ])
}

describe('checkServerName', () => {
  const MAX_RECORD_BYTES = 5 + 16 * 1024 + 256
  const HOST = 'packages.typst.org'

  beforeEach(async ctx => {
    vi.doMock('@overleaf/settings', () => ({ default: {} }))
    const { checkServerName } = await import('../../../app/js/TypstProxy.js')
    /** What comes out of it for these chunks. */
    ctx.pass = async chunks => {
      const output = []
      const records = checkServerName().on('data', data => output.push(data))
      await pipeline(Readable.from(chunks), records)
      return Buffer.concat(output)
    }
  })

  const toBytes = buffer => Array.from(buffer, byte => Buffer.from([byte]))

  it('takes the largest record byte by byte, without much work', async ctx => {
    const hello = makeHello(HOST, MAX_RECORD_BYTES)
    const chunks = toBytes(hello)
    const start = process.cpuUsage()
    expect((await ctx.pass(chunks)).equals(hello)).to.equal(true)
    const { user, system } = process.cpuUsage(start)
    expect((user + system) / 1000).to.be.below(1000)
  })

  it('refuses a larger record as soon as its header is there', async ctx => {
    const header = makeHello(HOST, MAX_RECORD_BYTES + 1).subarray(0, 5)
    await expect(ctx.pass(toBytes(header))).to.be.rejectedWith(
      'not a TLS record'
    )
  })

  it('takes several records, however they are cut', async ctx => {
    const hello = makeHello(HOST, 200)
    const data = Buffer.from('\x17\x03\x03\x00\x04data')
    const all = Buffer.concat([hello, data, hello, data])
    for (const chunks of [[all], toBytes(all), [all.subarray(0, 203), all.subarray(203)]]) {
      expect((await ctx.pass(chunks)).equals(all)).to.equal(true)
    }
  })

  it('checks each ClientHello', async ctx => {
    const hello = makeHello(HOST, 200)
    const other = makeHello('example.com', 200)
    for (const chunks of [
      [other],
      [Buffer.concat([hello, other])],
      toBytes(Buffer.concat([hello, other])),
    ]) {
      await expect(ctx.pass(chunks)).to.be.rejectedWith('another server name')
    }
  })
})

describe('TypstProxy', () => {
  beforeEach(async ctx => {
    vi.resetModules()
    ctx.cache = fs.mkdtempSync(Path.join(os.tmpdir(), 'typst-proxy-'))
    vi.doMock('@overleaf/settings', () => ({
      default: { path: { clsiCacheDir: ctx.cache } },
    }))
    ctx.TypstProxy = (await import('../../../app/js/TypstProxy.js')).default

    // the proxy of the server: echoes what the tunnel sends
    ctx.connects = []
    ctx.answer = 'HTTP/1.1 200 OK\r\n\r\n'
    ctx.serverProxy = http.createServer().on('connect', (req, socket) => {
      ctx.connects.push([req.url, req.headers['proxy-authorization']])
      socket.on('error', () => {})
      socket.write(ctx.answer)
      socket.pipe(socket)
    })
    await new Promise(resolve =>
      ctx.serverProxy.listen(0, '127.0.0.1', resolve)
    )
    const { port } = ctx.serverProxy.address()
    vi.stubEnv('HTTPS_PROXY', `http://user:p%40ss@127.0.0.1:${port}`)

    ctx.start = async () => {
      ctx.proxy = ctx.TypstProxy.start()
      await new Promise(resolve => ctx.proxy.once('listening', resolve))
    }
    ctx.socket = Path.join(ctx.cache, 'typst-proxy/proxy.sock')
    /** What comes back, until `until` or the end. */
    ctx.send = (bytes, until) =>
      new Promise(resolve => {
        let reply = Buffer.alloc(0)
        const client = net.connect(ctx.socket, () => client.write(bytes))
        client.on('error', () => {}) // a reset is an end too
        client.on('data', data => {
          reply = Buffer.concat([reply, data])
          if (until && reply.includes(until)) client.destroy()
        })
        client.on('close', () => resolve(reply))
      })
    ctx.hello = await helloFor('packages.typst.org')
    await ctx.start()
  })

  afterEach(ctx => {
    ctx.proxy.close()
    ctx.serverProxy.close()
    fs.rmSync(ctx.cache, { recursive: true })
    vi.unstubAllEnvs()
  })

  it('leads to the packages, through the proxy of the server', async ctx => {
    const data = Buffer.from('\x17\x03\x03\x00\x04data')
    const sent = Buffer.concat([ctx.hello, data])
    expect(await ctx.send(sent, data)).to.deep.equal(sent)
    expect(ctx.connects).to.deep.equal([
      [
        'packages.typst.org:443',
        `Basic ${Buffer.from('user:p@ss').toString('base64')}`,
      ],
    ])
  })

  it('takes a hello that comes in pieces', async ctx => {
    const reply = new Promise(resolve => {
      const client = net.connect(ctx.socket, async () => {
        client.write(ctx.hello.subarray(0, 3))
        await new Promise(resolve => setTimeout(resolve, 20))
        client.write(ctx.hello.subarray(3))
      })
      client.once('data', data => {
        client.destroy()
        resolve(data)
      })
    })
    expect(await reply).to.deep.equal(ctx.hello)
  })

  it('connects to nothing else', async ctx => {
    const { hello } = ctx
    // the same message in two records
    const split = Buffer.concat([
      Buffer.from([22, 3, 1, 0, 1, 1, 22, 3, 1]),
      Buffer.from([(hello.length - 6) >> 8, (hello.length - 6) & 255]),
      hello.subarray(6),
    ])
    for (const bytes of [
      'CONNECT example.com:443 HTTP/1.1\r\n\r\n',
      await helloFor('example.com'),
      await helloFor(undefined),
      await helloFor('packages.typst.org.example.com'),
      split,
      Buffer.from(hello).fill(255, 43), // lengths past the end
    ]) {
      expect((await ctx.send(bytes)).length).to.equal(0)
    }
    expect(ctx.connects).to.deep.equal([])
  })

  it('ends when a later hello has another name', async ctx => {
    const other = await helloFor('example.com')
    const reply = await ctx.send(Buffer.concat([ctx.hello, other]))
    expect(reply.includes('example.com')).to.equal(false)
    const empty = Buffer.from([22, 3, 3, 0, 0])
    const hidden = await ctx.send(Buffer.concat([ctx.hello, empty, other]))
    expect(hidden.includes('example.com')).to.equal(false)
  })

  it('has a limit for connections', ctx => {
    expect(ctx.proxy.maxConnections).to.equal(500)
  })

  it('closes when the proxy of the server refuses, or is no URL', async ctx => {
    ctx.answer = 'HTTP/1.1 407 Proxy Authentication Required\r\n\r\n'
    expect((await ctx.send(ctx.hello)).length).to.equal(0)
    vi.stubEnv('HTTPS_PROXY', 'not a url')
    expect((await ctx.send(ctx.hello)).length).to.equal(0)
  })

  it('replaces the socket that an earlier clsi has left', async ctx => {
    ctx.proxy.close()
    fs.writeFileSync(ctx.socket, '')
    await ctx.start()
    expect(fs.statSync(ctx.socket).mode & 0o666).to.equal(0o666)
    expect(await ctx.send(ctx.hello, ctx.hello)).to.deep.equal(ctx.hello)
  })
})
