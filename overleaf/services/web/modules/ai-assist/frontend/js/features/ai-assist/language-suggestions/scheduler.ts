import i18next from 'i18next'
import { ProviderError, ProviderSettings } from '../providers/types'
import { documentClassOf, maskComments, matchingBrace } from '../texgpt/latex-text'
import type { FileFormat } from '../inline-context/editor-format'
import { writesProse } from '../writing-tools/availability'
import { markdownFrontMatter, scanMarkdownProse } from './markdown-prose'
import { languageOf } from './skip'
import { cacheKey, CacheEntry, SuggestionCache, suggestionCache } from './cache'
import { checkBatch, CheckTarget } from './check-batch'
import { editIsSafe, type MaskedEdit } from './edits'
import type { KeyContext, ResolvedModel } from './model-choice'
import type { EnglishVariant } from './preferences'
import type { PromptParagraph, PromptRequest, PromptSentence } from './prompt'
import { overlaps, type TextRange } from './on-screen'
import { contextFingerprint, contextHolds, mergeContexts, moveEdits } from './semantic'
import { LOOKUP_CHUNK, SharedEntry, SharedResults, STORE_CHUNK } from './shared'
import type { CheckStatus, UnitSuggestions } from './state'
import type { TabShare } from './tab-share'
import { buildUnits, Unit, wordCount } from './units'

/**
 * When the model is asked, decided by what changed in the text, never by a
 * clock:
 * - only what is on screen is checked, once; the rest when the author
 *   scrolls to it and stops there. Results are kept in this browser
 *   (cache.ts), so nothing is checked again on a reload or on scrolling back;
 * - every request repeats the instructions, which are far longer than a
 *   sentence. Room left in one goes to the sentences just off screen, so
 *   reading on line by line is not a request per sentence;
 * - after that, a sentence is checked again only when what the model reads
 *   changed (semantic.ts): its own words or punctuation, or its neighbours
 *   by enough to change its meaning. Spacing, line breaks, quotes and the
 *   LaTeX behind math, citations and commands do not count;
 * - a sentence someone is editing waits until they are done with it: the
 *   author's cursor leaves it, or they end it with `.` `?` `!` or `:`; a
 *   collaborator moves on to edit elsewhere, or ends it the same way; and
 *   never for longer than HOLD_IDLE_MS after they stop typing;
 * - ghost-text completion on the same server goes first (holdFor);
 * - a failed request is not retried on a timer, only after the next edit.
 */

