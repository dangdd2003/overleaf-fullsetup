import i18next from 'i18next'
import { AssistantBlock } from '../../agent/agent-messages'
import { estimateTokens } from '../../agent/context/budget'

/**
 * Curated vocabulary for the idle / text-generating status line.
 *
 * No entry here may double as a tool verb (Reading, Editing, Searching,
 * Compiling, Creating, Listing, Mapping). Those belong to the activity line,
 * where they describe a call that is genuinely in flight.
 * `agent-status-line.test.tsx` enforces this.
 */
// Keep a stable word in the transcript; localize it only when rendering.
const pastForms: Record<string, string> = {
  // Overleaf and LaTeX flavour
  Overleafing: 'Overleafed',
  Typesetting: 'Typeset',
  Kerning: 'Kerned',
  Preambling: 'Preambled',
  TeXing: 'TeXed',
  Knuthing: 'Knuthed',
  Floating: 'Floated',
  Hyphenating: 'Hyphenated',
  Justifying: 'Justified',
  Glueing: 'Glued',
  Sectioning: 'Sectioned',
  Ligaturing: 'Ligatured',
  Paginating: 'Paginated',
  Badboxing: 'Badboxed',
  Lamporting: 'Lamported',
  BibTeXing: 'BibTeXed',
  TikZing: 'TikZed',
  Beamering: 'Beamered',
  XeLaTeXing: 'XeLaTeXed',
  LuaTeXing: 'LuaTeXed',
  Metafonting: 'Metafonted',
  Microtyping: 'Microtyped',
  Backslashing: 'Backslashed',
  'Brace-balancing': 'Brace-balanced',
  'Macro-expanding': 'Macro-expanded',
  Ampersanding: 'Ampersanded',
  Tabulating: 'Tabulated',
  Itemizing: 'Itemized',
  Enumerating: 'Enumerated',
  'Cross-referencing': 'Cross-referenced',
  Captioning: 'Captioned',
  Figuring: 'Figured',
  Theoremizing: 'Theoremized',
  Lemmatizing: 'Lemmatized',
  Subscripting: 'Subscripted',
  Superscripting: 'Superscripted',
  Italicizing: 'Italicized',
  Emboldening: 'Emboldened',
  'Small-capping': 'Small-capped',
  'Em-dashing': 'Em-dashed',
  Quadding: 'Quadded',
  Hfilling: 'Hfilled',
  Vspacing: 'Vspaced',
  Clearpaging: 'Clearpaged',
  Overfulling: 'Overfulled',
  Underfulling: 'Underfulled',
  Unboxing: 'Unboxed',
  'Widow-hunting': 'Widow-hunted',
  'Orphan-rescuing': 'Orphan-rescued',
  Penalizing: 'Penalized',
  Documentclassing: 'Documentclassed',
  Usepackaging: 'Usepackaged',
  Newcommanding: 'Newcommanded',
  Mathmoding: 'Mathmoded',
  'Dollar-signing': 'Dollar-signed',
  'Align-starring': 'Align-starred',
  Labeling: 'Labeled',
  Hyperreffing: 'Hyperreffed',
  PDFLaTeXing: 'PDFLaTeXed',
  Latexmking: 'Latexmked',
  SyncTeXing: 'SyncTeXed',
  ChkTeXing: 'ChkTeXed',
  Biblatexing: 'Biblatexed',
  Natbibbing: 'Natbibbed',
  Fontspeccing: 'Fontspecced',
  Baselineskipping: 'Baselineskipped',
  'Line-breaking': 'Line-broken',
  Indenting: 'Indented',
  Minipaging: 'Minipaged',
  Parboxing: 'Parboxed',
  Twocolumning: 'Twocolumned',
  Multicolumning: 'Multicolumned',
  Booktabbing: 'Booktabbed',
  Pgfplotting: 'Pgfplotted',
  Tcolorboxing: 'Tcolorboxed',
  Verbatimming: 'Verbatimmed',
  Escaping: 'Escaped',
  'Table-of-contenting': 'Table-of-contented',
  CTANing: 'CTANed',
  'Lion-taming': 'Lion-tamed',
  'Pi-approaching': 'Pi-approached',
  // Print shop flavour
  Gutenberging: 'Gutenberged',
  Letterpressing: 'Letterpressed',
  Typecasting: 'Typecast',
  Inking: 'Inked',
  Serifing: 'Serifed',
  'Font-fiddling': 'Font-fiddled',
  'Margin-nudging': 'Margin-nudged',
  'Galley-proofing': 'Galley-proofed',
  Glyphing: 'Glyphed',
  'River-fording': 'River-forded',
  'Drop-capping': 'Drop-capped',
  Dingbatting: 'Dingbatted',
  'Fleuron-sprinkling': 'Fleuron-sprinkled',
  // Overleaf itself
  Leafing: 'Leafed',
  'Page-turning': 'Page-turned',
  'Track-changing': 'Track-changed',
  Collaborating: 'Collaborated',
  'Rich-texting': 'Rich-texted',
  'Git-bridging': 'Git-bridged',
  Dropboxing: 'Dropboxed',
  Templating: 'Templated',
  'Word-counting': 'Word-counted',
  // Academic & editorial flavour
  arXiving: 'arXived',
  'Reviewer-2-appeasing': 'Reviewer-2-appeased',
  Rebutting: 'Rebutted',
  'Camera-readying': 'Camera-readied',
  'Deadline-dodging': 'Deadline-dodged',
  'Citation-hunting': 'Citation-hunted',
  Paraphrasing: 'Paraphrased',
  Caveating: 'Caveated',
  Abstracting: 'Abstracted',
  Appendixing: 'Appendixed',
  Acknowledging: 'Acknowledged',
  Hypothesizing: 'Hypothesized',
  Postulating: 'Postulated',
  Theorizing: 'Theorized',
  Pontificating: 'Pontificated',
  'Peer-reviewing': 'Peer-reviewed',
  Proofreading: 'Proofread',
  Annotating: 'Annotated',
  Footnoting: 'Footnoted',
  Citing: 'Cited',
  Drafting: 'Drafted',
  Composing: 'Composed',
  Articulating: 'Articulated',
  Preparing: 'Prepared',
  'Et-al-ing': 'Et-al-ed',
  'Ibid-ing': 'Ibid-ed',
  'QED-ing': 'QED-ed',
  Corollarizing: 'Corollarized',
  Axiomatizing: 'Axiomatized',
  'Tenure-tracking': 'Tenure-tracked',
  'H-indexing': 'H-indexed',
  // General whimsy
  Brewing: 'Brewed',
  Percolating: 'Percolated',
  Noodling: 'Noodled',
  Pondering: 'Pondered',
  Simmering: 'Simmered',
  Conjuring: 'Conjured',
  Cogitating: 'Cogitated',
  Mulling: 'Mulled',
  Puzzling: 'Puzzled',
  Tinkering: 'Tinkered',
  Whirring: 'Whirred',
  Ruminating: 'Ruminated',
  Marinating: 'Marinated',
  Wrangling: 'Wrangled',
  Herding: 'Herded',
  Spelunking: 'Spelunked',
  Concocting: 'Concocted',
  Musing: 'Mused',
  Deliberating: 'Deliberated',
  Frolicking: 'Frolicked',
  // Additional editorial verbs
  Aligning: 'Aligned',
  Analyzing: 'Analyzed',
  Checking: 'Checked',
  Formatting: 'Formatted',
  Indexing: 'Indexed',
  Organizing: 'Organized',
  Polishing: 'Polished',
  Reasoning: 'Reasoned',
  Refining: 'Refined',
  Reviewing: 'Reviewed',
  Structuring: 'Structured',
}

