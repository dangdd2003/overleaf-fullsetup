import { randomUUID } from 'node:crypto'
import logger from '@overleaf/logger'
import {
  db,
  ObjectId,
} from '../../../../../app/src/infrastructure/mongodb.mjs'
import { UserCountStats } from './OverviewStats.mjs'
import UserStats from './UserStats.mjs'
import ProjectStats from './ProjectStats.mjs'
import TemplateStats from './TemplateStats.mjs'
import CompileStatsReader from './CompileStatsReader.mjs'
import StorageStats from './StorageStats.mjs'
import AiStats from './AiStats.mjs'
import IntegrationStats from './IntegrationStats.mjs'
import CollaborationStats from './CollaborationStats.mjs'
import FeatureStats from './FeatureStats.mjs'
import ServerStats from './ServerStats.mjs'
import { firstPages, listIn, toPage } from './StatsTables.mjs'
import { DAY_MS, READ_OPTIONS } from './StatsQueries.mjs'

// A section is { key, parts(), maxAgeMs? }. parts() returns the numbers of the
// features that are on: { [name]: async ({ previous, signal }) => value }. A
// part can fail on its own; signal aborts when it takes too long. Parts made by
// incremental() get previous, their last good { at, value }, and only read what is
// new. Parts made by fromPass() share one read, whose rows they get, and are
// always worked out together, whatever section they are in.

// Asks the services of this server, not the collections. Every admin and tab
// shares one answer for a while.
const LIVE_SECTION = ServerStats
const LIVE_TIMEOUT_MS = 8000
const LIVE_WAIT_MS = 30 * 1000

// Kept in the adminStats collection, one document per section. No request waits
// for new numbers: they are worked out in the background, one part at a time.
// What an admin waits for is worked out in this order without a pause: a section
// they refresh, and all that was due when they opened the page. Otherwise each
// check works out one due part, so that the site does not notice.
const STORED_SECTIONS = [
  UserCountStats,
  CompileStatsReader,
  UserStats,
  ProjectStats,
  TemplateStats,
  AiStats,
  IntegrationStats,
  CollaborationStats,
  FeatureStats,
  StorageStats,
]
const MAX_AGE_MS = DAY_MS
// A part that failed is worked out again after this long
const RETRY_MS = 15 * 60 * 1000
// A section can be refreshed when it has a number older than this
const REFRESH_WAIT_MS = 5 * 60 * 1000
// Each query ends after 10 seconds, but the size of a folder can take minutes
const PART_TIMEOUT_MS = 10 * 60 * 1000
const FIRST_CHECK_MS = 60 * 1000
const CHECK_MS = 5 * 60 * 1000
// The checks stop when no admin has opened the page for this long
const WATCHED_MS = 7 * DAY_MS
// An opening that starts no work is stored at most this often
const OPENING_MS = 60 * 60 * 1000
// Only one process works at a time, on all sections. It renews its lease while
// it works, so a lease only runs out when its process is gone. Its document
// also holds when the page was last opened.
const LEASE_KEY = 'lease'
const LEASE_MS = 15 * 60 * 1000

const partNames = section => Object.keys(section.parts())

/** The section, or undefined when it is unknown or its feature is off */
function findSection(key) {
  return [...STORED_SECTIONS, LIVE_SECTION].find(
    section => section.key === key && partNames(section).length > 0
  )
}

export function sectionKeys() {
  return [...STORED_SECTIONS, LIVE_SECTION]
    .filter(section => partNames(section).length > 0)
    .map(section => section.key)
}

async function runPart(section, name, load, at = new Date()) {
  try {
    return { at, value: await load() }
  } catch (err) {
    logger.warn({ err, section, part: name }, 'could not read admin statistics')
    return { at, error: true }
  }
}

// ---- background work ----

const isGood = part => Boolean(part?.at && !part.error)

/** When a part was last tried, 0 for never */
function triedAt(part) {
  if (part?.retryAt) return part.retryAt.getTime() - RETRY_MS
  return part?.at?.getTime() ?? 0
}

function dueAt(part, section) {
  if (part?.retryAt) return part.retryAt.getTime()
  return part?.at ? part.at.getTime() + (section.maxAgeMs ?? MAX_AGE_MS) : 0
}

const isRequested = (part, doc) =>
  triedAt(part) < (doc?.requestedAt?.getTime() ?? 0)

