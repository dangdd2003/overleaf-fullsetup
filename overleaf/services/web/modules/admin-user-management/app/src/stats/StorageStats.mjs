import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import Path from 'node:path'
import Settings from '@overleaf/settings'
import {
  connectionPromise,
  db,
  getCollectionInternal,
  getCollectionNames,
} from '../../../../../app/src/infrastructure/mongodb.mjs'
import {
  READ_OPTIONS,
  TOP_LIMIT,
  runPipeline,
} from './StatsQueries.mjs'

const DATA_DIR = '/var/lib/overleaf/data'
const HISTORY_ON_S3 = process.env.OVERLEAF_HISTORY_BACKEND === 's3'
const PROJECTS_PER_BATCH = 500
const FOLDER_TIMEOUT_MS = 5 * 60 * 1000

// ---- files and history ----

// Every version of every file is a blob whose size is stored in its project's
// document, so the totals need no walk over the disk
const blobSizes = [
  { $project: { buckets: { $objectToArray: { $ifNull: ['$blobs', {}] } } } },
  {
    $project: {
      bytes: {
        $sum: {
          $map: { input: '$buckets', in: { $sum: '$$this.v.b' } },
        },
      },
      files: {
        $sum: { $map: { input: '$buckets', in: { $size: '$$this.v' } } },
      },
    },
  },
]

function streamBlobSizes(collection) {
  return collection.aggregate(blobSizes, {
    ...READ_OPTIONS,
    batchSize: PROJECTS_PER_BATCH,
  })
}

function topOf(entries) {
  return entries.sort((a, b) => b.bytes - a.bytes).slice(0, TOP_LIMIT)
}

async function files({ signal } = {}) {
  const [blobs, shardedBlobs] = await Promise.all([
    getCollectionInternal('projectHistoryBlobs'),
    getCollectionInternal('projectHistoryShardedBlobs'),
  ])
  // Only projects with very many files have shards. The first 12 bytes of a
  // shard's id are the project's.
  const shards = new Map()
  for await (const row of streamBlobSizes(shardedBlobs)) {
    const id = row._id.toString('hex').slice(0, 24)
    const sum = shards.get(id) ?? { bytes: 0, files: 0 }
    sum.bytes += row.bytes
    sum.files += row.files
    shards.set(id, sum)
  }

  const totals = { bytes: 0, files: 0, deletedBytes: 0 }
  const owners = new Map()
  let projects = []

  const addBatch = async batch => {
    signal?.throwIfAborted()
    const found = await db.projects
      .find(
        { _id: { $in: batch.map(row => row._id) } },
        { ...READ_OPTIONS, projection: { owner_ref: 1 } }
      )
      .toArray()
    const ownerOf = new Map(
      found.map(project => [String(project._id), project.owner_ref])
    )
    for (const row of batch) {
      const projectId = String(row._id)
      const shard = shards.get(projectId)
      const bytes = row.bytes + (shard?.bytes ?? 0)
      totals.bytes += bytes
      totals.files += row.files + (shard?.files ?? 0)
      if (!ownerOf.has(projectId)) {
        // in the bin of deleted projects until it is purged
        totals.deletedBytes += bytes
        continue
      }
      const owner = ownerOf.get(projectId)
      if (!owner) continue
      const userId = String(owner)
      projects.push({ projectId, userId, bytes })
      owners.set(userId, (owners.get(userId) ?? 0) + bytes)
    }
    projects = topOf(projects)
  }

  let batch = []
  for await (const row of streamBlobSizes(blobs)) {
    batch.push(row)
    if (batch.length === PROJECTS_PER_BATCH) {
      await addBatch(batch)
      batch = []
    }
  }
  if (batch.length) await addBatch(batch)

  return {
    ...totals,
    projects,
    users: topOf([...owners].map(([userId, bytes]) => ({ userId, bytes }))),
  }
}

// ---- database ----

