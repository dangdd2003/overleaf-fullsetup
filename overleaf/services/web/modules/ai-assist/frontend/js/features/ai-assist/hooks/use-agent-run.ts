import { resolveChatModel } from '../provider-store'
import { useCallback, useContext, useEffect, useRef, useState } from 'react'
import { UserSettingsContext } from '@/shared/context/user-settings-context'
import { ProjectContext } from '@/shared/context/project-context'
import { applyLiveSettingsUpdate } from '../agent/live-settings-updater'
import { debugConsole } from '@/utils/debugging'
import { AiAssistant } from '../assistant'
import {
  hasConsented,
  isWebToolsAvailable,
  recordConsent,
} from '../provider-store'
import { isConnectorsEnabled } from '../connectors/api'
import { getChatConnectorIds } from '../connectors/chat-selection'
import { type ProviderSettings } from '../providers/types'
import { type ChatModel, getStoredChatModel } from '../agent/chat-history-client'
import { useProjectHandle } from '../agent/use-project-handle'
import { locateAnchorInText } from '../agent/latex-matcher'
import {
  TranscriptEntry,
} from '../agent/agent-messages'
import {
  AgentEvent,
  ApprovalContext,
  ApprovalDecision,
  dispatchAiEditHighlight,
} from '../agent/agent-events'
import { AgentMode } from '../agent/agent-mode'
import { toolGroupAllowed } from '../agent/tool-switch'
import {
  AgentState,
  emptyAgentState,
  reduceAgentEvent,
  cancelPendingToolCalls,
  countTrailingPendingUserEntries,
  withoutLiveReply,
} from '../agent/agent-state'
import {
  startBackgroundRun,
  connectRunStream,
  stopBackgroundRun,
  approveBackgroundEdit,
  submitBackgroundCompile,
  getStoredActiveRunChatId,
  getStoredActiveRunId,
  getStoredActiveRunStartedAt,
  setStoredActiveRunId,
  setBackgroundRunMode,
  sendBackgroundRunMessage,
  takeBackRunMessage,
  sendRunMessageNow,
  setDetachedRun,
} from '../agent/background/background-run-client'
import { followDetachedRun } from '../agent/background/detached-run-follower'
import {
  saveConversation,
  withFailure,
  withoutFailure,
} from '../agent/conversation-store'
import { dispatchPdfResultHighlights } from '../pdf/result-highlights'

const REPLAY_SETTLE_MS = 250
// How long a message a finishing run turned away waits for that run's last
// events before the next run starts anyway
const RUN_END_WAIT_MS = 10_000
// How long a stopped run is followed for the events it sent before it saw
// the stop
const STOP_WAIT_MS = 5_000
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

