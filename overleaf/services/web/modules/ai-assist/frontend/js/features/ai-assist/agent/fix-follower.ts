import { ProjectHandle } from './project-handle'
import { AgentState, cancelPendingToolCalls, reduceAgentEvent } from './agent-state'
import { dispatchAiEditHighlight } from './agent-events'
import {
  LastFixSummary,
  recordLastCompletedFix,
  saveStoredFix,
  StoredFix,
} from './fix-store'
import { answerCompileRequest } from './background/answer-compile-request'
import {
  connectRunStream,
  submitBackgroundCompile,
} from './background/background-run-client'

/**
 * A one-click fix is built right after its edit is applied, and the new log
 * takes the panel off the page. The rest of the run is followed here: it is
 * saved for the "Last suggested fix" banner, or handed to the panel of the
 * same problem when that is still in the log.
 */
type FollowedFix = {
  projectId: string
  runId: string
  seq: number
  startedAt: number
  state: AgentState
  /** What the stored fix keeps of the panel. */
  view: Pick<StoredFix, 'open' | 'collapsed' | 'feedback'>
  summary: LastFixSummary
}

const followed = new Map<string, FollowedFix & { close: () => void }>()

const keyOf = (projectId: string, fingerprint: string) =>
  `${projectId}:${fingerprint}`

// The handle of a component that stays on the page while the log is replaced
let fixCompiler: (() => ProjectHandle) | null = null

export function registerFixCompiler(getHandle: () => ProjectHandle) {
  fixCompiler = getHandle
  return () => {
    if (fixCompiler === getHandle) fixCompiler = null
  }
}

export function getFixCompiler(): ProjectHandle | null {
  return fixCompiler?.() ?? null
}

export function isFixFollowed(projectId: string, fingerprint: string) {
  return followed.has(keyOf(projectId, fingerprint))
}

/** Stops following a fix and hands over what it holds. */
export function takeFollowedFix(
  projectId: string,
  fingerprint: string
): FollowedFix | null {
  const key = keyOf(projectId, fingerprint)
  const follower = followed.get(key)
  if (!follower) return null
  followed.delete(key)
  follower.close()
  return follower
}

export function followFix(fix: FollowedFix) {
  const { projectId, runId, startedAt, view, summary } = fix
  const { fingerprint, entryId } = summary
  takeFollowedFix(projectId, fingerprint)

  const follower = { ...fix, close: () => {} }
  const key = keyOf(projectId, fingerprint)
  const finishedCallIds = new Set<string>()
  followed.set(key, follower)

  const settle = (failed: boolean) => {
    if (followed.get(key) !== follower) return
    followed.delete(key)
    const { state } = follower
    const error =
      state.error ?? (failed ? { code: 'network', message: '' } : null)
    let transcript = cancelPendingToolCalls(state.transcript)
    const last = transcript.at(-1)
    if (!error && !state.stoppedByUser && last?.role === 'assistant') {
      transcript = [
        ...transcript.slice(0, -1),
        { ...last, durationMs: Math.max(1000, Date.now() - startedAt) },
      ]
      recordLastCompletedFix(projectId, summary)
    }
    saveStoredFix(projectId, {
      ...view,
      entryId,
      fingerprint,
      transcript,
      running: false,
      error,
      updatedAt: Date.now(),
    })
    window.dispatchEvent(
      new CustomEvent('aiAssist:suggestDone', { detail: { entryId } })
    )
  }

  follower.close = connectRunStream({
    runId,
    projectId,
    since: fix.seq,
    // Without an editor compiler the server builds the project itself
    passive: !fixCompiler,
    onEvent: (event, seq) => {
      follower.seq = Math.max(follower.seq, seq)
      follower.state = reduceAgentEvent(follower.state, event)
      if (event.type === 'toolCallFinished') {
        finishedCallIds.add(event.id)
        dispatchAiEditHighlight(event.name || '', event.result)
      } else if (event.type === 'awaitingCompile') {
        const compiler = getFixCompiler()
        if (!compiler) {
          // The PDF pane was closed since: end the server's wait for it
          void submitBackgroundCompile(projectId, runId, event.id, {
            status: 'still-building',
            errors: [],
            warnings: [],
          }).catch(() => {})
          return
        }
        answerCompileRequest({
          projectId,
          runId,
          id: event.id,
          clean: event.clean,
          getHandle: () => getFixCompiler() ?? compiler,
          stillWanted: () => !finishedCallIds.has(event.id),
        })
      }
    },
    onDone: () => settle(false),
    onError: () => settle(true),
  })
}
