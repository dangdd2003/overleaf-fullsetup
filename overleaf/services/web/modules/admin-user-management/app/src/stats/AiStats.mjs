import fs from 'node:fs/promises'
import Path from 'node:path'
import Settings from '@overleaf/settings'
import {
  db,
  getCollectionInternal,
} from '../../../../../app/src/infrastructure/mongodb.mjs'
import UserSessionsRedis from '../../../../../app/src/Features/User/UserSessionsRedis.mjs'
import { fromPass, readUsers, total } from './StatsPasses.mjs'
import {
  TOP_LIMIT,
  count,
  dayOf,
  daysAgo,
  daysAhead,
  fillDays,
  knownCounts,
  runPipeline,
  seriesStart,
  sumIf,
} from './StatsQueries.mjs'

const CREDIT = 1000 // the ledger counts in thousandths of a credit
const RUN_STATUSES = ['done', 'stopped', 'error', 'interrupted', 'running']

const SENT_REQUEST = {
  type: 'usage_settlement',
  dispatchedAt: { $type: 'date' },
}

// A web search answered from the cache costs credits, but sends no request
const CHARGED = {
  type: 'usage_settlement',
  $or: [
    { dispatchedAt: SENT_REQUEST.dispatchedAt },
    { feature: 'web_search_cache' },
  ],
}

const credits = milli => (milli ?? 0) / CREDIT

const usageColumns = {
  calls: sumIf({ $eq: [{ $type: '$dispatchedAt' }, 'date'] }),
  credits: {
    $sum: {
      $add: [
        { $ifNull: ['$monthlyMilli', 0] },
        { $ifNull: ['$topUpMilli', 0] },
      ],
    },
  },
  input: { $sum: '$usage.inputTokens' },
  output: { $sum: '$usage.outputTokens' },
  cached: { $sum: '$usage.cacheReadTokens' },
  // A call that got no answer costs nothing. The ledger stores no error, so
  // calls that broke off halfway are not in here.
  failed: sumIf({
    $or: [
      { $eq: ['$actualMilli', 0] },
      { $eq: ['$recoveryReason', 'usage_unknown'] },
    ],
  }),
}

const toUsage = ({ _id, credits: milli, ...row }) => ({
  ...row,
  credits: credits(milli),
})