export function useAgentRun({
  source,
  cacheKey,
  initialTranscript,
  initialMode,
  chatId,
  chatModel,
}: {
  source?: 'suggest-fix'
  cacheKey?: string
  initialTranscript?: TranscriptEntry[]
  initialMode?: AgentMode
  chatId?: string
  chatModel?: 'fast' | 'advanced'
}) {
  const [state, setState] = useState<AgentState>(() =>
    emptyAgentState(initialTranscript ?? [], initialMode ?? 'manual')
  )
  const [needsConsent, setNeedsConsent] = useState(false)
  const [modeUpdating, setModeUpdating] = useState(false)
  const [modeUpdateFailed, setModeUpdateFailed] = useState(false)
  // A run followed from part-way through is still sending what it had
  // already written, which is shown at once rather than animated again
  const [catchingUp, setCatchingUp] = useState(false)
  const isFix = source === 'suggest-fix'
  const startGeneration = useRef(0)
  const currentRunIdRef = useRef<string | null>(null)
  // A run whose Stop did not reach the server, so that Stop can be tried again
  const unstoppedRunIdRef = useRef<string | null>(null)
  // The last event of the followed run that the transcript holds
  const lastSeqRef = useRef(0)
  const streamCleanupRef = useRef<(() => void) | null>(null)
  const callMapRef = useRef<Map<string, string>>(new Map())
  const chatModelRef = useRef(chatModel)
  chatModelRef.current = chatModel
  const chatIdRef = useRef(chatId)
  chatIdRef.current = chatId

  const [approvalContext, setApprovalContext] =
    useState<ApprovalContext | null>(null)

  const userSettingsContext = useContext(UserSettingsContext)
  const projectContext = useContext(ProjectContext)
  const projectId = cacheKey || 'default'

  const userSettingsContextRef = useRef(userSettingsContext)
  userSettingsContextRef.current = userSettingsContext
  const projectContextRef = useRef(projectContext)
  projectContextRef.current = projectContext
  const projectIdRef = useRef(projectId)
  projectIdRef.current = projectId
  /**
   * `run` is memoised without `state` in its dependencies, so reading
   * `state.mode` inside it returns whichever mode was current when the callback
   * was last rebuilt — usually the default. That is what made Accept edits
   * intermittently still ask for approval: the panel showed the new mode while
   * the run had been started in the old one. The ref is always current.
   */
  const modeRef = useRef(state.mode)
  modeRef.current = state.mode
  const activeModelRoleRef = useRef<'fast' | 'advanced' | null>(null)
  const activeFallbackFromRef = useRef<'advanced' | null>(null)
  const pendingModeRef = useRef<{ mode: AgentMode; resolve: () => void } | null>(null)
  const pendingApprovalRef = useRef(state.pendingApproval)
  pendingApprovalRef.current = state.pendingApproval

  const handle = useProjectHandle()
  const handleRef = useRef(handle)
  handleRef.current = handle
  const requestedCompileIdsRef = useRef<Set<string>>(new Set())
  const finishedCallIdsRef = useRef<Set<string>>(new Set())

  // Settles once the followed run's stream has delivered its last event. A
  // message the run turned away because it was finishing waits on this, so
  // the run's final reply lands before the next run starts.
  const runEndRef = useRef<{
    promise: Promise<void>
    settle: () => void
  } | null>(null)
  const followRunEnd = useCallback(() => {
    runEndRef.current?.settle()
    let resolve = () => {}
    const record = {
      promise: new Promise<void>(done => {
        resolve = done
      }),
      settle: () => {
        resolve()
        if (runEndRef.current === record) runEndRef.current = null
      },
    }
    runEndRef.current = record
    return record.settle
  }, [])
  const whenRunEnded = useCallback(async (waitMs: number = RUN_END_WAIT_MS) => {
    const ended = runEndRef.current?.promise
    if (!ended) return
    await Promise.race([
      ended,
      new Promise<void>(resolve => window.setTimeout(resolve, waitMs)),
    ])
    // The last events are reduced in a state update; let it render, so a
    // caller reading the transcript next reads them
    await new Promise<void>(resolve => window.setTimeout(resolve, 0))
  }, [])

  const handleStreamEvent = useCallback((event: AgentEvent) => {
    if (event.type === 'modeChanged') {
      const pending = pendingModeRef.current
      if (pending?.mode === event.mode) pending.resolve()
      modeRef.current = event.mode
    }
    if (event.type === 'toolCallStarted') {
      const { id, name } = event
      if (id && name) {
        callMapRef.current.set(id, name)
      }
    }
    if (event.type === 'toolCallFinished') {
      const name = event.name || callMapRef.current.get(event.id) || ''
      const result = event.result as any
      dispatchPdfResultHighlights(result)
      if (result && result.status === 'applied') {
        const mode = event.mode || modeRef.current || 'manual'
        dispatchAiEditHighlight(name, result, mode)
        if (result.updatedSettings) {
          try {
            applyLiveSettingsUpdate(name, result.updatedSettings, {
              userSettingsContext: userSettingsContextRef.current,
              projectContext: projectContextRef.current,
              projectId: projectIdRef.current,
            })
          } catch (err) {
            debugConsole.warn('Failed to apply live settings update:', err)
          }
        }
      }
    }
    if (event.type === 'awaitingApproval') {
      const callId = event.id
      // Context is tagged with its call, so a late line lookup for an
      // earlier call never relabels the card that is showing now.
      const setForCall = (context: ApprovalContext) =>
        setApprovalContext(current =>
          current?.callId === callId ? { ...current, ...context } : current
        )
      setApprovalContext({ callId })
      if (event.kind === 'connector' || event.kind === 'connectorAuth') {
        setForCall({ kind: event.kind, connector: event.connector })
      } else if (event.comment) {
        setForCall({ kind: event.kind, comment: event.comment })
      } else if (event.file) {
        setForCall({ kind: event.kind, file: event.file })
      } else if (event.edit) {
        const edit = event.edit
        setForCall({ edit })
        if (typeof edit?.startLine === 'number' && edit.startLine > 0) {
          setForCall({ startLine: edit.startLine })
        } else if (edit?.path) {
          handleRef.current
            .readFile(edit.path)
            .then(res => {
              const lines = res?.lines
              const text = Array.isArray(lines) ? lines.join('\n') : ''
              const match = locateAnchorInText(text, edit.oldText)
              if (match) {
                const anchor = match.anchor
                const idx = text.indexOf(anchor)
                if (idx !== -1) {
                  const line = text.slice(0, idx).split('\n').length
                  setForCall({ startLine: line })
                  return
                }
              }
              const idx = edit.oldText
                ? text.indexOf(edit.oldText)
                : text.length
              if (idx !== -1) {
                const line = text.slice(0, idx).split('\n').length
                setForCall({ startLine: line })
              } else {
                setForCall({ startLine: 1 })
              }
            })
            .catch(() => {
              setForCall({ startLine: 1 })
            })
        }
      }
    }
    if (event.type === 'toolCallFinished') {
      finishedCallIdsRef.current.add(event.id)
    }
    if (event.type === 'awaitingCompile') {
      const { id, clean } = event
      const runId = currentRunIdRef.current
      if (runId && !requestedCompileIdsRef.current.has(id)) {
        requestedCompileIdsRef.current.add(id)
        // A reconnect replays the run from the start, where a request that was
        // already answered is followed by its toolCallFinished. Give that a
        // moment to arrive so an old request does not start a real compile.
        window.setTimeout(() => {
          if (finishedCallIdsRef.current.has(id)) return
          if (currentRunIdRef.current !== runId) return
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
          handleRef.current
            .compile({ clean })
            .catch(() => ({ status: 'failure', errors: [], warnings: [] }))
            .then(outcome =>
              submitBackgroundCompile(projectIdRef.current, runId, id, {
                ...outcome,
                rawLog: handleRef.current.lastCompile()?.rawLog ?? null,
              })
            )
            .catch(() => {})
            .finally(() => {
              ownedCompileClaims.delete(claimKey)
            })
        }, REPLAY_SETTLE_MS)
      }
    }
    setState(current => reduceAgentEvent(current, event))
  }, [])

  const onRunEvent = useCallback(
    (event: AgentEvent, seq: number) => {
      if (seq > lastSeqRef.current) lastSeqRef.current = seq
      handleStreamEvent(event)
    },
    [handleStreamEvent]
  )

  const onDecision = useCallback(
    async (decision: ApprovalDecision) => {
      const pending = pendingApprovalRef.current
      if (!pending || pending !== state.pendingApproval || decision.id !== pending.id) {
        throw new Error('This approval is no longer pending.')
      }
      const runId = currentRunIdRef.current
      // The server matches decisions to a tool call, not just a run. Keep the
      // card available on transport errors instead of optimistically hiding it.
      if (runId) {
        if (decision.accepted && pending.edit && pending.edit.action !== 'create' && pending.edit.toolName !== 'create_file') {
          const ready = await handleRef.current.prepareFileForServerEdit?.(pending.edit.path)
          if (!ready || currentRunIdRef.current !== runId || pendingApprovalRef.current !== pending) {
            throw new Error('The reviewed document is no longer ready in this editor.')
          }
        }
        await approveBackgroundEdit(runId, { ...decision, id: pending.id })
      } else {
        throw new Error('This approval is no longer connected to a run.')
      }
      if (currentRunIdRef.current === runId) {
        setState(current => current.pendingApproval === pending
          ? { ...current, pendingApproval: null } : current)
      }
    },
    [state.pendingApproval]
  )

  /**
   * Sends a message into the run that is already going.
   *
   * Returns false when there is no live chat to take it — no run id, a log fix, or a run that finished between the
   * user typing and pressing send. The caller starts a normal run instead.
   */
  const queueMessage = useCallback(
    async (entry: TranscriptEntry): Promise<boolean> => {
      const runId = currentRunIdRef.current
      if (!runId || isFix || entry.role !== 'user') return false
      const accepted = await sendBackgroundRunMessage(
        projectIdRef.current,
        runId,
        {
          id: entry.id,
          text: entry.text,
          contextText: entry.contextText,
          commandText: entry.commandText,
          command: entry.command,
          webSearchEnabled: entry.webSearchEnabled ?? false,
        }
      ).catch(() => false)
      return accepted
    },
    [isFix]
  )

  /**
   * Takes back a message `queueMessage` handed to the run, as Claude Code lets
   * you take back what you queued. True when the run will not read it: it was
   * removed, or the run has ended. In that case its events have all arrived
   * by the time this returns, so the caller can tell from the entry whether
   * the run read it after all.
   */
  const unqueueMessage = useCallback(
    async (id: string): Promise<boolean> => {
      const runId = currentRunIdRef.current
      if (!runId) return true
      const outcome = await takeBackRunMessage(
        projectIdRef.current,
        runId,
        id
      ).catch(() => 'read' as const)
      if (outcome === 'ended') {
        await whenRunEnded()
        return true
      }
      return outcome === 'removed'
    },
    [whenRunEnded]
  )

  /**
   * Has the run answer a message `queueMessage` handed it now, instead of
   * after the reply it is writing. A message it has read, or a run that has
   * ended, needs nothing more: its events say what became of the message.
   */
  const sendQueuedNow = useCallback(async (id: string): Promise<void> => {
    const runId = currentRunIdRef.current
    if (!runId) return
    await sendRunMessageNow(projectIdRef.current, runId, id).catch(err => {
      debugConsole.warn('Failed to send the queued message now:', err)
    })
  }, [])

  const setMode = useCallback((mode: AgentMode) => {
    const runId = currentRunIdRef.current
    if (!runId) {
      // Before the re-render, so a send in the same tick uses the new mode.
      setModeUpdateFailed(false)
      modeRef.current = mode
      setState(current => ({ ...current, mode }))
      return Promise.resolve(true)
    }
    // A live run's stream, not the HTTP response, confirms its actual mode.
    if (pendingModeRef.current) return Promise.resolve(false)
    setModeUpdating(true)
    setModeUpdateFailed(false)
    const update = (async () => {
      let resolveEvent!: () => void
      const confirmed = new Promise<boolean>(resolve => {
        resolveEvent = () => resolve(true)
      })
      const pending = { mode, resolve: resolveEvent }
      pendingModeRef.current = pending
      let timer: ReturnType<typeof setTimeout> | undefined
      const timeout = new Promise<boolean>(resolve => {
        timer = setTimeout(() => resolve(false), 10_000)
      })
      const failed = setBackgroundRunMode(projectIdRef.current, runId, mode)
        .then(() => new Promise<boolean>(() => {}))
        .catch(err => {
          debugConsole.warn('Failed to set background run mode:', err)
          return false
        })
      const result = await Promise.race([confirmed, failed, timeout])
      clearTimeout(timer)
      if (pendingModeRef.current === pending) pendingModeRef.current = null
      const succeeded = result && currentRunIdRef.current === runId
      setModeUpdating(false)
      if (currentRunIdRef.current === runId) setModeUpdateFailed(!succeeded)
      return succeeded
    })()
    return update
  }, [])

  const stop = useCallback(async () => {
    const runId = currentRunIdRef.current ?? unstoppedRunIdRef.current
    const cleanup = streamCleanupRef.current
    const end = runEndRef.current
    currentRunIdRef.current = null
    unstoppedRunIdRef.current = null
    const generation = ++startGeneration.current
    const isStored = !isFix && getStoredActiveRunId(projectId) === runId
    const startedAt = getStoredActiveRunStartedAt(projectId) ?? undefined
    const runChatId = getStoredActiveRunChatId(projectId) ?? undefined
    if (isStored) setStoredActiveRunId(projectId, null)
    let isUnstopped = false
    setApprovalContext(null)
    setState(current => ({
      ...current,
      running: false,
      stoppedByUser: true,
      pendingApproval: null,
      error: null,
    }))
    if (runId) {
      await stopBackgroundRun(runId).catch(err => {
        debugConsole.warn('Failed to stop the background run:', err)
        isUnstopped = true
      })
      // Events the run sent before it saw the stop are still arriving, among
      // them results of tools it had already run and sent to the provider.
      // The next run is rebuilt from this transcript, so it needs them to
      // send the same messages and read them from the cache. The run ends
      // its stream once it has stopped; a send waits on that too.
      await whenRunEnded(STOP_WAIT_MS)
      // It ended all the same
      if (end && runEndRef.current !== end) isUnstopped = false
    }
    // A chat opened meanwhile follows a run of its own, which is left alone
    if (streamCleanupRef.current !== cleanup) return
    streamCleanupRef.current?.()
    streamCleanupRef.current = null
    runEndRef.current?.settle()
    // Another start or Stop has taken over since
    if (generation !== startGeneration.current) isUnstopped = false
    if (isUnstopped) {
      unstoppedRunIdRef.current = runId
      // As it may still be going, a reload follows it again
      if (isStored) setStoredActiveRunId(projectId, runId, startedAt, runChatId)
    }
    setState(current => ({
      ...current,
      transcript: cancelPendingToolCalls(current.transcript),
      ...(isUnstopped
        ? {
            stoppedByUser: false,
            error: {
              code: 'stopFailed',
              message: 'The run could not be stopped.',
            },
          }
        : {}),
    }))
  }, [projectId, isFix, whenRunEnded])

  const startServerRun = useCallback(
    (
      runChatId: string | undefined,
      payload: TranscriptEntry[],
      mode: AgentMode,
      assistantSettings: ProviderSettings,
      runModel: ChatModel | undefined,
      compact?: { trigger: 'manual' | 'auto'; instructions?: string },
      modelOverride?: 'fast' | 'advanced'
    ) => {
      const connectorIds = !isFix && isConnectorsEnabled() && toolGroupAllowed('connectorTools')
        ? getChatConnectorIds(runChatId) ?? undefined
        : []
      return startBackgroundRun({
        projectId,
        // An earlier failure is for the panel, never for the model
        transcript: withoutFailure(payload),
        providerSettings: assistantSettings,
        webSearchEnabled: isFix
          ? isWebToolsAvailable()
          : [...payload].reverse().find(entry => entry.role === 'user')?.webSearchEnabled ?? false,
        chatModel: isFix ? undefined : runModel,
        ...(modelOverride ? { modelOverride } : {}),
        mode: isFix ? 'manual' : mode,
        ...(isFix ? { source } : { chatId: runChatId, connectorIds }),
        trackActive: false,
        ...(compact
          ? {
              kind: 'compact' as const,
              trigger: compact.trigger,
              instructions: compact.instructions,
            }
          : {}),
      })
    },
    [projectId, source, isFix]
  )

  const run = useCallback(
    async (
      input: TranscriptEntry[],
      overrides: {
        /** A `/compact` run: summarizes the chat, no tools, no reply. */
        compact?: { trigger: 'manual' | 'auto'; instructions?: string }
        /** Per-request model override (e.g. "Try with Fast") without altering saved settings. */
        modelOverride?: 'fast' | 'advanced'
      } = {}
    ): Promise<boolean | undefined> => {
      // A new attempt: the failure the chat ended on no longer stands
      const transcript = withoutFailure(input)
      const compact = overrides.compact
      const modelOverride = overrides.modelOverride
      // The chat this run belongs to. The panel may move to another chat while
      // the run is being started; the run then carries on for this one.
      const runChatId = chatIdRef.current
      const leftChat = () => chatIdRef.current !== runChatId
      // Capture metadata and routing together, before stopping any previous
      // run. A switch during that await must not mix two models in one request.
      const requestedModel = modelOverride ?? (isFix ? 'advanced' : chatModelRef.current)
      const runModel = modelOverride === 'fast' ? 'fast' : resolveChatModel(requestedModel)
      const fallbackFrom =
        (isFix || chatModelRef.current !== 'fast') && runModel === 'fast'
          ? 'advanced'
          : null
      activeModelRoleRef.current = runModel
      activeFallbackFromRef.current = fallbackFrom
      const assistant = AiAssistant.fromStoredSettings(runModel)
      if (!assistant) {
        // The caller already shows the run as going
        if (leftChat()) return
        setState(current => ({
          ...current,
          transcript,
          running: false,
          error: { code: 'noProvider', message: 'No AI provider is available.' },
        }))
        return
      }
      if (!hasConsented()) {
        if (leftChat()) return
        // Commit the transcript now, replacing the caller's optimistic entry,
        // so allowing consent resumes this exact run rather than re-sending
        // the prompt as a second copy.
        setState(current => ({ ...current, transcript, running: false }))
        setNeedsConsent(true)
        return
      }

      // One run per conversation. A second send is a new intent, not a continuation.
      const stopping = currentRunIdRef.current ? stop() : null
      const generation = ++startGeneration.current
      if (stopping) await stopping
      if (generation !== startGeneration.current) return

      window.dispatchEvent(new CustomEvent('aiAssist:agentReadSelection'))

      // A message still waiting its turn in the panel's send queue is shown
      // but not sent: it goes to the run when the queue reaches it.
      const payload = transcript.filter(
        entry => !(entry.role === 'user' && entry.pending)
      )

      if (!leftChat()) {
        setState(current => ({
          ...current,
          transcript,
          running: true,
          // Shown at once: the run's compactStarted event confirms it
          compacting: compact
            ? { trigger: compact.trigger, phase: 'masking' }
            : null,
          retrying: null,
          stoppedByUser: false,
          error: null,
        }))
        // A reload during the run replays only the reply, so the message it
        // answers has to be in the saved chat already
        if (!isFix && runChatId) {
          saveConversation(projectId, runChatId, transcript)
        }
      }

      try {
        const mode = modeRef.current
        const runId = await startServerRun(
          runChatId,
          payload,
          mode,
          assistant.settings,
          // A fallback is left to the server, so the run records it
          fallbackFrom ?? runModel,
          compact,
          modelOverride
        )
        // Stop, unmount, or another start can win the race with the POST.
        // Its late response belongs to neither the panel nor the next run.
        if (generation !== startGeneration.current) {
          await stopBackgroundRun(runId).catch(() => {})
          return
        }
        if (leftChat()) {
          // Its chat was left while the request was out: the run goes on in
          // parallel, off screen, and must not stream into the chat now shown
          if (runChatId) {
            const startedAt = Date.now()
            setDetachedRun(projectId, runChatId, { runId, startedAt })
            followDetachedRun({
              projectId,
              chatId: runChatId,
              runId,
              startedAt,
              transcript,
              mode,
            })
          }
          return
        }
        if (!isFix) setStoredActiveRunId(projectId, runId, Date.now(), runChatId)
        currentRunIdRef.current = runId
        lastSeqRef.current = 0
        const runEnded = followRunEnd()

        streamCleanupRef.current?.()
        streamCleanupRef.current = connectRunStream({
          runId,
          projectId,
          onEvent: (event, seq) => {
            onRunEvent(
              fallbackFrom === 'advanced' &&
                (event.type === 'contextUsage' || event.type === 'error') &&
                !event.fallbackFrom
                ? { ...event, fallbackFrom: 'advanced' }
                : event,
              seq
            )
            if (
              fallbackFrom === 'advanced' &&
              (event.type === 'text' ||
                event.type === 'thinking' ||
                event.type === 'toolCallStarted')
            ) {
              setState(current => {
                const at =
                  current.transcript.length -
                  1 -
                  countTrailingPendingUserEntries(current.transcript)
                const entry = current.transcript[at]
                if (
                  !entry ||
                  entry.role !== 'assistant' ||
                  entry.fallbackFrom === 'advanced'
                ) {
                  return current
                }
                const next = [...current.transcript]
                next[at] = { ...entry, fallbackFrom: 'advanced' }
                return { ...current, transcript: next }
              })
            }
          },
          onDone: () => {
            runEnded()
            if (currentRunIdRef.current !== runId) return
            currentRunIdRef.current = null
            setApprovalContext(null)
            if (!isFix && getStoredActiveRunId(projectId) === runId) setStoredActiveRunId(projectId, null)
            setState(current => ({
              ...current,
              running: false,
              pendingApproval: null,
              transcript: cancelPendingToolCalls(current.transcript),
            }))
          },
          onError: (_err, { gone }) => {
            runEnded()
            if (currentRunIdRef.current !== runId) return
            currentRunIdRef.current = null
            setApprovalContext(null)
            // A run that may still be going keeps its id for a reload
            if (isFix && !gone) void stopBackgroundRun(runId).catch(() => {})
            if (!isFix && gone && getStoredActiveRunId(projectId) === runId) setStoredActiveRunId(projectId, null)
            setState(current => ({
              ...current,
              running: false,
              pendingApproval: null,
              transcript: cancelPendingToolCalls(current.transcript),
              error: current.error ?? {
                code: 'network',
                message: 'Connection to AI background run failed.',
                ...(activeModelRoleRef.current
                  ? { modelRole: activeModelRoleRef.current }
                  : {}),
                ...(activeFallbackFromRef.current
                  ? { fallbackFrom: activeFallbackFromRef.current }
                  : {}),
              },
            }))
          },
        })
        // Followed on screen: the caller can wait on its end (whenRunEnded)
        return true
      } catch (err: any) {
        if (leftChat() || generation !== startGeneration.current) return
        setState(current => ({
          ...current,
          running: false,
          compacting: null,
          // A refused compaction says why (chatBusy)
          error: {
            code: compact
              ? (err?.code ?? 'compactFailed')
              : err?.code === 'aiCreditsExhausted'
                ? 'aiCreditsExhausted'
                : 'runFailed',
            message: err.message,
            ...(activeModelRoleRef.current
              ? { modelRole: activeModelRoleRef.current }
              : {}),
            ...(activeFallbackFromRef.current
              ? { fallbackFrom: activeFallbackFromRef.current }
              : {}),
          },
        }))
      }
    },
    [
      isFix,
      projectId,
      onRunEvent,
      stop,
      followRunEnd,
      startServerRun,
    ]
  )

  /**
   * Stops following the run without stopping it: the server carries on, and
   * `attach` picks it up again from `seq`, the last event the transcript
   * holds. Null if no run is live.
   */
  const detach = useCallback((): { runId: string; seq: number } | null => {
    if (isFix) return null
    const runId = currentRunIdRef.current
    currentRunIdRef.current = null
    streamCleanupRef.current?.()
    streamCleanupRef.current = null
    runEndRef.current?.settle()
    setApprovalContext(null)
    setCatchingUp(false)
    setStoredActiveRunId(projectId, null)
    return runId ? { runId, seq: lastSeqRef.current } : null
  }, [projectId, isFix])

  /**
   * Follows a run of the chat on screen. From `since`, the last event the
   * transcript holds, it carries on from there. From 0, as after a reload,
   * the run is replayed: the unfinished reply shown is dropped once the
   * replay begins and rebuilt from it, and kept if nothing comes back.
   */
  const attach = useCallback(
    (
      runId: string,
      {
        startedAt,
        since = 0,
        chatId: runChatId = chatIdRef.current,
      }: { startedAt?: number; since?: number; chatId?: string } = {}
    ) => {
      if (isFix || currentRunIdRef.current === runId) return
      streamCleanupRef.current?.()
      currentRunIdRef.current = runId
      lastSeqRef.current = since
      const runEnded = followRunEnd()
      const pending = pendingApprovalRef.current
      if (pending) {
        if (pending.kind === 'connector' || pending.kind === 'connectorAuth') {
          setApprovalContext({
            callId: pending.id,
            kind: pending.kind,
            connector: pending.connector,
          })
        } else if (pending.comment) {
          setApprovalContext({
            callId: pending.id,
            kind: pending.kind,
            comment: pending.comment,
          })
        } else if (pending.file) {
          setApprovalContext({
            callId: pending.id,
            kind: pending.kind,
            file: pending.file,
          })
        } else if (pending.edit) {
          setApprovalContext({
            callId: pending.id,
            edit: pending.edit,
            startLine: pending.edit.startLine,
          })
        }
      }
      setStoredActiveRunId(projectId, runId, startedAt, runChatId)
      setState(current => ({
        ...current,
        running: true,
        error: null,
        transcript: withoutFailure(current.transcript),
      }))
      setCatchingUp(true)
      let replaying = since === 0
      const finish = () => {
        runEnded()
        if (currentRunIdRef.current !== runId) return
        setCatchingUp(false)
        currentRunIdRef.current = null
        setApprovalContext(null)
        setStoredActiveRunId(projectId, null)
        setState(current => ({
          ...current,
          running: false,
          pendingApproval: null,
          transcript: cancelPendingToolCalls(current.transcript),
        }))
      }
      streamCleanupRef.current = connectRunStream({
        runId,
        projectId,
        since,
        onEvent: (event, seq) => {
          if (replaying) {
            replaying = false
            setState(current => ({
              ...current,
              transcript: withoutLiveReply(current.transcript),
            }))
          }
          onRunEvent(event, seq)
        },
        onCaughtUp: () => {
          if (currentRunIdRef.current === runId) setCatchingUp(false)
        },
        onDone: finish,
        onError: (_err, { gone }) => {
          runEnded()
          if (currentRunIdRef.current !== runId) return
          setCatchingUp(false)
          currentRunIdRef.current = null
          setApprovalContext(null)
          // A run that may still be going keeps its id for a reload
          if (gone) setStoredActiveRunId(projectId, null)
          setState(current => ({
            ...current,
            running: false,
            pendingApproval: null,
            transcript: cancelPendingToolCalls(current.transcript),
            error: current.error ?? {
              code: 'network',
              message: 'Connection to AI background run failed.',
            },
          }))
        },
      })
    },
    [onRunEvent, projectId, isFix, followRunEnd]
  )

  /**
   * Starts a run for a chat that is no longer on screen: a message sent just
   * before its chat was left. The run goes on in parallel with the chat now
   * shown and is followed off screen, so its reply reaches the chat's history.
   */
  const runDetached = useCallback(
    async (
      runChatId: string,
      transcript: TranscriptEntry[],
      mode: AgentMode
    ) => {
      const chosenModel = getStoredChatModel(projectId, runChatId)
      const runModel = resolveChatModel(chosenModel)
      const assistant = AiAssistant.fromStoredSettings(runModel)
      if (isFix || !assistant || !hasConsented()) return
      const payload = transcript
      const runId = await startServerRun(
        runChatId,
        payload,
        mode,
        assistant.settings,
        runModel
      )
      const startedAt = Date.now()
      setDetachedRun(projectId, runChatId, { runId, startedAt })
      followDetachedRun({
        projectId,
        chatId: runChatId,
        runId,
        startedAt,
        transcript: payload,
        mode,
      })
    },
    [projectId, isFix, startServerRun]
  )

  // However a run failed, the chat keeps that it did, for when it is reopened
  useEffect(() => {
    if (state.running || !state.error) return
    setState(current => {
      if (current.running) return current
      const transcript = withFailure(current.transcript, current.error)
      return transcript === current.transcript
        ? current
        : { ...current, transcript }
    })
  }, [state.running, state.error])

  // Reconnect on mount if a background run is in progress
  useEffect(() => {
    if (isFix) return
    const activeRunId = getStoredActiveRunId(projectId)
    if (activeRunId) {
      const startedAt = getStoredActiveRunStartedAt(projectId) ?? undefined
      const owner = getStoredActiveRunChatId(projectId)
      if (owner && chatIdRef.current && owner !== chatIdRef.current) {
        // The run of another chat (one left in another tab, say) goes on off
        // screen, never streamed into the chat that is open now
        setStoredActiveRunId(projectId, null)
        setDetachedRun(projectId, owner, {
          runId: activeRunId,
          startedAt: startedAt ?? Date.now(),
        })
      } else {
        attach(activeRunId, { startedAt })
      }
    }
    return () => {
      streamCleanupRef.current?.()
      streamCleanupRef.current = null
      // Otherwise attach would see this run as already followed and skip the
      // reattach when the effect runs again (e.g. remount)
      currentRunIdRef.current = null
    }
  }, [attach, projectId, isFix])

  const allowConsent = useCallback(() => {
    recordConsent()
    setNeedsConsent(false)
  }, [])

  return {
    state,
    setState,
    mode: state.mode,
    modeUpdating,
    modeUpdateFailed,
    setMode,
    chatTitle: state.chatTitle,
    isTitleGenerated: state.isTitleGenerated,
    queueMessage,
    unqueueMessage,
    sendQueuedNow,
    whenRunEnded,
    running: state.running,
    error: state.error,
    handle,
    approvalContext,
    run,
    runDetached,
    catchingUp,
    stop,
    detach,
    attach,
    onDecision,
    needsConsent,
    allowConsent,
  }
}