// Set at once in this process, so that a section that is read right after the
// opening knows that new numbers are on their way
let openedAt = 0
const lastOpening = lease => Math.max(openedAt, lease?.openedAt?.getTime() ?? 0)

/** The update of a section's document. The last good number stays when a new
 * one can't be read. */
function toUpdate(name, part, stored) {
  if (!part.error) return { [`parts.${name}`]: part }
  const retryAt = new Date(part.at.getTime() + RETRY_MS)
  return isGood(stored)
    ? { [`parts.${name}.retryAt`]: retryAt }
    : { [`parts.${name}`]: { error: true, retryAt } }
}

/** Returns the new lease, or null when another process has one */
async function claim() {
  const now = new Date()
  const lease = { id: randomUUID(), expiresAt: Date.now() + LEASE_MS }
  try {
    const { matchedCount, upsertedCount } = await db.adminStats.updateOne(
      {
        _id: LEASE_KEY,
        $or: [{ leaseExpiresAt: null }, { leaseExpiresAt: { $lt: now } }],
      },
      {
        $set: {
          leaseId: lease.id,
          leaseExpiresAt: new Date(lease.expiresAt),
        },
      },
      { upsert: true }
    )
    return matchedCount + upsertedCount > 0 ? lease : null
  } catch (err) {
    if (err.code === 11000) return null // another process has it
    throw err
  }
}

/** Returns false when another process took over */
async function renew(lease) {
  const expiresAt = Date.now() + LEASE_MS
  const { matchedCount } = await db.adminStats.updateOne(
    { _id: LEASE_KEY, leaseId: lease.id },
    { $set: { leaseExpiresAt: new Date(expiresAt) } }
  )
  if (matchedCount > 0) lease.expiresAt = expiresAt
  return matchedCount > 0
}

// Nobody can take a lease that still runs, so only one that ran out, as after
// the machine was asleep, has to be looked up
const isOurs = async lease =>
  Date.now() < lease.expiresAt - 60 * 1000 || (await renew(lease))

/** All documents by key, without the numbers */
async function readState() {
  const names = STORED_SECTIONS.flatMap(partNames)
  const docs = await db.adminStats
    .find(
      { _id: { $in: [LEASE_KEY, ...STORED_SECTIONS.map(({ key }) => key)] } },
      {
        projection: Object.fromEntries([
          ['requestedAt', 1],
          ['openedAt', 1],
          ...names.flatMap(name =>
            ['at', 'error', 'retryAt'].map(field => [
              `parts.${name}.${field}`,
              1,
            ])
          ),
        ]),
      }
    )
    .toArray()
  return new Map(docs.map(doc => [doc._id, doc]))
}

/**
 * The parts to work out next: one, or all that share a read. Undefined when
 * there is nothing to do.
 *
 * @param {Set<string>} failed parts that could not be saved in this run
 * @param {boolean} spare whether to take a part that no admin waits for
 */
function nextJob(state, failed, spare) {
  const opened = lastOpening(state.get(LEASE_KEY))
  const parts = STORED_SECTIONS.flatMap(section =>
    Object.entries(section.parts()).map(([name, load]) => {
      const doc = state.get(section.key)
      const stored = doc?.parts?.[name]
      return {
        id: `${section.key}.${name}`,
        section: section.key,
        name,
        load,
        stored,
        dueAt: dueAt(stored, section),
        requested: isRequested(stored, doc),
      }
    })
  )
  const open = parts.filter(part => !failed.has(part.id))
  let next = open.find(part => part.requested)
  if (!next && Date.now() - opened < WATCHED_MS) {
    next = open.find(part => part.dueAt <= opened)
    if (!next && spare) {
      // the one that waits longest, so that every part has its turn
      const [first] = open.toSorted((a, b) => a.dueAt - b.dueAt)
      if (first?.dueAt < Date.now()) next = first
    }
  }
  const source = next?.load.source
  if (source) return parts.filter(part => part.load.source === source)
  return next && [next]
}

async function readPrevious({ section, name, load, stored }) {
  if (!load.incremental || !isGood(stored)) return undefined
  const doc = await db.adminStats.findOne(
    { _id: section },
    { projection: { [`parts.${name}`]: 1 } }
  )
  return doc?.parts?.[name]
}

