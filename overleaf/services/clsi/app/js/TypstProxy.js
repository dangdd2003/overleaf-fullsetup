import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import Path from 'node:path'
import { pipeline, Transform } from 'node:stream'
import Settings from '@overleaf/settings'
import logger from '@overleaf/logger'

const HOST = 'packages.typst.org'
// in the container, LatexRunner connects this address to the socket
const EXTRA_HOSTS = [`${HOST}:127.0.0.1`]
// Documents can run any code in their container: limits for all of them
const MAX_CONNECTIONS = 500
const IDLE_MS = 30 * 1000
const MAX_RECORD_BYTES = 5 + 16 * 1024 + 256

// Typst downloads the packages that a document imports, but the containers of
// sandboxed compiles have no network. Only the containers of Typst have this
// socket, and all it leads to is the server of the packages. It goes through
// HTTPS_PROXY when our server needs a proxy.

function isTypstImage(image) {
  return Boolean(image) && image === Settings.clsi?.docker?.typstImage
}

/** The folder of the socket: it holds nothing else, as containers mount it. */
function socketDir() {
  return Path.join(Settings.path.clsiCacheDir, 'typst-proxy')
}

/** The server name in a TLS record that has to be a whole ClientHello. */
function readServerName(record) {
  const [type, , , , , message] = record
  // a message in several records could hide the name
  if (
    type !== 22 ||
    message !== 1 ||
    record.readUIntBE(6, 3) !== record.length - 9
  ) {
    throw new Error('not a TLS ClientHello')
  }
  let at = 43 // the session id, after the version and the random bytes
  at += 1 + record[at]
  at += 2 + record.readUInt16BE(at) // cipher suites
  at += 1 + record[at] // compression methods
  at += 2 // length of the extensions
  const names = []
  while (at < record.length) {
    const end = at + 4 + record.readUInt16BE(at + 2)
    // server_name: the length of the list, then the type and length of a name
    if (record.readUInt16BE(at) === 0) {
      names.push(record.toString('latin1', at + 9, end))
    }
    at = end
  }
  return names.join()
}

/**
 * Passes TLS records on. Other sites share the address of the packages, and the
 * name in the ClientHello chooses one, so each ClientHello has to name HOST.
 * There can be a second one, and all are sent before the encryption starts.
 */
export function checkServerName() {
  let chunks = []
  let total = 0
  // Only joined when there is enough, first for the header, then for the record:
  // the client can send single bytes
  let needed = 5
  let isFirst = true
  return new Transform({
    transform(chunk, encoding, callback) {
      if (chunk.length > 0) {
        chunks.push(chunk)
        total += chunk.length
      }
      try {
        while (total >= needed) {
          const buffer =
            chunks.length === 1 ? chunks[0] : Buffer.concat(chunks, total)
          chunks = [buffer]
          const end = 5 + buffer.readUInt16BE(3)
          if (end > MAX_RECORD_BYTES) throw new Error('not a TLS record')
          if (total < end) {
            needed = end
            break
          }
          const record = buffer.subarray(0, end)
          const isHello = record[0] === 22 && (end === 5 || record[5] === 1)
          if ((isFirst || isHello) && readServerName(record) !== HOST) {
            throw new Error('another server name')
          }
          isFirst = false
          this.push(record)
          const rest = buffer.subarray(end)
          chunks = rest.length > 0 ? [rest] : []
          total = rest.length
          needed = 5
        }
        callback()
      } catch (err) {
        callback(err)
      }
    },
  })
}

/** Returns what to destroy when the connection is not needed any more. */
function connect(callback) {
  const { HTTPS_PROXY, https_proxy: lowerCase } = process.env
  const proxy = HTTPS_PROXY || lowerCase
  if (!proxy) {
    const socket = net.connect(443, HOST, () => callback(null, socket))
    return socket.on('error', callback)
  }
  const { hostname, port, username, password } = new URL(proxy)
  const headers = { host: `${HOST}:443` }
  if (username) {
    const login = decodeURIComponent(`${username}:${password}`)
    headers['proxy-authorization'] =
      `Basic ${Buffer.from(login).toString('base64')}`
  }
  const request = http.request({
    host: hostname,
    port: port || 80,
    method: 'CONNECT',
    path: `${HOST}:443`,
    headers,
    agent: false,
  })
  request
    .on('connect', ({ statusCode }, socket) => {
      if (statusCode === 200) return callback(null, socket)
      socket.destroy()
      callback(new Error(`the proxy answered ${statusCode}`))
    })
    .on('error', callback)
    .end()
  return request
}

function createServer() {
  const server = net.createServer(client => {
    const records = checkServerName()
    const fail = err => {
      if (client.destroyed) return
      logger.warn({ err }, 'could not connect to the Typst packages')
      client.destroy()
    }
    client.on('error', () => {})
    client.on('close', () => records.destroy())
    client.setTimeout(IDLE_MS, () => client.destroy())
    records.on('error', fail)
    records.once('readable', () => {
      if (records.readableLength === 0) return client.destroy()
      try {
        const connection = connect((err, upstream) => {
          if (err) return fail(err)
          if (client.destroyed) return upstream.destroy()
          upstream.on('error', err =>
            logger.warn({ err }, 'lost the connection to the Typst packages')
          )
          pipeline(records, upstream, client, () => client.destroy())
        })
        client.on('close', () => connection.destroy())
      } catch (err) {
        fail(err) // HTTPS_PROXY is not a URL
      }
    })
    client.pipe(records)
  })
  server.maxConnections = MAX_CONNECTIONS
  return server
}

function start() {
  const socket = Path.join(socketDir(), 'proxy.sock')
  const server = createServer()
  server.on('error', err => logger.error({ err }, 'no proxy for Typst packages'))
  try {
    fs.mkdirSync(socketDir(), { recursive: true })
    fs.rmSync(socket, { force: true }) // of an earlier clsi
  } catch (err) {
    logger.error({ err }, 'no proxy for Typst packages')
    return server
  }
  // containers run as another user
  return server.listen({ path: socket, readableAll: true, writableAll: true })
}

export default { EXTRA_HOSTS, isTypstImage, start, socketDir }
