import HoverHint from '@/shared/components/hover-hint'
import {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import getMeta from '@/utils/meta'
import { useTranslation } from 'react-i18next'
import useEventListener from '@/shared/hooks/use-event-listener'
import OLButton from '@/shared/components/ol/ol-button'
import MaterialIcon from '@/shared/components/material-icon'
import { ProjectContext } from '@/shared/context/project-context'
import { useAgentRun } from '../hooks/use-agent-run'
import { buildFixTranscript } from '../agent/fix-run'
import { cancelPendingToolCalls, emptyAgentState } from '../agent/agent-state'
import { collectWebSources } from '../agent/web-sources'
import {
  getStoredFix,
  saveStoredFix,
  buildLogEntryFingerprint,
  recordLastCompletedFix,
} from '../agent/fix-store'
import {
  TranscriptEntry,
  blocksForEntry,
  prepareTranscriptForRetry,
} from '../agent/agent-messages'
import { readSettings } from '../provider-store'
import { canOfferTryWithFast } from '../providers/model-fallback'
import { RequestFailureActions, UsingFastBadge } from './retry-status'
import { renderFixHandoff } from '../agent/context/fix-handoff'
import { requestChatHandoff } from '../agent/chat-handoff'
import { useChatBusy } from '../agent/chat-activity'
import { useAiDock } from '../hooks/use-ai-dock'
import { partitionBlocks } from './agent/agent-message'
import { SubresultGroup } from './agent/subresult-group'
import { AgentStatusLine } from './agent/agent-status-line'
import { MarkdownContent } from './agent/markdown-content'
import { isFixableLevel } from '../log-entry-levels'
import { AiAssistant } from '../assistant'
import { takePendingSuggestFix } from '../agent/suggest-fix-pending'
import { buildFixContext, FixContext, fixCheckOf } from '../agent/fix-context'
import {
  followFix,
  isFixFollowed,
  takeFollowedFix,
} from '../agent/fix-follower'
import FixCheckNotice from './fix-check-notice'
import AiConsentNotice from './ai-consent-notice'
import '../../../../stylesheets/ai-assist.scss'

type FixLogEntry = {
  id?: string
  key?: string
  file?: string
  line?: number | string | null
  message?: string
  level?: string
  raw?: string | null
}

export default function SuggestFixPanel({
  logEntry,
  forceCollapsed,
}: {
  logEntry?: FixLogEntry
  /**
   * Always start folded, ignoring whatever `collapsed` value the run last
   * persisted. The global "Last suggested fix" banner reopens a fix whose
   * live panel may have been left expanded when its entry disappeared —
   * without this it would resurrect showing the whole conversation instead
   * of the folded summary a stale history entry should start as.
   */
  forceCollapsed?: boolean
}) {
  const { t } = useTranslation()
  const enabled =
    Boolean(getMeta('ol-aiAssistEnabled')) &&
    getMeta('ol-showAiFeatures') === true &&
    (forceCollapsed || isFixableLevel(logEntry?.level))

  const projectContext = useContext(ProjectContext)
  const projectId = projectContext?.projectId || 'default'

  const entryId = logEntry?.key ?? logEntry?.id
  const fileName = logEntry?.file || 'main.tex'
  const cleanFileName = fileName.replace(/^\.?\//, '')
  const displayFileName = fileName.split('/').pop() || fileName
  const lineNum =
    typeof logEntry?.line === 'number'
      ? logEntry.line
      : typeof logEntry?.line === 'string'
        ? parseInt(logEntry.line, 10) || null
        : null

  // The pane opens for warnings as often as errors; calling an overfull hbox
  // an "error" overstates what the build said.
  const entryKind = logEntry?.level === 'warning' ? 'warning' : 'error'

  const fingerprint = useMemo(
    () => buildLogEntryFingerprint(logEntry),
    [logEntry]
  )

  const stored = useMemo(
    () => (entryId ? getStoredFix(projectId, entryId, fingerprint) : null),
    [projectId, entryId, fingerprint]
  )

  const [open, setOpen] = useState(() =>
    forceCollapsed ? true : Boolean(stored?.open)
  )
  const [collapsed, setCollapsed] = useState(() => {
    if (forceCollapsed) return true
    if (stored?.collapsed !== undefined) return stored.collapsed
    // Reopening a fix that already finished in a previous session starts
    // folded, matching Overleaf Cloud's "Last suggested fix" summary; a fix
    // that is still running (or has no history yet) starts expanded.
    return Boolean(
      stored?.transcript && stored.transcript.length > 0 && !stored.running
    )
  })
  const [feedback, setFeedback] = useState<'up' | 'down' | null>(
    () => stored?.feedback ?? null
  )
  // The gap between clicking "Suggest fix" and the request actually going out
  // (building the fix transcript reads the project first) has no signal of
  // its own in AgentState, so it gets a dedicated flag rather than being
  // folded into `running`.
  const [requesting, setRequesting] = useState(false)
  // Set when the user asks to move this entry to the chat while the chat is
  // mid-run. Clears itself the moment the chat frees up, so the warning never
  // outlives the condition it describes.
  const [chatBusyWarning, setChatBusyWarning] = useState(false)

  const { dock, setIsRightOpen } = useAiDock()
  const chatBusy = useChatBusy(projectId)

  useEffect(() => {
    if (!chatBusy) setChatBusyWarning(false)
  }, [chatBusy])

  const {
    state,
    setState,
    running,
    error,
    handle,
    approvalContext,
    run,
    stop,
    attach,
    releaseFix,
    onDecision,
    needsConsent,
    allowConsent,
  } = useAgentRun({
    source: 'suggest-fix',
    cacheKey: projectId,
  })

  const preparing = useRef<AbortController | null>(null)
  // What the build after the fix is compared with: the log before the first
  // attempt, kept for a retry
  const fixContextRef = useRef<FixContext | null>(null)

  // Stamped when a run begins so the status line can count from it; the
  // agent state carries no start time of its own.
  const [runStartedAt, setRunStartedAt] = useState<number | null>(null)
  const [completedRun, setCompletedRun] = useState<{
    durationMs: number
    word?: string
  } | null>(() => {
    const last = stored?.transcript?.at(-1)
    if (last && last.role === 'assistant' && (last as any).durationMs) {
      return {
        durationMs: (last as any).durationMs,
        word: (last as any).statusWord,
      }
    }
    return null
  })

  const isWorking = Boolean(requesting || running)
  const runStartedAtRef = useRef<number | null>(runStartedAt)
  runStartedAtRef.current = runStartedAt
  const prevWorkingRef = useRef(isWorking)
  const waitedMsRef = useRef(0)
  const waitStartRef = useRef<number | null>(null)
  const awaitingUser = Boolean(state.pendingApproval)

  const followRef = useRef<() => boolean>(() => false)
  followRef.current = () => {
    const released = entryId ? releaseFix() : null
    if (!released || !entryId) return false
    followFix({
      ...released,
      projectId,
      state,
      startedAt: (runStartedAt ?? Date.now()) + waitedMsRef.current,
      view: { open, collapsed, feedback },
      summary: {
        entryId,
        fingerprint,
        file: fileName,
        line: lineNum,
        message: logEntry?.message ?? '',
        level: entryKind,
      },
    })
    return true
  }

  // The panel lives inside a compile-log entry, and every recompile replaces
  // the log. A run whose edit is in goes on to report its build, so it is
  // followed off the page; any other has no consumer left and is cancelled.
  useEffect(() => {
    const followed = forceCollapsed
      ? null
      : takeFollowedFix(projectId, fingerprint)
    if (followed) {
      setRunStartedAt(followed.startedAt)
      setState(followed.state)
      attach(followed.runId, { since: followed.seq })
    }
    return () => {
      preparing.current?.abort()
      if (!followRef.current()) void stop()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    if (awaitingUser) {
      waitStartRef.current ??= Date.now()
    } else if (waitStartRef.current !== null) {
      waitedMsRef.current += Date.now() - waitStartRef.current
      waitStartRef.current = null
    }
  }, [awaitingUser])

  const activeWordRef = useRef<string | null>(null)
  const handleWordChange = useCallback((word: string) => {
    activeWordRef.current = word
  }, [])

  useEffect(() => {
    if (isWorking) {
      if (runStartedAtRef.current === null) waitedMsRef.current = 0
      setRunStartedAt(current => current ?? Date.now())
      setCompletedRun(null)
    } else if (prevWorkingRef.current && !isWorking) {
      if (!error && !state.stoppedByUser && !state.pendingApproval && runStartedAtRef.current) {
        const duration = Math.max(
          1000,
          Date.now() - runStartedAtRef.current - waitedMsRef.current
        )
        const word = activeWordRef.current || undefined
        setCompletedRun({ durationMs: duration, word })
        setState(curr => {
          const last = curr.transcript.at(-1)
          if (last && last.role === 'assistant') {
            return {
              ...curr,
              transcript: [
                ...curr.transcript.slice(0, -1),
                { ...last, durationMs: duration, statusWord: word },
              ],
            }
          }
          return curr
        })
      }
      setRunStartedAt(null)
    }
    prevWorkingRef.current = isWorking
  }, [isWorking, error, state.stoppedByUser, state.pendingApproval, setState])

  // Seed state on mount from stored conversation if available
  const seededRef = useRef(false)
  if (
    !seededRef.current &&
    stored?.transcript &&
    stored.transcript.length > 0
  ) {
    seededRef.current = true
    setState({
      ...emptyAgentState(cancelPendingToolCalls(stored.transcript)),
      // Fix panels cancel on unmount; cached tool rows cannot authorize a new run.
      error:
        stored.error ??
        (stored.running && !isFixFollowed(projectId, fingerprint)
          ? { code: 'network', message: '' }
          : null),
    })
  }

  // Persist the transcript, including only decisions confirmed by tool results.
  useEffect(() => {
    if (!entryId) return
    if (state.transcript.length > 0 || open) {
      saveStoredFix(projectId, {
        entryId,
        fingerprint,
        open,
        collapsed,
        transcript: state.transcript,
        running,
        error,
        feedback,
        updatedAt: Date.now(),
      })
    }
  }, [
    projectId,
    entryId,
    fingerprint,
    open,
    collapsed,
    state.transcript,
    running,
    error,
    feedback,
  ])

  const newFixContext = useCallback(
    () =>
      buildFixContext(handle.lastCompile(), {
        level: logEntry?.level,
        message: logEntry?.message,
        file: logEntry?.file,
        line: lineNum,
        raw: logEntry?.raw,
      }),
    [handle, lineNum, logEntry]
  )

  const startRun = useCallback(async (modelOverride?: 'fast' | 'advanced') => {
    if (running || (preparing.current && !preparing.current.signal.aborted)) return
    const controller = new AbortController()
    preparing.current = controller
    setRequesting(true)
    const timer = setTimeout(() => {
      controller.abort()
      setRequesting(false)
      setState(current => ({ ...current, error: { code: 'providerTimeout', message: '' } }))
    }, 30_000)
    controller.signal.addEventListener('abort', () => clearTimeout(timer), { once: true })
    try {
      const compile = handle.lastCompile()
      const others = [
        ...(compile?.errors ?? []).map(e => ({
          level: 'error' as const,
          file: e.file,
          line: e.line,
        })),
        ...(compile?.warnings ?? []).map(w => ({
          level: 'warning' as const,
          file: w.file,
          line: w.line,
        })),
      ].filter(
        entry => !(entry.file === logEntry?.file && entry.line === logEntry?.line)
      )

      const transcript = await buildFixTranscript({
        handle,
        focused: {
          level: logEntry?.level ?? 'error',
          message: logEntry?.message ?? '',
          raw: logEntry?.raw ?? null,
          file: logEntry?.file ?? null,
          line: lineNum,
        },
        others,
      })

      if (controller.signal.aborted) return

      clearTimeout(timer)
      setRequesting(false)
      fixContextRef.current = newFixContext()
      await run(transcript, {
        ...(modelOverride ? { modelOverride } : {}),
        fixContext: fixContextRef.current,
      })
    } catch (err) {
      if (!controller.signal.aborted) {
        setRequesting(false)
        setState(current => ({ ...current, running: false, error: {
          code: 'network', message: err instanceof Error ? err.message : '',
        } }))
      }
    } finally {
      clearTimeout(timer)
      if (preparing.current === controller) preparing.current = null
    }
  }, [handle, lineNum, logEntry, newFixContext, run, running, setState])

  const onSuggestFix = useCallback(
    async (event: Event) => {
      const detail = (event as CustomEvent<{ entryId?: string }>).detail ?? {}
      // A hidden panel must never start a run the user cannot see.
      if (!enabled || !entryId || detail.entryId !== entryId) return
      takePendingSuggestFix(entryId)
      if (!Boolean(AiAssistant.fromStoredSettings())) return
      setOpen(true)
      setCollapsed(false)
      setFeedback(null)
      await startRun()
    },
    [enabled, entryId, startRun]
  )

  useEventListener('aiAssist:suggestFix', onSuggestFix)

  useEffect(() => {
    if (!enabled || !entryId || !takePendingSuggestFix(entryId)) return
    if (!Boolean(AiAssistant.fromStoredSettings())) return
    setOpen(true)
    setCollapsed(false)
    setFeedback(null)
    void startRun()
  }, [enabled, entryId, startRun])

  const handleRetry = useCallback(
    async (modelOverride?: 'fast' | 'advanced') => {
      setCollapsed(false)
      setFeedback(null)
      const hasRecordedTools = state.transcript.some(
        entry =>
          entry.role === 'assistant' &&
          entry.toolCalls.some(call => 'result' in call)
      )
      if (error && hasRecordedTools) {
        await run(prepareTranscriptForRetry(state.transcript), {
          ...(modelOverride ? { modelOverride } : {}),
          fixContext: fixContextRef.current ?? newFixContext(),
        })
        return
      }
      await startRun(modelOverride)
    },
    [error, newFixContext, run, startRun, state.transcript]
  )

  const onAllow = useCallback(async () => {
    allowConsent()
    await startRun()
  }, [allowConsent, startRun])

  // Citations in the fix's explanation resolve against its own web results
  const webSources = useMemo(
    () => collectWebSources(state.transcript),
    [state.transcript]
  )

  const fixCheck = useMemo(
    () => fixCheckOf(state.transcript),
    [state.transcript]
  )

  const assistantEntries = useMemo(() => {
    return state.transcript.filter(
      (e): e is Extract<TranscriptEntry, { role: 'assistant' }> =>
        e.role === 'assistant'
    )
  }, [state.transcript])

  const producedSuggestion = useMemo(
    () =>
      assistantEntries.some(
        entry =>
          Boolean(entry.text?.trim()) ||
          entry.toolCalls.some(
            call => call.name === 'edit_file' || call.name === 'create_file'
          )
      ),
    [assistantEntries]
  )

  // Everything the run produced is already in `state.transcript` — including
  // the original fix context frozen onto its first turn — so the handoff is a
  // pure read. Nothing is re-derived from the live document, which is what
  // lets the history banner hand off a run whose file has since changed.
  const canHandOff =
    !requesting && !running && !needsConsent && state.transcript.length > 0

  const onContinueInChat = useCallback(() => {
    // run() rebuilds the request from the whole transcript, so starting a
    // second one underneath a live run would race it. Refuse and say why
    // rather than silently dropping the click.
    if (chatBusy) {
      setChatBusyWarning(true)
      return
    }

    const location =
      logEntry?.line != null ? `${fileName}, line ${logEntry.line}` : fileName
    const message = (logEntry?.message ?? '').trim().slice(0, 140)

    requestChatHandoff(projectId, {
      entryId: entryId ?? fileName,
      level: entryKind,
      file: logEntry?.file ?? null,
      line: lineNum,
      message: logEntry?.message ?? '',
      text:
        `Let's keep working on the compile ${entryKind} in ${location}` +
        (message ? ` — "${message}".` : '.'),
      contextText: renderFixHandoff({
        transcript: state.transcript,
        error,
      }),
    })

    if (dock === 'right') {
      setIsRightOpen(true)
    } else {
      window.dispatchEvent(
        new CustomEvent('ui:select-rail-tab', {
          detail: { tab: 'ai-assist', open: true },
        })
      )
    }

    // The conversation has moved; leaving the card open here would invite the
    // user to keep working in the panel they just left.
    setCollapsed(true)
  }, [
    chatBusy,
    dock,
    entryId,
    entryKind,
    error,
    fileName,
    logEntry,
    projectId,
    setIsRightOpen,
    state.transcript,
  ])

  // An OLButton rather than a bespoke one: it sits directly beside Re-open in
  // the folded card, and the panel's other real actions ("Try again",
  // "Account Settings") are all secondary/sm too. Only the pill radius is
  // overridden, exactly as .ai-suggest-fix-reopen-btn does.
  const handoffButton = canHandOff ? (
    <OLButton
      type="button"
      variant="secondary"
      size="sm"
      className="ai-suggest-chat-btn"
      leadingIcon="forum"
      onClick={onContinueInChat}
    >
      {t('ai_assist_continue_in_chat', 'Continue in chat')}
    </OLButton>
  ) : null

  const busyWarning =
    chatBusyWarning && chatBusy ? (
      <p className="ai-suggest-chat-busy" role="alert">
        {t(
          'ai_assist_busy_warning',
          'The AI assistant is busy with another request. Wait for it to finish, then try again.'
        )}
      </p>
    ) : null

  // Notify when run completes. A successful run also gets remembered for the
  // rest of this tab's life: if the fix resolves the error, recompiling makes
  // its log entry vanish, and this panel unmounts with it — without this,
  // there would be no way left to look at what the assistant did. The global
  // "Last suggested fix" banner reads this to stay available after that.
  const wasRunningRef = useRef(false)
  useEffect(() => {
    if (running) {
      wasRunningRef.current = true
    } else if (wasRunningRef.current) {
      wasRunningRef.current = false
      if (entryId && !error && !state.stoppedByUser && producedSuggestion) {
        recordLastCompletedFix(projectId, {
          entryId,
          fingerprint,
          file: fileName,
          line: lineNum,
          message: logEntry?.message ?? '',
          level: entryKind,
        })
      }
      window.dispatchEvent(
        new CustomEvent('aiAssist:suggestDone', { detail: { entryId } })
      )
    }
  }, [
    entryId,
    running,
    producedSuggestion,
    error,
    state.stoppedByUser,
    projectId,
    fingerprint,
    fileName,
    logEntry,
    entryKind,
  ])

  useEffect(() => {
    if (error && !running) {
      window.dispatchEvent(
        new CustomEvent('aiAssist:suggestDone', { detail: { entryId } })
      )
    }
  }, [entryId, error, running])

  const lastEntry = state.transcript.at(-1)

  // The title only tracks the coarse stage of the run — requesting, working,
  // done — not the granular activity ("Reading main.tex…", "Searching
  // project…") the work row already shows underneath it. Mirroring that
  // activity in both places said the same thing twice.
  const localizedKind =
    entryKind === 'warning'
      ? t('ai_assist_log_kind_warning', 'warning')
      : t('ai_assist_log_kind_error', 'error')

  const cardTitle = requesting
    ? t('ai_assist_sending_request', 'Sending request…')
    : running
      ? t(
          'ai_assist_analyzing_entry',
          'Analyzing __kind__ in __file__',
          { kind: localizedKind, file: displayFileName }
        )
      : t(
          'ai_assist_suggested_fix_for_entry',
          'Suggested fix for __kind__ in __file__',
          { kind: localizedKind, file: displayFileName }
        )

  if (!enabled || !open) return null

  return (
    <div className="ai-suggest-fix-panel">
      {/* Consent prompt */}
      {needsConsent ? (
        <AiConsentNotice variant="info" onConsent={onAllow} />
      ) : null}

      {/* Error alert */}
      {error &&
      !needsConsent &&
      (error.code === 'contextExhausted' || error.code === 'runStepCeiling') ? (
        <div className="ai-assist-error" role="alert">
          <div className="ai-assist-error-body">
            <p className="ai-assist-error-message">
              {error.code === 'runStepCeiling'
                ? t('ai_assist_run_step_ceiling_body', {
                    steps: error.limit ?? '',
                    defaultValue:
                      'This run reached its safety limit of __steps__ model requests. Send a message to carry on from here.',
                  })
                : t(
                    'ai_assist_error_context_exhausted',
                    'This conversation is too long for this model. Compact it or start a new chat to continue.'
                  )}
            </p>
          </div>
        </div>
      ) : null}
      {error &&
      !needsConsent &&
      error.code !== 'contextExhausted' &&
      error.code !== 'runStepCeiling' ? (() => {
        const failedModelRole =
          error.modelRole ?? (readSettings()?.model ? 'advanced' : 'fast')
        const isAdvancedFailure = failedModelRole === 'advanced'
        const showTryWithFast = canOfferTryWithFast({
          modelRole: failedModelRole,
          errorCode: error.code,
          serverFastSupports: error.fastSupportsRequest,
        })
        return (
          <div className="ai-assist-error" role="alert">
            <div className="ai-assist-error-body">
              <p className="ai-assist-error-message">
                {error.code === 'revisionNotProposed'
                  ? t('ai_assist_revision_not_proposed')
                  : t(
                      'ai_assist_request_failed',
                      'Couldn’t finish this request.'
                    )}
              </p>
            </div>
            <RequestFailureActions
              isAdvanced={isAdvancedFailure}
              canTryWithFast={showTryWithFast}
              onTryWithFast={() => void handleRetry('fast')}
              onRetryAdvanced={() => void handleRetry('advanced')}
              onRetry={() => void handleRetry(failedModelRole)}
            />
          </div>
        )
      })() : null}

      {state.stoppedByUser && !error && !needsConsent && !isWorking ? (
        <div className="ai-assist-stopped-notice" role="status">
          <span>{t('ai_assist_stopped_by_user', 'Generation stopped')}</span>
        </div>
      ) : null}

      {/* Folded summary of a previously finished fix */}
      {!error && !needsConsent && collapsed && !running ? (
        <div
          className="ai-suggest-fix-card ai-suggest-fix-folded"
          tabIndex={0}
          onKeyDown={e =>
            (e.key === 'Enter' || e.key === ' ') && setCollapsed(false)
          }
        >
          <div className="ai-suggest-fix-folded-row">
            <div
              className="ai-suggest-fix-folded-main"
              role="button"
              tabIndex={0}
              onClick={() => setCollapsed(false)}
              onKeyDown={e => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.stopPropagation()
                  setCollapsed(false)
                }
              }}
            >
              <span className="ai-suggest-fix-folded-icon" aria-hidden="true">
                <MaterialIcon type="history" />
              </span>
              <div className="ai-suggest-fix-folded-text">
                <div className="ai-suggest-fix-folded-title">
                  {t('ai_assist_last_suggested_fix', 'Last suggested fix')}
                </div>
                <div className="ai-suggest-fix-folded-subtitle">
                  ./{cleanFileName}
                  {logEntry?.line != null ? `, ${logEntry.line}` : ''}
                </div>
              </div>
            </div>
            <div
              className="ai-suggest-fix-folded-actions"
              onClick={e => e.stopPropagation()}
            >
              {handoffButton}
              <OLButton
                type="button"
                variant="secondary"
                size="sm"
                className="ai-suggest-fix-reopen-btn"
                onClick={() => setCollapsed(false)}
              >
                {t('ai_assist_reopen', 'Re-open')}
              </OLButton>
            </div>
          </div>
          {fixCheck ? <FixCheckNotice check={fixCheck} /> : null}
          {busyWarning}
        </div>
      ) : null}

      {/* Main card */}
      {!needsConsent && !collapsed && (!error || assistantEntries.length > 0) ? (
        <div className="ai-suggest-fix-card">
          <div className="ai-suggest-fix-header">
            <MaterialIcon
              type="auto_awesome"
              className={`ai-suggest-fix-icon ${requesting || running ? 'is-loading' : ''}`}
            />
            <h4 className="ai-suggest-fix-title">{cardTitle}</h4>
            {lastEntry?.role === 'assistant' &&
              lastEntry.fallbackFrom === 'advanced' && <UsingFastBadge />}
            {!requesting && !running && (
              <HoverHint description={t('ai_assist_collapse', 'Collapse')}>
                <button
                  type="button"
                  className="icon-button ai-suggest-fix-collapse-btn"
                  onClick={() => setCollapsed(true)}
                  aria-label={t('ai_assist_collapse', 'Collapse')}
                >
                  <MaterialIcon type="expand_less" />
                </button>
              </HoverHint>
            )}
          </div>

          {assistantEntries.map((entry, entryIdx) => {
            const entryBlocks = blocksForEntry(entry)

            const segments = partitionBlocks(entryBlocks)
            const isLastEntry = entryIdx === assistantEntries.length - 1

            return (
              <div
                key={entry.id || `entry-${entryIdx}`}
                className="ai-suggest-entry"
              >
                {segments.map((segment, idx) => {
                  const isLastSegment =
                    isLastEntry && idx === segments.length - 1

                  if (segment.type === 'text') {
                    return (
                      <div
                        key={`text-${idx}`}
                        className="ai-suggest-explanation"
                      >
                        <MarkdownContent
                          content={segment.text}
                          isLive={running && isLastSegment}
                          sources={webSources}
                        />
                      </div>
                    )
                  }

                  const firstItem = segment.items[0]
                  const firstItemId =
                    firstItem?.type === 'tool_call'
                      ? firstItem.call?.id
                      : firstItem?.startedAt
                        ? `think-${firstItem.startedAt}`
                        : null
                  const groupId = `${entry.id || `entry-${entryIdx}`}-${firstItemId || `subresults-${idx}`}`

                  return (
                    <div
                      key={groupId}
                      className="ai-suggest-segment-group"
                    >
                      <SubresultGroup
                        groupId={groupId}
                        items={segment.items}
                        isLive={running && isLastSegment}
                        pendingApprovalId={
                          isLastEntry ? (state.pendingApproval?.id ?? null) : null
                        }
                        approvalContext={approvalContext}
                        onDecision={onDecision}
                      />
                    </div>
                  )
                })}
              </div>
            )
          })}

          {fixCheck ? <FixCheckNotice check={fixCheck} /> : null}

          {/*
            Below the activity rows, never inside one: the rows report what
            the agent did, this reports that it is still going or completed.
          */}
          {runStartedAt !== null && isWorking ? (
            <AgentStatusLine
              startedAt={runStartedAt}
              isRunning={true}
              isPaused={Boolean(state.pendingApproval)}
              retry={state.retrying}
              onCancel={() => {
                preparing.current?.abort()
                setRequesting(false)
                void stop()
              }}
              onWordChange={handleWordChange}
              blocks={
                lastEntry?.role === 'assistant' ? (lastEntry.blocks ?? []) : []
              }
            />
          ) : completedRun &&
            !isWorking &&
            !state.pendingApproval &&
            !error &&
            lastEntry?.role === 'assistant' ? (
            <AgentStatusLine
              startedAt={Date.now() - completedRun.durationMs}
              durationMs={completedRun.durationMs}
              completedWord={completedRun.word}
              isRunning={false}
            />
          ) : null}

          {/* Footer with disclaimer and actions */}
          <div className="ai-suggest-fix-footer">
            <p className="ai-suggest-mistake-disclaimer">
              {t(
                'ai_assist_mistake_disclaimer',
                'AI can make mistakes. Review fixes before you apply them.'
              )}
            </p>

            <div className="ai-suggest-fix-actions-row">
              <div className="ai-suggest-feedback-actions">
                <HoverHint description={t('ai_assist_good_suggestion', 'Good suggestion')}>
                  <button
                    type="button"
                    className={`icon-button ai-feedback-btn ${feedback === 'up' ? 'active' : ''}`}
                    onClick={() => setFeedback(f => (f === 'up' ? null : 'up'))}
                    aria-label={t('ai_assist_good_suggestion', 'Good suggestion')}
                  >
                    <MaterialIcon type="thumb_up" unfilled={feedback !== 'up'} />
                  </button>
                </HoverHint>

                <HoverHint description={t('ai_assist_poor_suggestion', 'Poor suggestion')}>
                  <button
                    type="button"
                    className={`icon-button ai-feedback-btn ${feedback === 'down' ? 'active' : ''}`}
                    onClick={() =>
                      setFeedback(f => (f === 'down' ? null : 'down'))
                    }
                    aria-label={t('ai_assist_poor_suggestion', 'Poor suggestion')}
                  >
                    <MaterialIcon
                      type="thumb_down"
                      unfilled={feedback !== 'down'}
                    />
                  </button>
                </HoverHint>

                <HoverHint description={t(
                    'ai_assist_suggest_different_fix',
                    'Suggest a different fix'
                  )}>
                  <button
                    type="button"
                    className="icon-button ai-retry-btn"
                    disabled={isWorking}
                    onClick={() => void handleRetry()}
                    aria-label={t(
                      'ai_assist_suggest_different_fix',
                      'Suggest a different fix'
                    )}
                  >
                    <MaterialIcon type="refresh" />
                  </button>
                </HoverHint>
              </div>

              <div className="ai-suggest-apply-action">
                {requesting || running ? (
                  <button
                    type="button"
                    className="ai-suggest-stop-btn"
                    onClick={() => {
                      preparing.current?.abort()
                      setRequesting(false)
                      void stop()
                    }}
                  >
                    {t('ai_assist_stop', 'Stop')}
                  </button>
                ) : (
                  handoffButton
                )}
              </div>
            </div>

            {busyWarning}
          </div>
        </div>
      ) : null}
    </div>
  )
}