/** Returns false when another process took over */
async function runJob(job, lease) {
  const at = new Date()
  const signal = AbortSignal.timeout(PART_TIMEOUT_MS)
  const { source } = job[0].load
  const rows = source?.()
  const updates = []
  for (const { section, name, load, stored } of job) {
    const part = await runPart(
      section,
      name,
      async () =>
        await load(
          source
            ? { rows: await rows }
            : {
                previous: await readPrevious({ section, name, load, stored }),
                signal,
              }
        ),
      at
    )
    updates.push({
      updateOne: {
        filter: { _id: section },
        update: { $set: toUpdate(name, part, stored) },
        upsert: true,
      },
    })
  }
  if (!(await isOurs(lease))) return false
  // Saved at once: the page shows each number as soon as it is there
  await db.adminStats.bulkWrite(updates)
  return true
}

async function runJobs(spare) {
  const failed = new Set()
  const findJob = async () => {
    const state = await readState()
    const job = nextJob(state, failed, spare)
    const stored = state.get(LEASE_KEY)?.openedAt?.getTime() ?? 0
    // Other processes have to know what this admin waits for
    if (openedAt > stored + (job ? 0 : OPENING_MS)) {
      await db.adminStats.updateOne(
        { _id: LEASE_KEY },
        { $set: { openedAt: new Date(openedAt) } },
        { upsert: true }
      )
    }
    return job
  }
  let job
  while ((job = await findJob())) {
    const lease = await claim()
    // The process that has it looks for more work after it gave the lease back
    if (!lease) return
    const renewal = setInterval(() => {
      renew(lease).catch(err => {
        logger.warn({ err }, 'could not renew the statistics lease')
      })
    }, LEASE_MS / 3)
    try {
      while (job) {
        try {
          if (!(await runJob(job, lease))) return
        } catch (err) {
          for (const { id } of job) failed.add(id)
          logger.warn(
            { err, parts: job.map(({ id }) => id) },
            'could not refresh admin statistics'
          )
        }
        spare = false
        job = await findJob()
      }
    } finally {
      clearInterval(renewal)
      await db.adminStats.updateOne(
        { _id: LEASE_KEY, leaseId: lease.id },
        { $unset: { leaseId: 1, leaseExpiresAt: 1 } }
      )
    }
  }
}

let running = null
let checkAgain = false

/**
 * Works out what admins wait for. Calls while it works share the run.
 *
 * @param {boolean} [spare] also works out one due part that nobody waits for
 */
export function runDueParts(spare = false) {
  if (running) {
    checkAgain = true
    return running
  }
  const run = async () => {
    try {
      await runJobs(spare)
      while (checkAgain) {
        checkAgain = false
        await runJobs(false)
      }
    } catch (err) {
      logger.warn({ err }, 'could not refresh admin statistics')
    } finally {
      checkAgain = false
      running = null
    }
  }
  running = run()
  return running
}

/** Keeps the stored numbers up to date while admins use the page */
export function startBackgroundRefresh() {
  const check = () => runDueParts(true)
  setTimeout(check, FIRST_CHECK_MS).unref()
  setInterval(check, CHECK_MS).unref()
}

/** An admin opened the page: what is due is worked out, without waiting for it */
export function noteOpening() {
  openedAt = Date.now()
  runDueParts()
}

// ---- reading ----

function toView(section, doc, lease) {
  const parts = doc?.parts ?? {}
  const names = partNames(section)
  const times = names.map(name => parts[name]?.at?.getTime()).filter(Boolean)
  const opened = lastOpening(lease)
  const nextRefresh =
    Math.min(...names.map(name => triedAt(parts[name]))) +
    (doc?.waitMs ?? REFRESH_WAIT_MS)
  return {
    // the oldest number of the section
    updatedAt: times.length ? new Date(Math.min(...times)) : null,
    // not for the checks: they work out a section over hours
    updating: names.some(
      name =>
        isRequested(parts[name], doc) || dueAt(parts[name], section) <= opened
    ),
    // null when it can be refreshed right now
    nextRefreshAt: nextRefresh > Date.now() ? new Date(nextRefresh) : null,
    parts: Object.fromEntries(
      names.map(name => {
        const part = parts[name]
        if (!part) return [name, { status: 'working' }]
        if (part.error) return [name, { status: 'error' }]
        return [
          name,
          {
            status: 'ready',
            at: part.at,
            value: firstPages(part.value),
          },
        ]
      })
    ),
  }
}

function withTimeout(load) {
  return async () => {
    let timer
    const timeout = new Promise((resolve, reject) => {
      timer = setTimeout(
        () => reject(new Error('timed out')),
        LIVE_TIMEOUT_MS
      )
    })
    try {
      return await Promise.race([load(), timeout])
    } finally {
      clearTimeout(timer)
    }
  }
}

