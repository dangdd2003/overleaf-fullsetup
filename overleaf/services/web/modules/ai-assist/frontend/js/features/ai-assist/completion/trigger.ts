import { closeCompletion, completionStatus } from '@codemirror/autocomplete'
import { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import i18next from 'i18next'
import { hasConsented } from '../provider-store'
import { resolveSlotModel, ResolvedModel } from '../language-suggestions/model-choice'
import type { TexGptNotice } from '../components/texgpt/texgpt-notices'
import {
  regenerateSuggestion,
  SuggestionSource,
  startSuggestion,
  suggestionField,
} from '../inline-suggestion/engine'
import { chatTextStream } from '../inline-suggestion/stream'
import {
  closeInlinePopup,
  inlinePopupField,
  openInlinePopup,
} from '../inline-suggestion/popup-field'
import { canTriggerAt } from '../inline-suggestion/guards'
import { readInlineSuggestionsPreferences } from '../inline-suggestion/preferences'
import { mathAncestorNode } from '@/features/source-editor/utils/tree-operations/math'
import { CompletionKind, Detection, detectCompletion } from './detect'
import {
  completionFacts,
  completionWindow,
  CompletionWindow,
  typstCompletionFacts,
} from './context'
import {
  buildCompletionMessage,
  COMPLETION_SYSTEM,
  COMPLETION_SYSTEM_TYPST,
  describeTypstCursor,
  MAX_TOKENS,
} from './prompt'
import { formatOfState } from '../inline-context/editor-format'
import { codeLanguageAt, isPlainFormat, plainRequest } from './plain'
import { cleanCompletion } from './clean'
import { indentUnit } from './layout'
import { CursorSituation, describeCursor } from './placement'
import { cacheKey, completionCache, completionCredits, completionGate } from './rate'
import { claimModel } from '../inline-context/model-priority'
import { describeRequestFailure } from '../providers/request-failure'
import { ProviderError, type ProviderSettings } from '../providers/types'

/**
 * Added to a request's output budget: a reasoning model thinks before its
 * first word, and on the kind's budget alone it can stop with nothing
 * written. The text is still held to the kind's natural end (clean.ts).
 */
export const THINKING_ALLOWANCE = 1024

function isOpenAiReasoningModel(model: string): boolean {
  const lower = model.toLowerCase()
  if (lower.includes('chat-latest')) return false
  return /^(?:o[1-9]|gpt-5)/.test(lower)
}

/**
 * Whether the request thinks before it answers. Completion settings come from
 * writingToolsSettings: thinking is switched off for every provider but OpenAI,
 * where Auto (`reasoningEffort === undefined`) still thinks on reasoning models.
 */
function thinksBeforeAnswering(settings: ProviderSettings): boolean {
  if (settings.thinking === true) return true
  if (settings.reasoningEffort) return settings.reasoningEffort !== 'none'
  return settings.type === 'openai' && isOpenAiReasoningModel(settings.model || '')
}

type CompletionRun = {
  pos: number
  kind: CompletionKind
  model: ResolvedModel
  window: CompletionWindow
  /** The whole document when the request was made. */
  text: string
  doc: EditorState['doc']
  key: string
  manual: boolean
  /** Shift+Space where a suggestion was already shown: the words to write differently from. */
  rejected: string | undefined
  /** Where the cursor is, and what may be written there: LaTeX and Typst only. */
  situation: CursorSituation | null
}

/**
 * Shift+Space is going ahead: the LaTeX autocomplete list (open, or still
 * loading after the last keystroke) and an earlier notice of ours make way,
 * so neither turns the key into a plain space.
 */
function takeOver(view: EditorView) {
  if (completionStatus(view.state) !== null) closeCompletion(view)
  if (view.state.field(inlinePopupField, false)) {
    view.dispatch({ effects: closeInlinePopup.of(null) })
  }
}

function showNotice(view: EditorView, pos: number, notice: TexGptNotice) {
  view.dispatch({ effects: openInlinePopup.of({ pos, mode: 'notice', notice }) })
}

/**
 * Shift+Space, in Manual and Automatic alike. Every press asks the model
 * again: a suggestion on screen is replaced, never shown again from the
 * cache. Returns false (a space is typed) wherever no completion applies.
 */
export function completeAtCursor(view: EditorView): boolean {
  if (readInlineSuggestionsPreferences().completionMode === 'disabled') return false
  return requestCompletion(view, { manual: true })
}

/**
 * Asks for a completion at the cursor. False where none applies (nothing is
 * sent): see detect.ts for where that is. Automatic is sent at once, or
 * shown from the cache, and passes the detection it already made; Shift+Space
 * always asks again, at least `MIN_REQUEST_GAP_MS` after the last press.
 * True once either is under way, or — manual only — a notice at the cursor
 * says why it cannot run.
 */
export function requestCompletion(
  view: EditorView,
  { manual, detection }: { manual: boolean; detection?: Detection }
): boolean {
  if (!canTriggerAt(view, { takeOver: manual })) return false
  // A pause in typing never replaces a Shift+Space waiting for the gap
  if (!manual && completionGate.waiting) return false
  const { state } = view
  const pos = state.selection.main.head
  const { kind } = detection ?? detectCompletion(state, pos, { automatic: !manual })
  if (!kind) return false
  // Out of AI credits: nothing is sent automatically; Shift+Space says why
  if (completionCredits.exhausted) {
    if (!manual) return false
    takeOver(view)
    showNotice(view, pos, { name: 'creditsExhausted' })
    return true
  }

  const primaryModel = resolveSlotModel('fast')

  if (!primaryModel) {
    if (!manual) return false
    takeOver(view)
    showNotice(view, pos, { name: 'noProvider' })
    return true
  }
  if (manual) takeOver(view)
  if (!hasConsented()) {
    if (manual) showNotice(view, pos, { name: 'consent' })
    return manual
  }

  const doc = state.doc
  const text = doc.toString()
  const window = completionWindow(text, pos)
  const format = formatOfState(state)
  // The same text is asked for differently in each format
  const model =
    format === 'latex'
      ? primaryModel.model
      : format === 'code'
        ? `code:${codeLanguageAt(state)}:${primaryModel.model}`
        : `${format}:${primaryModel.model}`
  const key = cacheKey(model, kind, window.prefix, window.suffix)
  const current = view.state.field(suggestionField, false)
  const rejected = manual
    ? current?.pos === pos && current.text
      ? current.typed + current.text
      : completionCache.get(key)
    : undefined
  if (!manual) {
    // Automatic waited for its pause in typing already: no gap, sent now
    const cached = completionCache.get(key)
    if (cached !== undefined) {
      showCached(view, pos, cached, 'auto')
      return true
    }
  }
  const inMath = kind === 'math' || Boolean(mathAncestorNode(state, pos))
  const situation = isPlainFormat(format)
    ? null
    : format === 'typst'
      ? describeTypstCursor(text, pos, kind)
      : describeCursor(text, pos, kind, inMath)
  const run = { pos, kind, model: primaryModel, window, text, doc, key, manual, rejected, situation }
  if (!manual) {
    runCompletion(view, run)
    return true
  }
  // A regeneration: the suggestion on screen goes now, its request with it
  regenerateSuggestion(view)
  // Shift+Space presses start at least the gap apart, so holding it down is not a flood
  completionGate.schedule(() => {
    // Dropped when the text or the cursor moved while it waited for the gap
    if (view.state.doc !== doc || view.state.selection.main.head !== pos) return
    runCompletion(view, run)
  })
  return true
}

function showCached(
  view: EditorView,
  pos: number,
  text: string,
  source: SuggestionSource
) {
  void startSuggestion(view, {
    source,
    pos,
    stream: async function* () {
      yield text
    },
    shape: raw => ({ text: raw, stop: true }),
  })
}

/** The prompt of a LaTeX or Typst completion, and how its reply is cleaned. */
function markupRequest(
  state: EditorState,
  { pos, kind, window, text, rejected }: CompletionRun,
  situation: CursorSituation
) {
  const typst = formatOfState(state) === 'typst'
  const facts = typst ? typstCompletionFacts(text, pos) : completionFacts(text, pos)
  const options = {
    kind,
    before: window.prefix,
    after: window.suffix,
    situation,
    typst,
    unit: indentUnit(window.prefix + window.suffix),
  }
  return {
    system: typst ? COMPLETION_SYSTEM_TYPST : COMPLETION_SYSTEM,
    content: buildCompletionMessage({ window, facts, kind, situation, rejected }),
    clean: (raw: string, done: boolean) => cleanCompletion(raw, done, options),
  }
}

function runCompletion(view: EditorView, run: CompletionRun) {
  const { pos, kind, model, key, manual, situation } = run
  const request = situation
    ? markupRequest(view.state, run, situation)
    : plainRequest(view.state, run)
  const stream = chatTextStream({
    settings: model.settings,
    system: request.system,
    messages: [{ role: 'user', content: request.content }],
    maxTokens:
      MAX_TOKENS[kind] +
      (thinksBeforeAnswering(model.settings) ? THINKING_ALLOWANCE : 0),
  })
  let final = ''
  // The language check on the same server makes way until this one ends
  const release = claimModel(model.settings)

  startSuggestion(view, {
    source: manual ? 'completion' : 'auto',
    pos,
    stream,
    shape: (raw, done) => {
      const cleaned = request.clean(raw, done)
      if (done) final = cleaned.text
      return { text: cleaned.text, stop: cleaned.complete }
    },
  })
    .then(outcome => {
      if (outcome.status === 'shown' && final) completionCache.set(key, final)
      // Shift+Space says when nothing came back, unless the author moved on
      if (
        manual &&
        outcome.status === 'empty' &&
        view.state.doc === run.doc &&
        view.state.selection.main.head === pos
      ) {
        showNotice(view, pos, {
          name: 'cannot',
          reason: i18next.t(
            'ai_assist_completion_no_suggestion',
            'No suggestion here.'
          ),
        })
      }
    })
    .catch((error: unknown) => {
      if (error instanceof ProviderError && error.code === 'aiCreditsExhausted') {
        completionCredits.exhausted = true
      }
      // Automatic suggestions fail silently; a manual one says why, unless the author moved on
      if (!manual || view.state.selection.main.head !== pos) return
      if (completionCredits.exhausted) {
        showNotice(view, pos, { name: 'creditsExhausted' })
        return
      }
      showNotice(view, pos, {
        name: 'error',
        message: describeRequestFailure(error instanceof ProviderError ? error : {}),
        isAdvanced: false,
        canTryWithFast: false,
      })
    })
    .finally(release)
}
