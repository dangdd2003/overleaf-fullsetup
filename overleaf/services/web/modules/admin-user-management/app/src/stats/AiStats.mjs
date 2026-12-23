import fs from 'node:fs/promises'
import Path from 'node:path'
import Settings from '@overleaf/settings'
import { db } from '../../../../../app/src/infrastructure/mongodb.mjs'
import UserSessionsRedis from '../../../../../app/src/Features/User/UserSessionsRedis.mjs'
import { fromPass, readUsers, total } from './StatsPasses.mjs'
import {
  daysAgo,
  knownCounts,
  runPipeline,
  sumIf,
} from './StatsQueries.mjs'

const RUN_STATUSES = ['done', 'stopped', 'error', 'interrupted', 'running']

const access = ({ rows }) => ({
  enabled: total(rows, 'aiEnabled'),
  blocked: total(rows, 'aiBlocked'),
})

async function connectors() {
  const [row] = await runPipeline(db.aiAssistConnectors, [
    {
      $group: {
        _id: null,
        total: { $sum: 1 },
        connected: sumIf({ $eq: ['$status', 'connected'] }),
        failing: sumIf({ $in: ['$status', ['error', 'needs_auth']] }),
        usedMonth: sumIf({ $gte: ['$lastUsedAt', daysAgo(30)] }),
        users: { $addToSet: '$user_id' },
      },
    },
    { $set: { users: { $size: '$users' } } },
  ])
  const { _id, ...totals } = row ?? {
    total: 0,
    connected: 0,
    failing: 0,
    usedMonth: 0,
    users: 0,
  }
  return totals
}

// Agent runs stay in Redis for 7 days. Only their status is read.
async function runs({ signal } = {}) {
  const client = UserSessionsRedis.client()
  const statuses = new Map()
  const stream = client.scanStream({ match: 'ai-assist:run:run_*', count: 1000 })
  for await (const keys of stream) {
    signal?.throwIfAborted()
    const runKeys = keys.filter(key => key.split(':').length === 3)
    const values = await Promise.all(
      runKeys.map(key => client.hget(key, 'status'))
    )
    runKeys.forEach((key, i) => statuses.set(key, values[i]))
  }
  const counts = new Map()
  for (const status of statuses.values()) {
    counts.set(status, (counts.get(status) ?? 0) + 1)
  }
  return knownCounts(
    [...counts].map(([_id, n]) => ({ _id, count: n })),
    RUN_STATUSES
  )
}

// Each project and user has a folder with an index of its chats. Titles are in
// there too, but only the counters are used.
async function chats({ signal } = {}) {
  const { baseDir } = await import(
    '../../../../ai-assist/app/src/AiAssistChatHistoryStore.mjs'
  )
  const totals = { chats: 0, messages: 0, steps: 0, activeMonth: 0 }
  const since = daysAgo(30).getTime()
  let dir
  try {
    dir = await fs.opendir(baseDir())
  } catch (err) {
    if (err.code === 'ENOENT') return totals
    throw err
  }
  for await (const entry of dir) {
    signal?.throwIfAborted()
    if (!/^[a-f\d]{24}-[a-f\d]{24}$/.test(entry.name)) continue
    let index
    try {
      index = JSON.parse(
        await fs.readFile(Path.join(baseDir(), entry.name, '_index.json'), 'utf8')
      )
    } catch {
      continue // no index yet
    }
    for (const chat of Object.values(index?.chats ?? {})) {
      totals.chats++
      totals.messages += chat.messageCount || 0
      totals.steps += chat.totalSteps || 0
      if (chat.updatedAt >= since) totals.activeMonth++
    }
  }
  return totals
}

export default {
  key: 'ai',
  parts: () =>
    Settings.aiAssist?.enabled
      ? {
          runs,
          chats,
          access: fromPass(readUsers, access),
          connectors,
        }
      : {},
}