let live = null

/** The live numbers, in the form of a stored document */
function readLive() {
  if (!live || Date.now() - live.at >= LIVE_WAIT_MS) {
    const at = Date.now()
    const doc = Promise.all(
      Object.entries(LIVE_SECTION.parts()).map(async ([name, load]) => [
        name,
        await runPart(LIVE_SECTION.key, name, withTimeout(load)),
      ])
    ).then(entries => ({
      parts: Object.fromEntries(entries),
      waitMs: LIVE_WAIT_MS,
    }))
    live = { at, doc }
  }
  return live.doc
}

/** The document of a section, and the one that holds the last opening */
async function readDocs(section) {
  if (section === LIVE_SECTION) return [await readLive()]
  const docs = await db.adminStats
    .find({ _id: { $in: [section.key, LEASE_KEY] } })
    .toArray()
  return [section.key, LEASE_KEY].map(key => docs.find(doc => doc._id === key))
}

/** The stored numbers of a section, or null when there is no such section */
export async function getSection(key) {
  const section = findSection(key)
  if (!section) return null
  return await addUserEmails(toView(section, ...(await readDocs(section))))
}

export const getLiveSection = () => getSection(LIVE_SECTION.key)

/**
 * Asks for new numbers and returns the section as it is now. Everyone who asks
 * while a run waits, works or has just been, gets that run.
 */
export async function refreshSection(key) {
  const section = findSection(key)
  if (!section) return null
  const [doc, lease] = await readDocs(section)
  let view = toView(section, doc, lease)
  const asked = partNames(section).some(name =>
    isRequested(doc?.parts?.[name], doc)
  )
  if (section !== LIVE_SECTION && !asked && !view.nextRefreshAt) {
    const requestedAt = new Date()
    try {
      await db.adminStats.updateOne(
        { _id: key, requestedAt: doc?.requestedAt ?? null },
        { $set: { requestedAt } },
        { upsert: true }
      )
      runDueParts()
    } catch (err) {
      // someone else asked in the meantime
      if (err.code !== 11000) throw err
    }
    view = toView(section, { ...doc, requestedAt }, lease)
  }
  return await addUserEmails(view)
}

/**
 * One page of a list of a section, or null when there is no such list.
 *
 * @param {{ section: string, part: string, list?: string }} source list is the
 *   field of the part that holds the rows, if the part is not a list itself
 */
export async function getTable({ section: key, part, list }, query) {
  const section = findSection(key)
  if (!section || !partNames(section).includes(part)) return null
  const doc =
    section === LIVE_SECTION
      ? await readLive()
      : await db.adminStats.findOne(
          { _id: key },
          { projection: { [`parts.${part}`]: 1 } }
        )
  const rows = listIn(doc?.parts?.[part]?.value, list)
  if (!rows) return null
  const read = () => toPage(rows, query)
  // Emails are not stored, so these two need the ones of all rows
  if (query.search || query.sortBy === 'email') {
    await addUserEmails(rows)
    return read()
  }
  return await addUserEmails(read())
}

// ---- users in the top lists ----

function collectUserRows(value, rows = []) {
  if (Array.isArray(value)) {
    for (const item of value) collectUserRows(item, rows)
  } else if (value && typeof value === 'object' && !(value instanceof Date)) {
    if (typeof value.userId === 'string') rows.push(value)
    for (const item of Object.values(value)) {
      if (item && typeof item === 'object') collectUserRows(item, rows)
    }
  }
  return rows
}

/**
 * Adds the email to every row with a userId. It is looked up on each request
 * and not stored with the numbers, so a deleted account leaves nothing behind.
 */
export async function addUserEmails(sections) {
  const rows = collectUserRows(sections)
  const ids = [...new Set(rows.map(row => row.userId))].filter(id =>
    /^[a-f\d]{24}$/.test(id)
  )
  if (ids.length === 0) return sections
  const users = await db.users
    .find(
      { _id: { $in: ids.map(id => new ObjectId(id)) } },
      { projection: { email: 1 }, maxTimeMS: READ_OPTIONS.maxTimeMS }
    )
    .toArray()
  const emails = new Map(users.map(user => [String(user._id), user.email]))
  for (const row of rows) row.email = emails.get(row.userId) ?? null
  return sections
}
