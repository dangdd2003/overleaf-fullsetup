import fs from 'node:fs/promises'
import os from 'node:os'
import Path from 'node:path'
import Settings from '@overleaf/settings'
import {
  connectionPromise,
  db,
} from '../../../../../app/src/infrastructure/mongodb.mjs'
import UserSessionsRedis from '../../../../../app/src/Features/User/UserSessionsRedis.mjs'
import { getRunningCompiles } from '../../../../../app/src/Features/Compile/CompileStats.mjs'

const REQUEST_TIMEOUT_MS = 3000
// document-updater spreads waiting edits over this many Redis lists
const UPDATE_LISTS = 10
const DIGEST_QUEUE = 'bull:collaboration-comment-digests'
const MCP_URL = 'http://127.0.0.1:3050'

const redis = () => UserSessionsRedis.client()

function request(url) {
  return fetch(url, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) })
}

async function getText(url) {
  const response = await request(url)
  if (!response.ok) throw new Error(`unexpected status ${response.status}`)
  return await response.text()
}

/** Sum of a metric over its labels in the Prometheus text format, or null */
export function readMetric(text, name) {
  let sum = null
  for (const line of text.split('\n')) {
    if (!line.startsWith(`${name}{`) && !line.startsWith(`${name} `)) continue
    const value = Number(line.slice(line.lastIndexOf(' ') + 1))
    if (Number.isFinite(value)) sum = (sum ?? 0) + value
  }
  return sum
}

// The rows of real-time hold names and emails: they are counted right here
async function people() {
  const text = await getText(`${Settings.apis.realTime.url}/clients`)
  const clients = JSON.parse(text).filter(client => client.project_id)
  const signedIn = clients.filter(
    client => client.user_id && client.user_id !== 'anonymous-user'
  )
  return {
    connections: clients.length,
    users: new Set(signedIn.map(client => client.user_id)).size,
    anonymous: clients.length - signedIn.length,
    projects: new Set(clients.map(client => client.project_id)).size,
  }
}

async function compiles() {
  const metrics = await getText(`${Settings.apis.clsi.url}/metrics`)
  return {
    running: getRunningCompiles(),
    // since the compiler was started; the series only exists after a refusal
    refused: readMetric(metrics, 'exceeded_compilier_concurrency_limit') ?? 0,
  }
}

async function ai() {
  const { default: registry } = await import(
    '../../../../ai-assist/app/src/AiAssistRequestRegistry.mjs'
  )
  const [requests, runs] = await Promise.all([
    registry.list(),
    redis().scard('ai-assist:active-runs'),
  ])
  return { requests: requests.length, runs }
}

async function queues() {
  const lists = Array.from({ length: UPDATE_LISTS }, (_, i) =>
    i === 0 ? 'pending-updates-list' : `pending-updates-list-${i}`
  )
  const lengths = await Promise.all(lists.map(list => redis().llen(list)))
  return { edits: lengths.reduce((total, n) => total + n, 0) }
}

async function history() {
  const queue = await getText(
    `${Settings.apis.project_history.url}/status/queue`
  )
  return { waiting: JSON.parse(queue).queuedProjects }
}

async function digests() {
  const [waiting, delayed, failed] = await Promise.all([
    redis().llen(`${DIGEST_QUEUE}:wait`),
    redis().zcard(`${DIGEST_QUEUE}:delayed`),
    redis().zcard(`${DIGEST_QUEUE}:failed`),
  ])
  return { waiting: waiting + delayed, failed }
}

async function system() {
  const total = os.totalmem()
  const limit = process.constrainedMemory()
  return {
    cores: os.availableParallelism(),
    load: os.loadavg(),
    memoryTotal: total,
    memoryUsed: total - os.freemem(),
    // the limit of this container; "no limit" is 0 or a huge number
    memoryLimit: limit > 0 && limit < total ? limit : null,
    uptime: os.uptime(),
  }
}