export const STATUS_WORDS: readonly string[] = Object.keys(pastForms)

function statusKey(word: string) {
  return word === 'Overleafing'
    ? 'overleafing'
    : word.toLowerCase().replace(/-/g, '_')
}

export function liveStatusLabel(word: string): string {
  return i18next.t(`ai_assist_status_word_${statusKey(word)}`, word)
}

/**
 * A different word from the one on screen.
 */
export function nextStatusWord(current: string | null): string {
  const choices = STATUS_WORDS.filter(word => word !== current)
  return choices[Math.floor(Math.random() * choices.length)]
}

function timeUnit(value: number, unit: 'minute' | 'second'): string {
  return value.toLocaleString(i18next.language || 'en', {
    style: 'unit', unit, unitDisplay: 'narrow',
  })
}

function durationLabel(totalSeconds: number, showZeroSeconds: boolean): string {
  if (totalSeconds < 60) return timeUnit(totalSeconds, 'second')
  const minutes = timeUnit(Math.floor(totalSeconds / 60), 'minute')
  const seconds = totalSeconds % 60
  return seconds || showZeroSeconds ? `${minutes} ${timeUnit(seconds, 'second')}` : minutes
}

export function formatElapsed(elapsedMs: number): string {
  const seconds = Math.floor(elapsedMs / 1000)
  return seconds < 1 ? '' : durationLabel(seconds, true)
}

export function formatDuration(elapsedMs: number): string {
  return durationLabel(Math.max(1, Math.round(elapsedMs / 1000)), false)
}

