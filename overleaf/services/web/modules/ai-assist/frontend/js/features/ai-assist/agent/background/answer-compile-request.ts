import { ProjectHandle } from '../project-handle'
import { submitBackgroundCompile } from './background-run-client'

const REPLAY_SETTLE_MS = 250
// How long a compile claim holds. A tab that claimed a compile and then
// closed or stalled must not block the others for longer than this.
const COMPILE_CLAIM_TTL_MS = 150_000
const COMPILE_CLAIM_PREFIX = 'aiAssist:compileClaim:'
// Claims this tab made, released when the page goes away
const ownedCompileClaims = new Set<string>()
let compileClaimCleanupInstalled = false

/**
 * Removes claim keys older than the TTL, and every claim this tab made when
 * the page is left. Claims are stored as their time of claim.
 */
function sweepCompileClaims() {
  try {
    if (!compileClaimCleanupInstalled && typeof window !== 'undefined') {
      compileClaimCleanupInstalled = true
      window.addEventListener('pagehide', () => {
        for (const key of ownedCompileClaims) {
          try {
            window.localStorage.removeItem(key)
          } catch {}
        }
        ownedCompileClaims.clear()
      })
    }
    const now = Date.now()
    const stale: string[] = []
    for (let i = 0; i < window.localStorage.length; i++) {
      const key = window.localStorage.key(i)
      if (!key || !key.startsWith(COMPILE_CLAIM_PREFIX)) continue
      const claimedAt = Number(window.localStorage.getItem(key))
      if (!(now - claimedAt < COMPILE_CLAIM_TTL_MS)) stale.push(key)
    }
    for (const key of stale) {
      window.localStorage.removeItem(key)
      ownedCompileClaims.delete(key)
    }
    for (const key of ownedCompileClaims) {
      if (window.localStorage.getItem(key) == null) {
        ownedCompileClaims.delete(key)
      }
    }
  } catch {
    // no storage: nothing to sweep
  }
}

/**
 * Compiles in the editor for a run that asked for it, and reports the outcome.
 * `stillWanted` is asked just before the compile starts.
 */
export function answerCompileRequest({
  projectId,
  runId,
  id,
  clean,
  getHandle,
  stillWanted,
}: {
  projectId: string
  runId: string
  id: string
  clean: boolean
  getHandle: () => ProjectHandle
  stillWanted: () => boolean
}) {
  // A reconnect replays the run from the start, where a request that was
  // already answered is followed by its toolCallFinished. Give that a
  // moment to arrive so an old request does not start a real compile.
  window.setTimeout(() => {
    if (!stillWanted()) return
    // Every open tab of the project watches the run; only one compiles.
    const claimKey = `${COMPILE_CLAIM_PREFIX}${runId}:${id}`
    try {
      sweepCompileClaims()
      const claimedAt = Number(window.localStorage.getItem(claimKey))
      if (Date.now() - claimedAt < COMPILE_CLAIM_TTL_MS) return
      window.localStorage.setItem(claimKey, String(Date.now()))
      ownedCompileClaims.add(claimKey)
    } catch {
      // no storage: compile anyway
    }
    // The editor's own compile: it waits for a build already running,
    // shows progress in the PDF pane, and fills the logs the user sees.
    const handle = getHandle()
    handle
      .compile({ clean })
      .catch(() => ({ status: 'failure', errors: [], warnings: [] }))
      .then(outcome =>
        submitBackgroundCompile(projectId, runId, id, {
          ...outcome,
          rawLog: handle.lastCompile()?.rawLog ?? null,
        })
      )
      .catch(() => {})
      .finally(() => {
        ownedCompileClaims.delete(claimKey)
      })
  }, REPLAY_SETTLE_MS)
}
