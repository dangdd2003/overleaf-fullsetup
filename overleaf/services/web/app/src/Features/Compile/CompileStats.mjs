import logger from '@overleaf/logger'
import OError from '@overleaf/o-error'
import Features from '../../infrastructure/Features.mjs'
import { db } from '../../infrastructure/mongodb.mjs'

// Statuses of a compile that ran. Any other status (busy, conflict, project too
// large, ...) means that LaTeX was never started, so nothing is counted.
const OUTCOMES = {
  success: 'success',
  failure: 'failure',
  'stopped-on-first-error': 'failure',
  'resource-limit': 'failure',
  timedout: 'timedout',
  terminated: 'stopped',
}

const WRITE_TIMEOUT_MS = 5000

let running = 0

/** Compiles that this process is waiting for right now */
export function getRunningCompiles() {
  return running
}

function outcomeOfError(err, options) {
  if (options.clientSignal?.aborted) return 'stopped'
  // Only ClsiManager's error for a compile that broke off in the compiler has
  // its response. After any other error LaTeX was never started, or no one knows.
  return 'clsiResponse' in OError.getFullInfo(err) ? 'failure' : null
}

async function increment(update) {
  const day = new Date().toISOString().slice(0, 10)
  const write = () =>
    db.compileStats.updateOne({ _id: day }, update, {
      upsert: true,
      maxTimeMS: WRITE_TIMEOUT_MS,
    })
  try {
    await write()
  } catch (err) {
    // two first compiles of the day raced to create the document
    if (err?.code !== 11000) throw err
    await write()
  }
}

// One document per day, one $inc per compile. Never awaited by the compile.
function record(outcome, userId, timings) {
  if (!outcome) return
  const inc = { [outcome]: 1 }
  // Only finished compiles report the whole time, so timeouts do not count
  // towards the average
  const ms = timings?.compileE2E
  if (Number.isFinite(ms)) {
    inc.ms = Math.round(ms)
    inc.timed = 1
  }
  if (/^[a-f\d]{24}$/.test(String(userId))) {
    inc[`users.${userId}`] = 1
  }
  increment({ $inc: inc }).catch(err => {
    logger.warn({ err }, 'failed to count a compile')
  })
}

/**
 * Runs a compile and counts how it ended, for the admin statistics. The
 * result, or the error, of the compile is passed on unchanged.
 */
export async function trackCompile(userId, options, compile) {
  if (
    options.metricsPath === 'health-check' ||
    !Features.hasFeature('admin-user-management')
  ) {
    return await compile()
  }
  running++
  try {
    const result = await compile()
    record(OUTCOMES[result?.status], userId, result?.timings)
    return result
  } catch (err) {
    record(outcomeOfError(err, options), userId)
    throw err
  } finally {
    running--
  }
}