export function regularPastTense(trimmed: string): string {
  if (trimmed.endsWith('ed')) return trimmed
  if (trimmed.endsWith('ing')) {
    const base = trimmed.slice(0, -3)
    if (base.endsWith('e')) return `${base}d`
    return `${base}ed`
  }
  return `${trimmed}ed`
}

export function toPastTense(word: string): string {
  if (!word) return i18next.t('ai_assist_status_past_working', 'Worked')
  const trimmed = word.replace(/…$/, '').trim()
  if (trimmed === 'Thinking' || trimmed === 'Thought') {
    return i18next.t('ai_assist_status_past_thinking', 'Thought')
  }
  // Older transcripts stored the translated label instead of the stable word.
  const canonical = Object.hasOwn(pastForms, trimmed)
    ? trimmed
    : STATUS_WORDS.find(candidate => liveStatusLabel(candidate) === trimmed)
  if (canonical) {
    return i18next.t(
      `ai_assist_status_past_${statusKey(canonical)}`,
      pastForms[canonical]
    )
  }
  if (Object.values(pastForms).includes(trimmed)) return trimmed
  // A legacy label saved in another language cannot be inflected reliably.
  return i18next.t('ai_assist_status_past_working', 'Worked')
}

/**
 * Generates the completed status text in Claude Code's past-tense style:
 * e.g. "Brewed for 12s", "Worked for 1m 7s", "Typeset for 45s".
 */
export function formatCompletedStatus(word: string, elapsedMs: number): string {
  const pastWord = toPastTense(word)
  const duration = formatDuration(elapsedMs)
  return i18next.t('ai_assist_completed_status', '__action__ for __duration__', {
    action: pastWord,
    duration,
  })
}

/**
 * What the model is doing right now, read off the live stream the way Claude
 * Code's spinner reads it:
 * - requesting: waiting on the provider (no block yet, or a finished block
 *   the model has not followed up on)
 * - thinking: a thinking block is still streaming
 * - responding: reply text is streaming
 * - tool: a tool call has no result yet
 */
type LiveStatusMode = 'requesting' | 'thinking' | 'responding' | 'tool'

export function deriveStatusMode(blocks: AssistantBlock[]): LiveStatusMode {
  const last = blocks.at(-1)
  if (!last) return 'requesting'
  if (last.type === 'thinking') {
    return last.elapsedMs == null ? 'thinking' : 'requesting'
  }
  if (last.type === 'tool_call') {
    return last.call.result === undefined ? 'tool' : 'requesting'
  }
  return 'responding'
}

const blockTokenCache = new WeakMap<AssistantBlock, number>()

function estimateBlockTokens(block: AssistantBlock): number {
  if (block.type === 'thinking') {
    return estimateTokens(block.thinking ?? '')
  }
  if (block.type === 'text') {
    return estimateTokens(block.text ?? '')
  }
  return estimateTokens(JSON.stringify(block.call.args ?? ''))
}

/**
 * Tokens the model has streamed back this run: thinking, reply text and tool
 * arguments. An estimate, like every other count in the panel.
 */
export function countOutputTokens(blocks: AssistantBlock[]): number {
  let total = 0
  for (const block of blocks) {
    let count = blockTokenCache.get(block)
    if (count === undefined) {
      count = estimateBlockTokens(block)
      blockTokenCache.set(block, count)
    }
    total += count
  }
  return total
}

/**
 * "840", "1.2k", "12.4k" — Claude Code's token counter shape.
 */
export function formatTokenCount(tokens: number): string {
  if (i18next.language === 'en') {
    return tokens < 1000 ? `${tokens}` : `${(tokens / 1000).toFixed(1)}k`
  }
  return tokens.toLocaleString(i18next.language, {
    notation: 'compact', maximumFractionDigits: 1,
  })
}

/**
 * Claude Code's thinking ladder: the phrase climbs with how long the current
 * thinking burst has run. It says how long, never how close to done.
 */
export function thinkingPhrase(thinkingMs: number): string {
  if (thinkingMs >= 45000) {
    return i18next.t('ai_assist_thinking_deep', 'Deep in thought')
  }
  if (thinkingMs >= 30000) {
    return i18next.t('ai_assist_thinking_some_more', 'Thinking some more')
  }
  if (thinkingMs >= 20000) {
    return i18next.t('ai_assist_thinking_more', 'Thinking more')
  }
  if (thinkingMs >= 10000) {
    return i18next.t('ai_assist_thinking_still', 'Still thinking')
  }
  return i18next.t('ai_assist_thinking', 'Thinking')
}