async function disks() {
  const folders = {
    data: '/var/lib/overleaf/data',
    ...(Settings.enableTemplateGallery && !Settings.prefetchTemplateFiles
      ? { templates: '/var/lib/template-gallery' }
      : {}),
  }
  const devices = new Set()
  const rows = []
  for (const [key, folder] of Object.entries(folders)) {
    const { dev } = await fs.stat(folder)
    if (devices.has(dev)) continue
    devices.add(dev)
    const { blocks, bavail, bsize } = await fs.statfs(folder)
    rows.push({ key, total: blocks * bsize, free: bavail * bsize })
  }
  return rows
}

async function mongo() {
  const admin = (await connectionPromise).db().admin()
  const { version } = await admin.command({ buildInfo: 1 })
  const updates = await db.migrations.estimatedDocumentCount()
  let status = null
  try {
    status = await admin.command({
      serverStatus: 1,
      maxTimeMS: REQUEST_TIMEOUT_MS,
    })
  } catch {
    // needs a role that the account of a hosted database may not have
  }
  return {
    version,
    updates,
    connections: status?.connections?.current ?? null,
    uptime: status?.uptime ?? null,
  }
}

async function redisServer() {
  const client = redis()
  const [info, keys] = await Promise.all([client.info(), client.dbsize()])
  const read = name => info.match(new RegExp(`^${name}:(.*)$`, 'm'))?.[1].trim()
  return {
    version: read('redis_version') ?? null,
    memory: Number(read('used_memory')),
    memoryPeak: Number(read('used_memory_peak')),
    memoryLimit: Number(read('maxmemory')) || null,
    clients: Number(read('connected_clients')),
    uptime: Number(read('uptime_in_seconds')),
    keys,
  }
}

async function versions() {
  const release = await fs.readFile('/etc/os-release', 'utf8').catch(() => '')
  const images = Settings.allowedImageNames ?? []
  const base = name => Path.basename(name ?? '')
  return [
    { key: 'node', version: process.version.slice(1) },
    {
      key: 'os',
      version: release.match(/^PRETTY_NAME="?([^"\n]*)"?$/m)?.[1] ?? null,
    },
    ...images.map(image => ({
      key:
        base(image.imageName) === base(Settings.currentImageName)
          ? 'texLiveDefault'
          : 'texLive',
      version: image.imageDesc ?? base(image.imageName),
    })),
  ]
}

async function site() {
  return {
    siteOpen: Settings.siteIsOpen !== false,
    editorOpen: Settings.editorIsOpen !== false,
    systemMessages: await db.systemmessages.estimatedDocumentCount(),
  }
}

async function serviceState(name, url) {
  try {
    if (name === 'mcp') {
      await request(url) // it has no status page: any answer will do
      return { name, up: true }
    }
    const metrics = await getText(`${url}/metrics`)
    const startedAt = readMetric(metrics, 'process_start_time_seconds')
    return {
      name,
      up: true,
      startedAt: startedAt ? new Date(startedAt * 1000) : null,
      memory: readMetric(metrics, 'process_resident_memory_bytes'),
    }
  } catch {
    return { name, up: false }
  }
}

async function services() {
  const { apis } = Settings
  const urls = {
    chat: apis.chat.internal_url,
    clsi: apis.clsi.url,
    docstore: apis.docstore.url,
    'document-updater': apis.documentupdater.url,
    filestore: apis.filestore.url,
    'history-v1': new URL(apis.v1_history.url).origin,
    ...(Settings.enableMcp ? { mcp: MCP_URL } : {}),
    notifications: apis.notifications.url,
    'project-history': apis.project_history.url,
    'real-time': apis.realTime.url,
    'web-api': apis.web.url,
  }
  const others = await Promise.all(
    Object.entries(urls).map(([name, url]) => serviceState(name, url))
  )
  return [
    {
      name: 'web',
      up: true,
      startedAt: new Date(Date.now() - process.uptime() * 1000),
      memory: process.memoryUsage.rss(),
    },
    ...others,
  ]
}

export default {
  key: 'server',
  parts: () => ({
    people,
    compiles,
    ...(Settings.aiAssist?.enabled ? { ai } : {}),
    queues,
    history,
    ...(Settings.enableCollaboration ? { digests } : {}),
    system,
    disks,
    mongo,
    redis: redisServer,
    versions,
    site,
    services,
  }),
}