async function database() {
  const mongo = (await connectionPromise).db()
  const stats = await mongo.command({ dbStats: 1 })
  const sizes = []
  for (const name of await getCollectionNames()) {
    try {
      const [row] = await runPipeline(await getCollectionInternal(name), [
        { $collStats: { storageStats: {} } },
        {
          $project: {
            bytes: {
              $add: ['$storageStats.storageSize', '$storageStats.totalIndexSize'],
            },
            documents: '$storageStats.count',
          },
        },
      ])
      if (row) sizes.push({ name, bytes: row.bytes, documents: row.documents })
    } catch {
      // a view, or a collection dropped since the names were read
    }
  }
  return {
    data: stats.dataSize,
    storage: stats.storageSize,
    indexes: stats.indexSize,
    documents: stats.objects,
    collections: stats.collections,
    // the disk of the machine that runs Mongo; not every host tells
    diskUsed: stats.fsUsedSize ?? null,
    diskTotal: stats.fsTotalSize ?? null,
    largest: topOf(sizes),
  }
}

async function historyChunks() {
  return { total: await db.projectHistoryChunks.estimatedDocumentCount() }
}

async function library() {
  const [row] = await runPipeline(db.libraryReferences, [
    { $group: { _id: '$userId', bytes: { $sum: '$size' }, n: { $sum: 1 } } },
    {
      $group: {
        _id: null,
        users: { $sum: 1 },
        references: { $sum: '$n' },
        bytes: { $sum: '$bytes' },
      },
    },
  ])
  const { users = 0, references = 0, bytes = 0 } = row ?? {}
  return { users, references, bytes }
}

// ---- folders on this server ----

function diskUsage(dir) {
  return new Promise((resolve, reject) => {
    execFile(
      'nice',
      ['-n', '19', 'du', '-sk', '--', dir],
      { timeout: FOLDER_TIMEOUT_MS },
      (err, stdout) => {
        const kilobytes = Number.parseInt(stdout, 10)
        // Files that vanish during the walk make du exit with 1, but its total
        // is still good. A killed du has no total.
        if (Number.isNaN(kilobytes)) {
          reject(err ?? new Error('du printed no total'))
        } else {
          resolve(kilobytes * 1024)
        }
      }
    )
  })
}

function folderList() {
  const data = name => Path.join(DATA_DIR, name)
  const history = (bucket, name) =>
    process.env[bucket] || Path.join(DATA_DIR, 'history', name)
  return {
    ...(HISTORY_ON_S3
      ? {}
      : {
          chunks: [history('OVERLEAF_HISTORY_CHUNKS_BUCKET', 'overleaf-chunks')],
          zips: [history('OVERLEAF_HISTORY_ZIPS_BUCKET', 'overleaf-zips')],
        }),
    compiles: [data('compiles')],
    output: [data('output')],
    cache: [data('cache')],
    // with a bucket, AI chats or templates are not in local folders
    ...(Settings.aiConversationFiles
      ? {}
      : { ai: [Settings.aiAssist?.chatHistoryDir || data('ai-assist')] }),
    git: ['github-sync', 'gitlab-sync', 'gitea-sync'].map(data),
    ...(Settings.prefetchTemplateFiles
      ? {}
      : { templates: ['/var/lib/template-gallery'] }),
    uploads: ['/var/lib/overleaf/tmp'],
    logs: ['/var/log/overleaf'],
  }
}

async function folders({ signal } = {}) {
  const rows = []
  for (const [key, dirs] of Object.entries(folderList())) {
    let bytes = null
    for (const dir of dirs) {
      signal?.throwIfAborted()
      try {
        await fs.access(dir)
      } catch {
        continue // a feature that was never used has no folder
      }
      bytes ??= 0
      try {
        bytes += await diskUsage(dir)
      } catch {
        rows.push({ key, failed: true })
        bytes = null
        break
      }
    }
    if (bytes != null) rows.push({ key, bytes })
  }
  return rows
}

export default {
  key: 'storage',
  parts: () => ({
    files,
    database,
    historyChunks,
    folders,
    ...(Settings.enableReferences ? { library } : {}),
  }),
}