// One ledger row per call to a model or to web search, over the last 30 days
async function usage() {
  const ledger = await getCollectionInternal('aiAssistCreditLedger')
  const [facets] = await runPipeline(ledger, [
    {
      $match: {
        // the range on userId makes the { userId, createdAt } index usable
        userId: { $gt: '' },
        createdAt: { $gte: seriesStart() },
      },
    },
    {
      $facet: {
        totals: [
          { $match: CHARGED },
          {
            $group: {
              _id: null,
              ...usageColumns,
              cacheWritten: { $sum: '$usage.cacheCreationTokens' },
              reasoning: { $sum: '$usage.reasoningTokens' },
              averageMs: {
                $avg: {
                  $cond: [
                    { $gt: ['$recoveryReason', null] },
                    null,
                    { $subtract: ['$settledAt', '$dispatchedAt'] },
                  ],
                },
              },
            },
          },
        ],
        days: [
          { $match: CHARGED },
          { $group: { _id: dayOf('$createdAt'), ...usageColumns } },
        ],
        models: [
          // a web search can be sent without a model
          { $match: { ...SENT_REQUEST, model: { $ne: null } } },
          { $group: { _id: '$model', ...usageColumns } },
          { $sort: { calls: -1 } },
          { $limit: 20 },
        ],
        tools: [
          { $match: CHARGED },
          { $group: { _id: '$source', ...usageColumns } },
          { $sort: { calls: -1 } },
        ],
        users: [
          { $match: CHARGED },
          { $group: { _id: '$userId', ...usageColumns } },
          { $sort: { credits: -1, calls: -1 } },
          { $limit: TOP_LIMIT },
        ],
        people: [
          { $match: SENT_REQUEST },
          { $group: { _id: '$userId' } },
          { $count: 'n' },
        ],
        searches: [
          {
            $match: {
              type: 'usage_settlement',
              feature: { $in: ['web_search', 'web_search_cache'] },
            },
          },
          { $sortByCount: '$feature' },
        ],
        changes: [
          { $match: { type: { $nin: ['usage_settlement', 'usage_reservation'] } } },
          { $group: { _id: '$type', milli: { $sum: '$amountMilli' } } },
        ],
      },
    },
  ])
  const { _id, ...totals } = facets.totals[0] ?? {
    calls: 0,
    credits: 0,
    input: 0,
    output: 0,
    cached: 0,
    failed: 0,
    cacheWritten: 0,
    reasoning: 0,
    averageMs: null,
  }
  const searches = Object.fromEntries(
    facets.searches.map(row => [row._id, row.count])
  )
  const changed = Object.fromEntries(
    facets.changes.map(row => [row._id, credits(row.milli)])
  )
  return {
    totals: { ...totals, credits: credits(totals.credits) },
    people: facets.people[0]?.n ?? 0,
    days: fillDays(
      facets.days.map(row => ({ day: row._id, ...toUsage(row) })),
      ['calls', 'failed', 'credits', 'input', 'output']
    ),
    models: facets.models.map(row => ({ key: row._id, ...toUsage(row) })),
    tools: facets.tools.map(row => ({ key: row._id, ...toUsage(row) })),
    users: facets.users.map(row => ({ userId: row._id, ...toUsage(row) })),
    searches: searches.web_search ?? 0,
    cachedSearches: searches.web_search_cache ?? 0,
    granted: (changed.admin_grant ?? 0) + (changed.admin_reset ?? 0),
    deducted: Math.abs(changed.admin_deduct ?? 0),
  }
}

async function balances() {
  const now = new Date()
  const wallets = await getCollectionInternal('aiAssistCreditWallets')
  const cycles = await getCollectionInternal('aiAssistCredits')
  const [[row], people] = await Promise.all([
    runPipeline(wallets, [
      { $unwind: '$lots' },
      {
        $match: {
          'lots.remainingMilli': { $gt: 0 },
          $or: [{ 'lots.expiresAt': null }, { 'lots.expiresAt': { $gt: now } }],
        },
      },
      {
        $group: {
          _id: null,
          available: { $sum: '$lots.remainingMilli' },
          expiring: {
            $sum: {
              $cond: [
                {
                  $and: [
                    { $gt: ['$lots.expiresAt', null] },
                    { $lt: ['$lots.expiresAt', daysAhead(30)] },
                  ],
                },
                '$lots.remainingMilli',
                0,
              ],
            },
          },
        },
      },
    ]),
    count(cycles, { cycleEnd: { $gt: now }, used: { $gt: 0 } }),
  ])
  return {
    available: credits(row?.available),
    expiring: credits(row?.expiring),
    usersThisCycle: people,
  }
}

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

// With Settings.aiConversationFiles the chats are listed in MongoDB
async function storedChats() {
  const [row] = await runPipeline(await getCollectionInternal('aiAssistChats'), [
    {
      $group: {
        _id: null,
        chats: { $sum: 1 },
        messages: { $sum: '$messageCount' },
        steps: { $sum: '$stats.totalSteps' },
        activeMonth: sumIf({ $gte: ['$updatedAt', daysAgo(30).getTime()] }),
      },
    },
  ])
  const { _id, ...totals } = row ?? {
    chats: 0,
    messages: 0,
    steps: 0,
    activeMonth: 0,
  }
  return totals
}

// Each project and user has a folder with an index of its chats. Titles are in
// there too, but only the counters are used.
async function chats({ signal } = {}) {
  if (Settings.aiConversationFiles) return await storedChats()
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
          usage,
          balances,
          runs,
          chats,
          access: fromPass(readUsers, access),
          connectors,
        }
      : {},
}
