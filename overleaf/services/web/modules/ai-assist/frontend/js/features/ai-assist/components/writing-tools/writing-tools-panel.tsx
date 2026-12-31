import {
  KeyboardEvent,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { Warning } from '@phosphor-icons/react'
import classNames from 'classnames'
import OLButton from '@/shared/components/ol/ol-button'
import OLIconButton from '@/shared/components/ol/ol-icon-button'
import AiConsentNotice from '../ai-consent-notice'
import {
  useCodeMirrorStateContext,
  useCodeMirrorViewContext,
} from '@/features/source-editor/components/codemirror-context'
import { PermissionsContext } from '@/features/ide-react/context/permissions-context'
import {
  closeWritingSession,
  openWritingSession,
  WritingSession,
} from '../../writing-tools/extension'
import { closeTexGpt } from '../../texgpt/target'
import { MAX_SELECTION_CHARS } from '../../writing-tools/actions'
import {
  contextAround,
  documentHints,
  editUnit,
  RephraseSettings,
  splitWhitespace,
} from '../../writing-tools/prompt'
import {
  composeText,
  diffSegments,
  EditUnit,
  planReplace,
} from '../../writing-tools/apply'
import { generate, WritingWarning } from '../../writing-tools/generate'
import { documentClassOf } from '../../texgpt/latex-text'
import { scanPackages } from '../../agent/context/project-index'
import { containerAt } from '../../writing-tools/selection-shape'
import { formatIn } from '../../writing-tools/typst'
import { markdownFrontMatter } from '../../language-suggestions/markdown-prose'
import { writingToolsSettings } from '../../writing-tools/model-settings'
import {
  failedEditorRole,
  canOfferTryWithFast,
  resolvePreferredEditorModel,
} from '../../providers/model-fallback'
import { describeRequestFailure } from '../../providers/request-failure'
import type { ModelRole } from '../../providers/types'
import { useStickToBottom } from '../../hooks/use-stick-to-bottom'
import {
  readWritingToolsPreferences,
  writeWritingToolsPreferences,
  WritingToolsPreferences,
} from '../../writing-tools/preferences'
import {
  hasConsented,
  readReasoningEffort,
  recordConsent,
} from '../../provider-store'
import { localizeLanguage } from '../../writing-tools/languages'
import { ACTION_ICONS, useActionLabel } from './action-labels'
import { DiffText } from './diff-text'
import { RephraseSettingsPanel } from './rephrase-settings'
import { PopupStatusLine, StreamingText } from '../generator/streaming-text'
import {
  RequestFailureActions,
  retryingState,
  UsingFastBadge,
} from '../retry-status'
import type { RetryingState } from '../../agent/agent-state'
import { aiEdit } from '../../ai-edit-glow/extension'
import { placementSide, useFloatingBox } from '../../floating/use-floating-box'
import { RevealBox } from '../reveal-box'
import AiCreditsExhaustedNotice from '../ai-credits-exhausted-notice'
import {
  getWritingToolHistory,
  saveWritingToolHistory,
  signalMenuRequested,
} from '../../writing-tools/history-cache'

type Version = { text: string; warnings: WritingWarning[]; unit: EditUnit }

/** The message, hint and code of a thrown error, when they are strings. */
function failureOf(error: unknown): { message?: string; hint?: string; code?: string } {
  if (typeof error !== 'object' || error === null) return {}
  const { message, hint, code } = error as { message?: unknown; hint?: unknown; code?: unknown }
  return {
    message: typeof message === 'string' ? message : undefined,
    hint: typeof hint === 'string' ? hint : undefined,
    code: typeof code === 'string' ? code : undefined,
  }
}

type Phase =
  | { name: 'consent' }
  | { name: 'noProvider' }
  | { name: 'tooLong' }
  | {
      name: 'streaming'
      text: string
      options: string[]
      repairing?: boolean
    }
  | { name: 'ready' }
  | { name: 'unchanged' }
  | { name: 'cannot'; reason: string }
  | {
      name: 'error'
      message: string
      credits?: boolean
      isAdvanced?: boolean
      canTryWithFast?: boolean
    }

/** Shown inside the TeXGPT popup instead of at the selection. */
export type EmbeddedWritingTools = {
  /** Back to the TeXGPT menu. */
  onBack: () => void
  /** Closes the TeXGPT popup. */
  onClose: () => void
  /** The text changed: open again on what is there now. */
  onRestart: () => void
}

/**
 * The result card for one writing session. Keyed on the session id by its
 * host, so a new session always starts clean; the same session keeps this
 * state while its range is re-anchored after edits.
 */
export function WritingToolsPanel({
  session,
  embedded,
}: {
  session: Omit<WritingSession, 'tooltip'>
  embedded?: EmbeddedWritingTools
}) {
  const { t } = useTranslation()
  const view = useCodeMirrorViewContext()
  const state = useCodeMirrorStateContext()
  const permissions = useContext(PermissionsContext) ?? { write: true }
  const label = useActionLabel()

  const parts = useMemo(
    () => splitWhitespace(session.original),
    [session.original]
  )
  const isSynonyms = session.action === 'synonyms'

  const cachedHistory = useMemo(
    () => getWritingToolHistory(session.original, session.action),
    [session.original, session.action]
  )

  const [preferences, setPreferences] = useState<WritingToolsPreferences>(
    readWritingToolsPreferences
  )
  // What was kept from the last session on this text, if any
  const restored = cachedHistory?.history.versions.length
    ? cachedHistory.history
    : { versions: [], index: 0 }
  const restoredSynonyms = cachedHistory?.synonyms ?? []
  const [phase, setPhase] = useState<Phase>(() => {
    if (restored.versions.length > 0 || restoredSynonyms.length > 0) {
      return { name: 'ready' }
    }
    return parts.core.length > MAX_SELECTION_CHARS
      ? { name: 'tooLong' }
      : { name: 'streaming', text: '', options: [] }
  })
  const [history, setHistory] = useState<{ versions: Version[]; index: number }>(restored)
  const [synonyms, setSynonyms] = useState<string[]>(restoredSynonyms)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [settingsClosing, setSettingsClosing] = useState(false)
  const settingsCloseTimerRef = useRef<number | null>(null)
  const copyTimerRef = useRef<number | null>(null)

  const cancelSettingsTimer = useCallback(() => {
    if (settingsCloseTimerRef.current) window.clearTimeout(settingsCloseTimerRef.current)
    settingsCloseTimerRef.current = null
  }, [])

  // Opened with Enter or Space: the focus follows into the settings, which
  // are portalled where Tab would not reach them
  const focusSettingsRef = useRef(false)

  const toggleSettings = useCallback((byKeys = false) => {
    focusSettingsRef.current = byKeys
    if (settingsOpen && !settingsClosing) {
      setSettingsClosing(true)
      cancelSettingsTimer()
      settingsCloseTimerRef.current = window.setTimeout(() => {
        setSettingsOpen(false)
        setSettingsClosing(false)
      }, 180)
    } else if (!settingsOpen) {
      cancelSettingsTimer()
      setSettingsOpen(true)
      setSettingsClosing(false)
    }
  }, [settingsOpen, settingsClosing, cancelSettingsTimer])

  const onSettingsAnimationEnd = useCallback(() => {
    if (settingsClosing) {
      cancelSettingsTimer()
      setSettingsOpen(false)
      setSettingsClosing(false)
    }
  }, [settingsClosing, cancelSettingsTimer])

  useEffect(() => {
    return () => {
      cancelSettingsTimer()
      if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current)
    }
  }, [cancelSettingsTimer])
  const [prompt, setPrompt] = useState(() => cachedHistory?.prompt ?? '')
  const [copied, setCopied] = useState(false)
  const [durationMs, setDurationMs] = useState<number | null>(() => cachedHistory?.durationMs ?? null)
  const startTimeRef = useRef<number>(Date.now())
  const abortRef = useRef<AbortController | null>(null)
  const cardRef = useRef<HTMLDivElement>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  const focusedRef = useRef<HTMLElement | null>(null)
  const { onScroll: onBodyScroll } = useStickToBottom(bodyRef)

  const current = history.versions[history.index]
  /** Per version: the changes the author switched back to their own text. */
  const [kept, setKept] = useState<Map<number, Set<number>>>(() => {
    if (cachedHistory?.kept) {
      const map = new Map<number, Set<number>>()
      for (const [idx, groupArr] of cachedHistory.kept) {
        map.set(idx, new Set(groupArr))
      }
      return map
    }
    return new Map()
  })
  const keptHere = useMemo(
    () => kept.get(history.index) ?? new Set<number>(),
    [kept, history.index]
  )
  const segments = useMemo(
    () =>
      current ? diffSegments(session.original, current.text, current.unit) : [],
    [session.original, current]
  )
  const composed = useMemo(
    () => (current ? composeText(segments, keptHere) : ''),
    [current, segments, keptHere]
  )
  const groupCount = new Set(
    segments.flatMap(s => (s.kind === 'change' ? [s.group] : []))
  ).size
  const allKept = groupCount > 0 && keptHere.size === groupCount
  const toggleChange = useCallback(
    (id: number) => {
      const set = new Set(kept.get(history.index))
      if (set.has(id)) set.delete(id)
      else set.add(id)
      const nextKept = new Map(kept).set(history.index, set)
      if (history.versions.length > 0) {
        saveWritingToolHistory({
          kind: 'writing-tool',
          originalText: session.original,
          action: session.action,
          targetLanguage: session.targetLanguage,
          history,
          synonyms,
          rephraseSettings: { ...preferences.rephrase, prompt },
          prompt,
          durationMs,
          kept: Array.from(nextKept.entries()).map(([k, s]) => [k, Array.from(s)]),
          timestamp: Date.now(),
        })
      }
      setKept(nextKept)
    },
    [kept, history, session, synonyms, preferences.rephrase, prompt, durationMs]
  )
  const stale = state.sliceDoc(session.from, session.to) !== session.original
  // Pasting it would duplicate the text around the selection: copy only
  const echoes = Boolean(
    current?.warnings.some(warning => warning.kind === 'context')
  )
  const streaming = phase.name === 'streaming'
  const [providerRetry, setProviderRetry] = useState<RetryingState | null>(null)
  const [usedFallbackFast, setUsedFallbackFast] = useState(false)
  const { refs, floatingStyles, placement, isPositioned } = useFloatingBox({
    open: settingsOpen,
    placement: 'right-start',
    fallbackPlacements: ['left-start', 'bottom-start', 'top-start'],
    gap: 8,
  })

  useLayoutEffect(() => {
    refs.setReference(cardRef.current)
  }, [refs])

  useEffect(() => {
    if (!focusSettingsRef.current || !settingsOpen || !isPositioned) return
    focusSettingsRef.current = false
    refs.floating.current?.querySelector('button')?.focus()
  }, [refs, settingsOpen, isPositioned])

  const close = useCallback(() => {
    abortRef.current?.abort()
    if (embedded) embedded.onClose()
    else view.dispatch({ effects: closeWritingSession.of(null) })
  }, [view, embedded])

  const run = useCallback(
    async ({
      retry = false,
      rephrase,
      modelOverride,
    }: {
      retry?: boolean
      rephrase?: RephraseSettings
      modelOverride?: ModelRole
    } = {}) => {
      const resolved = resolvePreferredEditorModel({ modelOverride })
      if (!resolved) {
        setPhase({ name: 'noProvider' })
        return
      }
      if (!hasConsented()) {
        setPhase({ name: 'consent' })
        return
      }

      abortRef.current?.abort()
      const controller = new AbortController()
      abortRef.current = controller

      const base = resolved.settings
      let activeModelRole: ModelRole = resolved.modelRole
      setUsedFallbackFast(resolved.usedFallbackFast)

      const doc = view.state.doc.toString()
      const { before, after } = contextAround(doc, session.from, session.to)
      const format = formatIn(view.state)
      // Markdown and text have no LaTeX preamble to read
      const latex = format === 'latex' || format === 'typst'
      const front = format === 'markdown' ? markdownFrontMatter(doc) : null
      const hints = latex
        ? documentHints(doc)
        : { language: front?.language, macros: [] }
      const previous = !retry
        ? undefined
        : isSynonyms
          ? synonyms
          : history.versions.map(version => splitWhitespace(version.text).core)

      const rephraseSettings = rephrase ?? { ...preferences.rephrase, prompt }
      const unit = editUnit(session.action, rephraseSettings)
      setPhase({ name: 'streaming', text: '', options: [] })
      setProviderRetry(null)
      startTimeRef.current = Date.now()
      try {
        const outcome = await generate({
          request: {
            action: session.action,
            selection: parts.core,
            before,
            after,
            language: hints.language,
            macros: hints.macros,
            docClass: latex ? documentClassOf(doc) : null,
            packages: latex
              ? [...new Set(scanPackages(doc).map(use => use.name))]
              : [],
            container: containerAt(doc, session.from, format),
            rephrase: rephraseSettings,
            targetLanguage: session.targetLanguage,
            previous,
          },
          original: session.original,
          doc,
          settings: writingToolsSettings(base, readReasoningEffort(base.type)),
          signal: controller.signal,
          modelOverride,
          onMeta: meta => {
            if (controller.signal.aborted) return
            activeModelRole = meta.modelSlot
            if (meta.fallbackFrom === 'advanced') {
              setUsedFallbackFast(true)
            }
          },
          onRetry: next => setProviderRetry(retryingState(next)),
          onProgress: progress => {
            if (controller.signal.aborted) return
            setPhase(
              progress.stage === 'repairing'
                ? {
                    name: 'streaming',
                    text: progress.text,
                    options: [],
                    repairing: true,
                  }
                : {
                    name: 'streaming',
                    text: progress.text,
                    options: progress.options,
                  }
            )
          },
        })
        if (controller.signal.aborted) return
        setProviderRetry(null)

        switch (outcome.kind) {
          case 'cannot':
            setPhase({ name: 'cannot', reason: outcome.reason })
            return
          case 'unchanged':
            setPhase({ name: 'unchanged' })
            return
          case 'empty':
            setPhase({
              name: 'error',
              message: isSynonyms
                ? t(
                    'ai_assist_writing_tools_no_synonyms',
                    'No alternatives were suggested.'
                  )
                : t('ai_assist_writing_tools_empty', 'The model returned no text.'),
            })
            return
          case 'synonyms': {
            setSynonyms(outcome.options)
            const synDuration = Date.now() - startTimeRef.current
            setDurationMs(synDuration)
            setPhase({ name: 'ready' })
            saveWritingToolHistory({
              kind: 'writing-tool',
              originalText: session.original,
              action: session.action,
              targetLanguage: session.targetLanguage,
              history: { versions: [], index: 0 },
              synonyms: outcome.options,
              rephraseSettings,
              prompt,
              durationMs: synDuration,
              kept: [],
              timestamp: Date.now(),
            })
            return
          }
          case 'rewrite': {
            const nextVersions = [
              ...history.versions,
              { text: outcome.text, warnings: outcome.warnings, unit },
            ]
            const nextIndex = history.versions.length
            setHistory({
              versions: nextVersions,
              index: nextIndex,
            })
            const rewriteDuration = Date.now() - startTimeRef.current
            setDurationMs(rewriteDuration)
            setPhase({ name: 'ready' })
            saveWritingToolHistory({
              kind: 'writing-tool',
              originalText: session.original,
              action: session.action,
              targetLanguage: session.targetLanguage,
              history: { versions: nextVersions, index: nextIndex },
              synonyms: [],
              rephraseSettings,
              prompt,
              durationMs: rewriteDuration,
              kept: Array.from(kept.entries()).map(([k, s]) => [k, Array.from(s)]),
              timestamp: Date.now(),
            })
            return
          }
        }
      } catch (error) {
        if (controller.signal.aborted) return
        const failure = failureOf(error)
        const errorRole =
          (error as { modelRole?: ModelRole } | null)?.modelRole ??
          activeModelRole
        if (failure.code === 'aiCreditsExhausted') {
          setPhase({
            name: 'error',
            message: '',
            credits: true,
          })
          return
        }
        const isAdvanced = errorRole === 'advanced'
        setPhase({
          name: 'error',
          message: describeRequestFailure((error ?? {}) as { code?: string; status?: number }),
          isAdvanced,
          canTryWithFast: canOfferTryWithFast({
            modelRole: errorRole,
            errorCode: failure.code,
          }),
        })
      }
    },
    [view, session, parts, preferences, prompt, history, synonyms, isSynonyms, t, kept]
  )

  // Start on open; stop the request when the card goes away
  useEffect(() => {
    if (!cachedHistory && phase.name !== 'tooLong') run()
    cardRef.current?.focus({ preventScroll: true })
    return () => abortRef.current?.abort()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // A mousedown outside both cards closes the writing session.
  // In TeXGPT the popup decides.
  useEffect(() => {
    if (embedded) return
    const onMouseDown = (event: MouseEvent) => {
      const node = event.target as Node
      if (cardRef.current?.contains(node) || refs.floating.current?.contains(node)) return
      // A modal opened from here
      if ((event.target as Element).closest('.modal')) return
      close()
    }
    document.addEventListener('mousedown', onMouseDown)
    return () => document.removeEventListener('mousedown', onMouseDown)
  }, [close, embedded, refs])

  // A focused button that is removed or disabled drops focus to the page,
  // where Escape no longer reaches the card
  useLayoutEffect(() => {
    const last = focusedRef.current
    if (!last || (last.isConnected && !last.matches(':disabled'))) return
    focusedRef.current = null
    const active = document.activeElement
    if (!active || active === document.body || active === last) {
      cardRef.current?.focus({ preventScroll: true })
    }
  })

  const replace = useCallback(
    (text: string) => {
      const plan = planReplace(
        view.state,
        { from: session.from, to: session.to, original: session.original },
        text
      )
      if (!plan.ok) return
      view.dispatch({
        changes: plan.changes,
        effects: embedded ? closeTexGpt.of(null) : closeWritingSession.of(null),
        userEvent: 'input.ai-writing-tools',
        annotations: aiEdit.of(true),
        scrollIntoView: true,
      })
      view.focus()
    },
    [view, session, embedded]
  )

  /** Back to the selection box: reselect the text, as a pointer select would. */
  const back = useCallback(() => {
    abortRef.current?.abort()
    if (embedded) {
      embedded.onBack()
      return
    }
    signalMenuRequested()
    // In the direction it was made, so the selection box opens where it was
    const [anchor, head] = session.backward
      ? [session.to, session.from]
      : [session.from, session.to]
    view.dispatch({
      effects: closeWritingSession.of(null),
      selection: { anchor, head },
      userEvent: 'select',
    })
    view.focus()
  }, [view, session, embedded])

  const stop = useCallback(() => {
    abortRef.current?.abort()
    setProviderRetry(null)
    if (history.versions.length > 0 || synonyms.length > 0) {
      setPhase({ name: 'ready' })
    } else {
      close()
    }
  }, [close, history.versions.length, synonyms.length])

  const retryWithModel = useCallback(
    (modelOverride?: ModelRole) => {
      if (stale) {
        // The text under the card changed: start over on what is there now
        if (embedded) {
          embedded.onRestart()
          return
        }
        view.dispatch({
          effects: openWritingSession.of({
            from: session.from,
            to: session.to,
            backward: session.backward,
            action: session.action,
            targetLanguage: session.targetLanguage,
          }),
        })
        return
      }
      run({
        retry: history.versions.length > 0 || synonyms.length > 0,
        modelOverride,
      })
    },
    [
      stale,
      view,
      session,
      run,
      history.versions.length,
      synonyms.length,
      embedded,
    ]
  )

  const retry = useCallback(() => retryWithModel(failedEditorRole(phase)), [retryWithModel, phase])

  const copy = useCallback(() => {
    if (!current) return
    navigator.clipboard
      ?.writeText(composed)
      .then(() => {
        setCopied(true)
        if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current)
        copyTimerRef.current = window.setTimeout(() => {
          copyTimerRef.current = null
          setCopied(false)
        }, 1500)
      })
      .catch(() => {})
  }, [current, composed])

  const savePreferences = (next: WritingToolsPreferences) => {
    setPreferences(next)
    writeWritingToolsPreferences(next)
  }

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    // Not for keys typed in a modal opened from here (React events cross portals)
    const node = event.target as Node
    if (!event.currentTarget.contains(node) && !refs.floating.current?.contains(node)) return
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      // From inside the settings, back to the button that opened them
      if (refs.floating.current?.contains(node)) {
        cardRef.current?.querySelector<HTMLElement>('[aria-expanded]')?.focus()
        toggleSettings()
        return
      }
      close()
      view.focus()
      return
    }
    const target = event.target as HTMLElement
    if (
      event.key === 'Enter' &&
      !event.shiftKey &&
      !['TEXTAREA', 'INPUT', 'BUTTON'].includes(target.tagName) &&
      phase.name === 'ready' &&
      current &&
      permissions.write &&
      !stale &&
      !allKept &&
      !echoes
    ) {
      event.preventDefault()
      replace(composed)
    }
  }

  const ActionIcon = ACTION_ICONS[session.action]
  const title =
    session.action === 'translate' && session.targetLanguage
      ? `${label('translate')} · ${localizeLanguage(session.targetLanguage, t)}`
      : label(session.action)
  const blocked =
    phase.name === 'consent' ||
    phase.name === 'noProvider' ||
    phase.name === 'tooLong' ||
    phase.name === 'error'

  return (
    <div
      ref={cardRef}
      className={classNames('ai-writing-tools-popup-wrapper', {
        'is-embedded': Boolean(embedded),
      })}
      tabIndex={-1}
      role="dialog"
      aria-label={title}
      onKeyDown={onKeyDown}
      onFocus={event => {
        focusedRef.current = event.target
      }}
    >
      <div className="ai-writing-tools-card">
        <div className="ai-writing-tools-card-header">
          <span className="ai-writing-tools-card-title">
            <ActionIcon aria-hidden="true" size={16} weight="bold" />
            {title}
            {usedFallbackFast &&
              (phase.name === 'streaming' || phase.name === 'ready') && (
                <UsingFastBadge />
              )}
          </span>
          <span className="ai-writing-tools-card-tools">
            {history.versions.length > 1 && (
              <span className="ai-writing-tools-versions">
                <OLIconButton
                  variant="ghost"
                  size="sm"
                  icon="chevron_left"
                  accessibilityLabel={t(
                    'ai_assist_writing_tools_previous',
                    'Previous version'
                  )}
                  disabled={streaming || history.index === 0}
                  onClick={() => {
                    const prevIndex = history.index - 1
                    setHistory(h => ({ ...h, index: prevIndex }))
                    saveWritingToolHistory({
                      kind: 'writing-tool',
                      originalText: session.original,
                      action: session.action,
                      targetLanguage: session.targetLanguage,
                      history: { versions: history.versions, index: prevIndex },
                      synonyms,
                      rephraseSettings: { ...preferences.rephrase, prompt },
                      prompt,
                      durationMs,
                      kept: Array.from(kept.entries()).map(([k, s]) => [k, Array.from(s)]),
                      timestamp: Date.now(),
                    })
                  }}
                />
                <span className="ai-writing-tools-versions-count">
                  {history.index + 1}/{history.versions.length}
                </span>
                <OLIconButton
                  variant="ghost"
                  size="sm"
                  icon="chevron_right"
                  accessibilityLabel={t('ai_assist_writing_tools_next', 'Next version')}
                  disabled={
                    streaming || history.index === history.versions.length - 1
                  }
                  onClick={() => {
                    const nextIndex = history.index + 1
                    setHistory(h => ({ ...h, index: nextIndex }))
                    saveWritingToolHistory({
                      kind: 'writing-tool',
                      originalText: session.original,
                      action: session.action,
                      targetLanguage: session.targetLanguage,
                      history: { versions: history.versions, index: nextIndex },
                      synonyms,
                      rephraseSettings: { ...preferences.rephrase, prompt },
                      prompt,
                      durationMs,
                      kept: Array.from(kept.entries()).map(([k, s]) => [k, Array.from(s)]),
                      timestamp: Date.now(),
                    })
                  }}
                />
              </span>
            )}
            {!isSynonyms && (
              <OLIconButton
                variant="ghost"
                size="sm"
                icon="strikethrough_s"
                active={preferences.showDiff}
                accessibilityLabel={t(
                  'ai_assist_writing_tools_show_changes',
                  'Show changes'
                )}
                onClick={() =>
                  savePreferences({
                    ...preferences,
                    showDiff: !preferences.showDiff,
                  })
                }
              />
            )}
            {session.action === 'rephrase' && (
              <OLIconButton
                variant="ghost"
                size="sm"
                icon="tune"
                active={settingsOpen && !settingsClosing}
                aria-expanded={settingsOpen && !settingsClosing}
                accessibilityLabel={t('ai_assist_writing_tools_settings', 'Settings')}
                onClick={event => toggleSettings(event.detail === 0)}
              />
            )}
          </span>
        </div>

        <OLButton
          variant="ghost"
          size="sm"
          className="ai-writing-tools-back"
          leadingIcon="arrow_back_ios_new"
          onClick={back}
        >
          {t('ai_assist_writing_tools_back', 'Back')}
        </OLButton>

        <div
          ref={bodyRef}
          onScroll={onBodyScroll}
          className="ai-writing-tools-card-body"
          aria-live="polite"
        >
          {phase.name === 'consent' && (
            <AiConsentNotice
              variant="warning"
              onConsent={() => {
                recordConsent()
                run()
              }}
            />
          )}

          {phase.name === 'noProvider' && (
            <div className="ai-writing-tools-notice">
              <p>
                {t(
                  'ai_assist_writing_tools_no_provider',
                  'AI is currently unavailable. Please contact your administrator.'
                )}
              </p>
            </div>
          )}

          {phase.name === 'tooLong' && (
            <p className="ai-writing-tools-notice">
              {t(
                'ai_assist_writing_tools_too_long',
                'Writing tools work on up to 8,000 characters. Select less text, or ask the AI assistant.'
              )}
            </p>
          )}

          {phase.name === 'streaming' && !isSynonyms && (
            <>
              {phase.text ? <StreamingText text={phase.text} isLive /> : null}
              <PopupStatusLine
                retry={providerRetry}
                onCancel={stop}
                text={
                  // Only LaTeX and Typst have LaTeX to fix
                  phase.repairing && /^(latex|typst)$/.test(formatIn(state))
                    ? t(
                        'ai_assist_writing_tools_repairing',
                        'Fixing the LaTeX in this version…'
                      )
                    : t('ai_assist_writing_tools_writing', 'Writing…')
                }
              />
            </>
          )}

          {isSynonyms && (phase.name === 'streaming' || phase.name === 'ready') && (
            <div
              className="ai-writing-tools-synonyms"
              role="group"
              aria-label={label('synonyms')}
            >
              {(phase.name === 'ready' ? synonyms : phase.options).map(option => (
                <OLButton
                  key={option}
                  variant="secondary"
                  size="sm"
                  className={classNames({
                    'ai-assist-stream-fade': phase.name === 'streaming',
                  })}
                  disabled={
                    phase.name !== 'ready' || !permissions.write || stale
                  }
                  onClick={() => replace(parts.lead + option + parts.trail)}
                >
                  {option}
                </OLButton>
              ))}
              {phase.name === 'streaming' && (
                <PopupStatusLine
                  retry={providerRetry}
                  onCancel={stop}
                  text={t('ai_assist_writing_tools_finding', 'Finding alternatives…')}
                />
              )}
            </div>
          )}

          {phase.name === 'ready' && isSynonyms && synonyms.length > 0 && (
            <PopupStatusLine
              completed
              verb="Found"
              durationMs={durationMs ?? undefined}
            />
          )}

          {phase.name === 'ready' && !isSynonyms && current && (
            <>
              <RevealBox animate={preferences.showDiff}>
                <div className="ai-writing-tools-text">
                  {preferences.showDiff ? (
                    <DiffText
                      original={session.original}
                      result={current.text}
                      segments={segments}
                      kept={keptHere}
                      unit={current.unit}
                      onToggle={stale ? undefined : toggleChange}
                    />
                  ) : (
                    composed
                  )}
                </div>
                {current.warnings.length > 0 && (
                  <ul className="ai-writing-tools-warnings">
                    {current.warnings.map(warning => (
                      <li key={warning.message}>
                        <Warning aria-hidden="true" size={18} />
                        {warning.message}
                      </li>
                    ))}
                  </ul>
                )}
              </RevealBox>
              <PopupStatusLine
                completed
                verb={
                  session.action === 'translate'
                    ? 'Translated'
                    : session.action === 'rephrase'
                      ? 'Rephrased'
                      : 'Written'
                }
                durationMs={durationMs ?? undefined}
              />
            </>
          )}

          {phase.name === 'unchanged' && (
            <p className="ai-writing-tools-notice">
              {session.action === 'translate' && session.targetLanguage
                ? t(
                    'ai_assist_writing_tools_already_in_language',
                    'The text is already in __language__.',
                    { language: localizeLanguage(session.targetLanguage, t) }
                  )
                : t(
                    'ai_assist_writing_tools_unchanged',
                    'No changes suggested: the text already does this. Retry for another attempt.'
                  )}
            </p>
          )}

          {phase.name === 'cannot' && (
            <p className="ai-writing-tools-notice">
              {phase.reason ||
                t(
                  'ai_assist_writing_tools_cannot',
                  'This action does not apply to the selected text.'
                )}
            </p>
          )}

          {phase.name === 'error' && phase.credits ? <AiCreditsExhaustedNotice /> : null}
          {phase.name === 'error' && !phase.credits && (
            <div className="ai-writing-tools-notice ai-writing-tools-error" role="alert">
              <p>{phase.message}</p>
              <RequestFailureActions
                isAdvanced={Boolean(phase.isAdvanced)}
                canTryWithFast={Boolean(phase.canTryWithFast)}
                onTryWithFast={() => retryWithModel('fast')}
                onRetryAdvanced={() => retryWithModel('advanced')}
                onRetry={retry}
              />
            </div>
          )}

          {stale && !blocked && (
            <p className="ai-writing-tools-notice">
              {t(
                'ai_assist_writing_tools_stale',
                'The text changed since this was written. Retry to rewrite the current text.'
              )}
            </p>
          )}
        </div>

        {!blocked && (
          <div className="ai-writing-tools-card-footer ai-card-footer">
            <OLButton
              variant="secondary"
              size="sm"
              leadingIcon="refresh"
              disabled={streaming}
              onClick={retry}
              aria-label={t('ai_assist_writing_tools_retry', 'Retry')}
            >
              <span className="ai-card-label">
                {t('ai_assist_writing_tools_retry', 'Retry')}
              </span>
            </OLButton>
            {!isSynonyms && (
              <span className="ai-writing-tools-card-actions">
                <OLButton
                  variant="secondary"
                  size="sm"
                  leadingIcon={copied ? 'check' : 'content_copy'}
                  disabled={!current || streaming}
                  onClick={copy}
                  aria-label={t('ai_assist_writing_tools_copy', 'Copy')}
                >
                  <span className="ai-card-label">
                    {copied
                      ? t('ai_assist_writing_tools_copied', 'Copied')
                      : t('ai_assist_writing_tools_copy', 'Copy')}
                  </span>
                </OLButton>
                {permissions.write && (
                  <OLButton
                    variant="primary"
                    size="sm"
                    trailingIcon="keyboard_return"
                    disabled={
                      !current ||
                      phase.name !== 'ready' ||
                      stale ||
                      allKept ||
                      echoes
                    }
                    onClick={() => current && replace(composed)}
                  >
                    {t('ai_assist_writing_tools_replace', 'Replace')}
                  </OLButton>
                )}
              </span>
            )}
          </div>
        )}
      </div>

      {settingsOpen && session.action === 'rephrase' && createPortal(
        <div
          ref={refs.setFloating}
          className="ai-writing-tools-settings-layer"
          data-placement={placementSide(placement)}
          style={{ ...floatingStyles, visibility: isPositioned ? undefined : 'hidden' }}
        >
          <div
            className={classNames('ai-writing-tools-settings-card', {
              'ai-writing-tools-settings-card-closing': settingsClosing,
            })}
            onAnimationEnd={onSettingsAnimationEnd}
          >
            <RephraseSettingsPanel
              settings={preferences.rephrase}
              prompt={prompt}
              onChange={rephrase => {
                savePreferences({ ...preferences, rephrase })
              }}
              onPromptChange={setPrompt}
              onSubmitPrompt={retry}
            />
          </div>
        </div>,
        document.body
      )}
    </div>
  )
}