/** Edits arrive in bursts: the text is scanned once they stop for this long. */
const HEADING = /\\(?:part|chapter|section|subsection|subsubsection)\*?\s*(?:\[[^\]]*\]\s*)?\{/g
const MAX_SECTION_CHARS = 80

/** The document's headings, in order: where each starts and its title on one line. */
export function headingsOf(doc: string): Array<{ at: number; title: string }> {
  const masked = maskComments(doc)
  const headings: Array<{ at: number; title: string }> = []
  for (const match of masked.matchAll(HEADING)) {
    const open = match.index! + match[0].length - 1
    const close = matchingBrace(masked, open)
    if (close === -1) continue
    const title = doc.slice(open + 1, close).replace(/\s+/g, ' ').trim()
    if (title) headings.push({ at: match.index!, title: title.slice(0, MAX_SECTION_CHARS) })
  }
  return headings
}

const TITLE = /\\title\s*(?:\[[^\]]*\]\s*)?\{/
/** Sentences of context on each side of a target when style is checked too. */
export const STYLE_CONTEXT_SENTENCES = 2

/** The document's `\title{…}` on one line, if it has one. */
export function titleOf(doc: string): string | undefined {
  const masked = maskComments(doc)
  const match = TITLE.exec(masked)
  if (!match) return undefined
  const open = match.index + match[0].length - 1
  const close = matchingBrace(masked, open)
  if (close === -1) return undefined
  const title = doc.slice(open + 1, close).replace(/\\\\/g, ' ').replace(/\s+/g, ' ').trim()
  return title ? title.slice(0, MAX_SECTION_CHARS * 2) : undefined
}

/** The title of the last heading before `pos`; undefined above the first. */
export function sectionAt(headings: Array<{ at: number; title: string }>, pos: number): string | undefined {
  let title: string | undefined
  for (const heading of headings) {
    if (heading.at > pos) break
    title = heading.title
  }
  return title
}

/** The headings and title style is judged against. */
function outlineOf(doc: string, format: FileFormat) {
  if (format === 'markdown') {
    const headings = scanMarkdownProse(doc)
      .filter(paragraph => paragraph.container === 'heading')
      .map(({ masked }) => ({
        at: masked.starts[0],
        title: masked.text.slice(0, MAX_SECTION_CHARS),
      }))
    const title = markdownFrontMatter(doc)?.title
    return { headings, title: title?.slice(0, MAX_SECTION_CHARS * 2) }
  }
  if (format === 'text') return { headings: [], title: undefined }
  return { headings: headingsOf(doc), title: titleOf(doc) }
}

export const DEBOUNCE_MS = 800
/** A sentence still being edited is checked anyway once its typist stops for this long. */
export const HOLD_IDLE_MS = 5000
/** Shared results not answered by then: the model is asked instead. */
export const LOOKUP_TIMEOUT_MS = 10000
export const MAX_BATCH_SENTENCES = 10
export const MAX_BATCH_WORDS = 1200
/** Ollama's OpenAI-compatible endpoint runs with the model's default context. */
export const MAX_BATCH_WORDS_OLLAMA = 600

const CONCURRENCY: Record<'fast' | 'main', number> = { fast: 2, main: 1 }
const SENTENCE_END = /[.?!:]$/

export type Resolved = { model: ResolvedModel; variant: EnglishVariant; style: boolean }

/** Where the last edits were made, kept in step with the text by the editor. */
export type EditPositions = {
  /** Just after the author's own last edit. */
  local: number | null
  /** Just after a collaborator's last edit. */
  remote: number | null
}

export type SchedulerDeps = {
  getDoc: () => string
  /** What the open file is written in; LaTeX when unset. */
  format?: () => FileFormat
  /** The text on screen; [] while the editor is hidden. */
  getOnScreen: () => TextRange[]
  /** The text on screen and a little around it: what may fill up a request. */
  getNearby: () => TextRange[]
  getCursor: () => number
  /** Default: no edits made. */
  getEditPositions?: () => EditPositions
  /** Turned on, consent given, the document editable. */
  isActive: () => boolean
  /** The author is on the page; while not, nothing new is sent. Default: always. */
  isAttended?: () => boolean
  resolve: () => Resolved | null
  /** Every sentence of the current text the cache has suggestions for. */
  deliver: (units: UnitSuggestions[]) => void
  onStatus: (status: CheckStatus) => void
  check?: typeof checkBatch
  cache?: SuggestionCache
  /** The project's results shared by its collaborators (shared.ts); none: this browser only. */
  shared?: SharedResults | null
  /** This browser's other tabs (tab-share.ts). */
  tabs?: TabShare | null
  /** How long to wait before sending on these settings: 0 now, Infinity until told. Default: 0. */
  holdFor?: (settings: ProviderSettings) => number
}

type Job = { units: Unit[]; retried: boolean }

/** Decides what to send, from what changed, and keeps the cache and the view in step. */
/**
 * The contexts a new result holds in: also those of the one before it when both
 * found the same (another file has the same sentence). Otherwise the context
 * matters, and the old result went with the old context.
 */
function contextsOf(entry: SharedEntry, before: CacheEntry | undefined) {
  const same = before && JSON.stringify(before.edits) === JSON.stringify(entry.edits)
  return same ? mergeContexts(before.contexts, entry.contexts) : entry.contexts
}

export class Scheduler {
  private timer: ReturnType<typeof setTimeout> | null = null
  private inFlight = new Map<AbortController, Set<string>>()
  private retries: Job[] = []
  /** Sentences the model twice gave no answer for: not asked again this session. */
  private unanswered = new Set<string>()
  /** When the author and a collaborator last typed. */
  private typedAt = Date.now()
  private remoteTypedAt = Date.now()
  /** A request failed: nothing more is sent until the author edits or the settings change. */
  private failed: string | null = null
  private stoppedMessage: string | null = null
  private scrolledAt = -Infinity
  /** The stop is the AI credits running out: the toolbar offers requesting more. */
  private stoppedForCredits = false
  private generation = 0
  private destroyed = false
  private scanned: {
    doc: string
    format: FileFormat
    units: Unit[]
    contexts: Map<Unit, string>
    neighbours: Map<Unit, Unit[]>
  } | null = null
  private status: CheckStatus = { kind: 'idle' }
  /** Keys already asked of the shared results, and lookups still on their way. */
  private looked = new Set<string>()
  private lookups = 0
  /** Results to save to the shared results once their request ends. */
  private outbox: Array<{ key: string; entry: SharedEntry }> = []
  /** The sentences of the check under way, and those answered: its progress. */
  private pass: { total: Set<string>; checked: Set<string> } | null = null

  constructor(private readonly deps: SchedulerDeps) {}

  private get cache(): SuggestionCache {
    return this.deps.cache ?? suggestionCache
  }

  /** Looks at the text again after `delay` (a burst of edits or scrolling settling). */
  schedule(delay = DEBOUNCE_MS) {
    if (this.destroyed) return
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      this.timer = null
      this.run()
    }, delay)
  }

  /** The text changed; the author's own edit also clears a failure. */
  noteEdit({ remote = false }: { remote?: boolean } = {}) {
    if (remote) {
      this.remoteTypedAt = Date.now()
    } else {
      this.typedAt = Date.now()
      this.failed = null
    }
    this.schedule()
    // The tick must not stand for text not looked at yet. Later: this is
    // called from inside an editor update, where nothing can be dispatched
    queueMicrotask(() => {
      if (this.destroyed || !this.timer || this.status.kind !== 'idle') return
      if (writesProse(this.format()) && this.deps.isActive() && this.deps.resolve()) {
        this.setStatus({ kind: 'waiting' })
      }
    })
  }

  /** What is on screen changed: nothing is sent until it stays for a moment. */
  noteScroll() {
    this.scrolledAt = Date.now()
    this.schedule()
  }

  get isChecking(): boolean {
    return this.inFlight.size > 0
  }

  /** The settings changed: drop what is running, forget a stop, check again. */
  reset() {
    this.generation++
    for (const controller of this.inFlight.keys()) controller.abort()
    this.inFlight.clear()
    this.retries = []
    this.failed = null
    this.stoppedMessage = null
    this.stoppedForCredits = false
    this.schedule(0)
  }

  destroy() {
    this.destroyed = true
    this.generation++
    this.flushOutbox()
    if (this.timer) clearTimeout(this.timer)
    for (const controller of this.inFlight.keys()) controller.abort()
    this.inFlight.clear()
  }

  private stoppedStatus(): CheckStatus {
    return this.stoppedForCredits
      ? { kind: 'stopped', message: this.stoppedMessage!, credits: true }
      : { kind: 'stopped', message: this.stoppedMessage! }
  }

  private format(): FileFormat {
    return this.deps.format?.() ?? 'latex'
  }

  private units(): Unit[] {
    const doc = this.deps.getDoc()
    const format = this.format()
    if (this.scanned?.doc !== doc || this.scanned.format !== format) {
      const units = buildUnits(doc, format)
      const contexts = new Map<Unit, string>()
      const neighbours = new Map<Unit, Unit[]>()
      units.forEach((unit, i) => {
        const before = units[i - 1]?.paragraph === unit.paragraph ? units[i - 1] : null
        const after = units[i + 1]?.paragraph === unit.paragraph ? units[i + 1] : null
        contexts.set(unit, contextFingerprint(before?.masked.text ?? null, after?.masked.text ?? null))
        neighbours.set(unit, [before, after].filter((u): u is Unit => u !== null))
      })
      this.scanned = { doc, format, units, contexts, neighbours }
    }
    return this.scanned.units
  }

  private contextOf(unit: Unit): string {
    this.units()
    return this.scanned!.contexts.get(unit) ?? '|'
  }

  private setStatus(status: CheckStatus) {
    const message = (s: CheckStatus) =>
      'message' in s
        ? s.message
        : 'progress' in s && s.progress
          ? `${s.progress.checked}/${s.progress.total}`
          : ''
    if (status.kind === this.status.kind && message(status) === message(this.status)) return
    this.status = status
    this.deps.onStatus(status)
  }

  /** The cached result for a sentence: its edits moved onto its text, or null to check it. */
  private known(context: KeyContext, unit: Unit): { entry: CacheEntry; edits: MaskedEdit[] } | null {
    const key = cacheKey(context, unit.hash)
    const entry = this.cache.get(key)
    if (!entry) return null
    if (!contextHolds(entry.contexts, this.contextOf(unit))) {
      // A neighbour still being edited is not a new context yet: keep what is known
      const neighbours = this.scanned!.neighbours.get(unit) ?? []
      if (!neighbours.some(n => this.beingEdited(n))) return null
    }
    const visible = this.cache.visible(key) ?? []
    const edits = entry.text ? moveEdits(visible, entry.text, unit.masked.text) : visible
    return edits ? { entry, edits: edits.filter(edit => editIsSafe(unit.masked, edit)) } : null
  }

  /** Shows every sentence of the current text the cache knows, for this model. */
  private deliverKnown(context: KeyContext) {
    const known: UnitSuggestions[] = []
    for (const unit of this.units()) {
      const edits = this.known(context, unit)?.edits
      if (edits && edits.length > 0) {
        known.push({ hash: unit.hash, from: unit.from, to: unit.to, masked: unit.masked, edits })
      }
    }
    this.deps.deliver(known)
  }

  private run() {
    if (this.destroyed) return
    // A .bib or code file is never sent: what was running for another is dropped
    if (!writesProse(this.format())) {
      this.generation++
      for (const controller of this.inFlight.keys()) controller.abort()
      this.inFlight.clear()
      this.retries = []
      this.deps.deliver([])
      this.setStatus({ kind: 'idle' })
      return
    }
    const resolved = this.deps.isActive() ? this.deps.resolve() : null
    if (!resolved) {
      this.deps.deliver([])
      this.setStatus({ kind: 'idle' })
      return
    }
    const context: KeyContext = {
      slot: resolved.model.slot,
      model: resolved.model.model,
      variant: resolved.variant,
      style: resolved.style,
    }
    this.deliverKnown(context)
    if (this.stoppedMessage) {
      this.setStatus(this.stoppedStatus())
      return
    }
    // Away from the page: keep what is shown, send nothing; the return looks again
    if (this.deps.isAttended && !this.deps.isAttended()) {
      this.setStatus(this.currentStatus(context))
      return
    }
    // What collaborators' checks already answered is looked up before asking the model
    if (this.deps.shared) this.lookUp(context)
    // Another feature needs the model first, or the author is scrolling past:
    // what is left waits
    const hold = Math.max(
      this.deps.holdFor?.(resolved.model.settings) ?? 0,
      this.scrolledAt + DEBOUNCE_MS - Date.now(),
      0
    )
    // Looks again when whatever holds a sentence back runs out by itself
    const now = Date.now()
    const wake = Math.min(
      ...[
        hold,
        this.typedAt + HOLD_IDLE_MS - now,
        this.remoteTypedAt + HOLD_IDLE_MS - now,
        this.deps.tabs?.freeIn?.() ?? Infinity,
      ].filter(ms => ms > 0)
    )
    if (wake !== Infinity) this.schedule(wake)
    if (!this.failed && this.lookups === 0 && hold === 0) {
      while (this.inFlight.size < CONCURRENCY[resolved.model.slot]) {
        const job = this.nextJob(context, resolved.model)
        if (!job) break
        if (!this.send(job, context, resolved) && !job.retried) break
      }
    }
    this.setStatus(this.currentStatus(context))
  }

  /** Asks the shared results, once, for every sentence about to be checked. */
  private lookUp(context: KeyContext) {
    const shared = this.deps.shared!
    const keys = [
      ...new Set(
        this.units()
          .filter(unit => !this.known(context, unit) && !this.beingEdited(unit))
          .map(unit => cacheKey(context, unit.hash))
          .filter(key => !this.looked.has(key))
      ),
    ]
    for (let i = 0; i < keys.length; i += LOOKUP_CHUNK) {
      const chunk = keys.slice(i, i + LOOKUP_CHUNK)
      chunk.forEach(key => this.looked.add(key))
      this.lookups++
      // Even after a reset: run() sends nothing while a lookup is on its way
      const goOn = () => {
        if (!this.destroyed) this.schedule(0)
      }
      let waiting = true
      const done = () => {
        if (!waiting) return
        waiting = false
        clearTimeout(timeout)
        this.lookups--
        goOn()
      }
      const timeout = setTimeout(done, LOOKUP_TIMEOUT_MS)
      shared
        .lookup(chunk)
        .then(found => {
          for (const [key, entry] of Object.entries(found)) this.adopt(key, entry)
          // Too late to save a request, still worth showing
          if (!waiting) goOn()
        })
        // Unreachable: the model is asked instead
        .catch(() => {})
        .finally(done)
    }
  }

  /** A result checked elsewhere (a collaborator, another tab), kept with the author's dismissals. */
  adopt(key: string, entry: SharedEntry) {
    const before = this.cache.get(key)
    this.cache.set(key, {
      ...entry,
      contexts: contextsOf(entry, before),
      rejected: before?.rejected ?? [],
    })
  }

  private flushOutbox() {
    const shared = this.deps.shared
    const entries = this.outbox.splice(0)
    if (!shared) return
    for (let i = 0; i < entries.length; i += STORE_CHUNK) {
      shared.store(entries.slice(i, i + STORE_CHUNK)).catch(() => {})
    }
  }

  /** Checking (with progress through a large check), failed, or idle. */
  private currentStatus(context: KeyContext): CheckStatus {
    if (this.inFlight.size > 0) {
      const onScreen = this.deps.getOnScreen()
      const pending = new Set(
        this.units()
          .filter(
            unit =>
              overlaps(onScreen, unit) &&
              !this.known(context, unit) &&
              !this.beingEdited(unit) &&
              !this.unanswered.has(cacheKey(context, unit.hash))
          )
          .map(unit => unit.hash)
      )
      if (!this.pass) this.pass = { total: new Set(), checked: new Set() }
      pending.forEach(hash => this.pass!.total.add(hash))
      const { total, checked } = this.pass
      if (total.size <= MAX_BATCH_SENTENCES) return { kind: 'checking' }
      const done = [...total].filter(hash => checked.has(hash) || !pending.has(hash)).length
      return { kind: 'checking', progress: { checked: done, total: total.size } }
    }
    this.pass = null
    if (this.failed) return { kind: 'error', message: this.failed }
    const onScreen = this.deps.getOnScreen()
    // A sentence the model twice left unanswered is not asked again: waiting
    // for it would never end
    const unchecked = this.units().some(
      unit =>
        overlaps(onScreen, unit) &&
        !this.known(context, unit) &&
        !this.unanswered.has(cacheKey(context, unit.hash))
    )
    return { kind: unchecked ? 'waiting' : 'idle' }
  }

  /**
   * Whether someone is still editing the sentence: the author's last edit and
   * cursor are in it, or a collaborator's last edit is. Ending it with a
   * sentence mark at its end hands it over at once, and so does a pause of
   * HOLD_IDLE_MS.
   */
  private beingEdited(unit: Unit): boolean {
    const { local, remote } = this.deps.getEditPositions?.() ?? { local: null, remote: null }
    const inside = (pos: number | null) => pos !== null && unit.from <= pos && pos <= unit.to
    const endedAt = (pos: number | null) => pos === unit.to && SENTENCE_END.test(unit.masked.text)
    const cursor = this.deps.getCursor()
    const typing = (at: number) => Date.now() < at + HOLD_IDLE_MS
    if (inside(local) && inside(cursor) && !endedAt(cursor) && typing(this.typedAt)) return true
    return inside(remote) && !endedAt(remote) && typing(this.remoteTypedAt)
  }

  private nextJob(context: KeyContext, model: ResolvedModel): Job | null {
    const retry = this.retries.shift()
    if (retry) return retry

    const onScreen = this.deps.getOnScreen()
    if (onScreen.length === 0) return null
    const nearby = this.deps.getNearby()
    const busy = new Set<string>()
    for (const hashes of this.inFlight.values()) hashes.forEach(hash => busy.add(hash))
    const tabs = this.deps.tabs
    const dirty = this.units().filter(
      unit =>
        (overlaps(onScreen, unit) || overlaps(nearby, unit)) &&
        !busy.has(unit.hash) &&
        !this.known(context, unit) &&
        !this.beingEdited(unit) &&
        !this.unanswered.has(cacheKey(context, unit.hash)) &&
        !tabs?.isBusy(cacheKey(context, unit.hash))
    )
    // Only text on screen is worth a request; what is near it fills one up
    if (!dirty.some(unit => overlaps(onScreen, unit))) return null

    // What is on screen first, then outwards from it
    const { from } = onScreen[0]
    const { to } = onScreen[onScreen.length - 1]
    const distance = (unit: Unit) =>
      overlaps(onScreen, unit) ? 0 : Math.max(1, from - unit.to, unit.from - to)
    dirty.sort((a, b) => distance(a) - distance(b) || a.from - b.from)

    const maxWords =
      model.slot === 'fast' && model.storedType === 'ollama'
        ? MAX_BATCH_WORDS_OLLAMA
        : MAX_BATCH_WORDS
    const picked: Unit[] = []
    const seen = new Set<string>()
    let words = 0
    for (const unit of dirty) {
      if (seen.has(unit.hash)) continue
      const count = wordCount(unit.masked.text)
      if (picked.length > 0 && (picked.length >= MAX_BATCH_SENTENCES || words + count > maxWords)) break
      picked.push(unit)
      seen.add(unit.hash)
      words += count
    }
    return { units: picked, retried: false }
  }

  /**
   * The request for a job, read from the current text: each target with
   * the sentence before and the one after from its paragraph as context,
   * and the heading its paragraph is under; a repeated sentence sent once.
   */
  private buildRequest(job: Job, variant: EnglishVariant, style: boolean) {
    const all = this.units()
    const { doc, format } = this.scanned!
    const typst = format === 'typst'
    const wanted = new Set(job.units.map(unit => unit.hash))
    const first = new Map<string, Unit>()
    for (const unit of all) {
      if (wanted.has(unit.hash) && !first.has(unit.hash)) first.set(unit.hash, unit)
    }
    const byParagraph = new Map<number, Unit[]>()
    for (const unit of first.values()) {
      const list = byParagraph.get(unit.paragraph) ?? []
      list.push(unit)
      byParagraph.set(unit.paragraph, list)
    }

    const { headings, title } = outlineOf(doc, format)
    const paragraphs: PromptParagraph[] = []
    const targets: CheckTarget[] = []
    const ids = new Map<string, Unit>()
    for (const paragraph of [...byParagraph.keys()].sort((a, b) => a - b)) {
      const members = all.filter(unit => unit.paragraph === paragraph)
      const chosen = byParagraph.get(paragraph)!
      const include = new Set<number>()
      for (const target of chosen) {
        const at = members.indexOf(target)
        // Style reads more of the paragraph: its voice and terms, not only the next words
        const reach = style ? STYLE_CONTEXT_SENTENCES : 1
        for (let k = at - reach; k <= at + reach; k++) {
          if (k >= 0 && k < members.length) include.add(k)
        }
      }
      const sentences: PromptSentence[] = []
      for (const k of [...include].sort((a, b) => a - b)) {
        const member = members[k]
        if (chosen.includes(member)) {
          const id = `s${ids.size + 1}`
          ids.set(id, member)
          targets.push({ id, masked: member.masked })
          sentences.push({ id, text: member.masked.text, context: false })
        } else {
          sentences.push({ id: '', text: member.masked.text, context: true })
        }
      }
      const section = sectionAt(headings, members[0].from)
      paragraphs.push({ container: members[0].container, ...(section ? { section } : {}), sentences })
    }

    const request: PromptRequest = {
      language: languageOf(doc, format),
      docClass: format === 'latex' ? documentClassOf(doc) : null,
      ...(typst ? { typst } : {}),
      ...(format === 'markdown' || format === 'text' ? { format } : {}),
      variant,
      ...(title ? { title } : {}),
      style,
      paragraphs,
    }
    return { request, targets, ids }
  }

  /** Sends a job; false when none of its sentences is left in the text. */
  private send(job: Job, context: KeyContext, resolved: Resolved): boolean {
    const { request, targets, ids } = this.buildRequest(job, resolved.variant, resolved.style)
    if (targets.length === 0) return false
    const controller = new AbortController()
    this.inFlight.set(controller, new Set([...ids.values()].map(unit => unit.hash)))
    const claimed = [...new Set([...ids.values()].map(unit => cacheKey(context, unit.hash)))]
    this.deps.tabs?.claim(claimed)
    const generation = this.generation
    const reported = new Set<string>()
    const unreported = () =>
      [...ids.entries()].filter(([id]) => !reported.has(id)).map(([, unit]) => unit)
    const check = this.deps.check ?? checkBatch

    check({
      request,
      targets,
      settings: resolved.model.settings,
      slot: resolved.model.slot,
      signal: controller.signal,
      onResult: result => {
        if (generation !== this.generation) return
        const unit = ids.get(result.id)
        if (!unit) return
        reported.add(result.id)
        this.remember(context, unit, result.edits)
        this.pass?.checked.add(unit.hash)
        this.deliverKnown(context)
        if (this.pass) this.setStatus(this.currentStatus(context))
      },
    })
      .then(({ malformed }) => {
        if (generation !== this.generation) return
        // Left out or unusable is unanswered, not clean
        this.retryOrGiveUp({ units: unreported(), retried: job.retried }, context, malformed)
      })
      .catch(error => {
        if (generation !== this.generation) return
        this.handleError(error, { units: unreported(), retried: job.retried }, context)
      })
      .finally(() => {
        this.inFlight.delete(controller)
        this.deps.tabs?.release(claimed)
        this.flushOutbox()
        if (generation === this.generation && !this.destroyed) this.schedule(0)
      })
    return true
  }

  /**
   * A sentence's result, with the text it was checked in and the contexts of
   * every place it stands now (a repeated sentence is sent once).
   */
  private remember(context: KeyContext, unit: Unit, edits: MaskedEdit[]) {
    const key = cacheKey(context, unit.hash)
    const places = this.units().filter(other => other.hash === unit.hash)
    const contexts = (places.length > 0 ? places : [unit]).map(place => this.contextOf(place))
    const before = this.cache.get(key)
    this.cache.set(key, {
      edits,
      rejected: before?.rejected ?? [],
      text: unit.masked.text,
      contexts: contextsOf({ edits, contexts: mergeContexts([], contexts) }, before),
    })
    const { rejected: _rejected, ...entry } = this.cache.get(key)!
    this.outbox.push({ key, entry })
    this.deps.tabs?.publish(key, entry)
  }

  /**
   * Once more, in halves when the reply itself failed; after that the
   * sentences stay unmarked and are not asked again this session.
   */
  private retryOrGiveUp(job: Job, context: KeyContext, halve = true) {
    if (job.units.length === 0) return
    if (job.retried) {
      for (const unit of job.units) this.unanswered.add(cacheKey(context, unit.hash))
      return
    }
    const half = halve ? Math.ceil(job.units.length / 2) : job.units.length
    this.retries.push({ units: job.units.slice(0, half), retried: true })
    if (job.units.length > half) {
      this.retries.push({ units: job.units.slice(half), retried: true })
    }
  }

  private handleError(error: unknown, rest: Job, context: KeyContext) {
    const code = error instanceof ProviderError ? error.code : undefined
    if (code === 'aborted') return
    if (code === 'outputTruncated') {
      this.retryOrGiveUp(rest, context)
      return
    }
    if (code === 'aiCreditsExhausted') {
      this.stoppedMessage = i18next.t(
        'ai_assist_credits_exhausted_title',
        'AI credits exhausted'
      )
      this.stoppedForCredits = true
      this.setStatus(this.stoppedStatus())
      return
    }
    if (code === 'providerAuth' || code === 'modelsUnsupported') {
      this.stoppedMessage = i18next.t(
        'ai_language_suggestions_unavailable',
        'Language suggestions are currently unavailable.'
      )
      this.stoppedForCredits = false
      this.setStatus(this.stoppedStatus())
      return
    }
    // No retry on a timer: the next edit tries again quietly
    this.failed = i18next.t(
      'ai_language_suggestions_check_failed',
      'Couldn’t finish checking. It will try again after your next edit.'
    )
    this.setStatus({ kind: 'error', message: this.failed })
  }
}
