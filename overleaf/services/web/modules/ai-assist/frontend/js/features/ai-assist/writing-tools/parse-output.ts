import { unwrapTypstFence } from './typst'

export type ParsedRewrite =
  | { kind: 'rewrite'; text: string; complete: boolean }
  | { kind: 'cannot'; reason: string; complete: boolean }

export type ParsedSynonyms =
  | { kind: 'synonyms'; options: string[]; complete: boolean }
  | { kind: 'cannot'; reason: string; complete: boolean }

const OPEN = /<rewrite(?:\s[^<>]*)?>/i
const CLOSE = /<\/rewrite\s*>/gi
const CANNOT_OPEN = /<cannot(?:\s[^<>]*)?>/i
const CANNOT_CLOSE = /<\/cannot\s*>/i
const MAX_SYNONYMS = 8

/** The reply contract's own markup: never part of a result. */
const PROTOCOL = ['rewrite', 'cannot', 'selection']
const PROTOCOL_TAG = /<\/?(rewrite|cannot|selection)(?=[\s/>])[^<>]*>/gi

/**
 * Removes protocol tags, but not those `own`, the text the author selected,
 * holds itself.
 */
export function stripProtocolTags(text: string, own = ''): string {
  return text.replace(PROTOCOL_TAG, (tag, name: string) =>
    new RegExp(`</?${name}(?=[\\s/>])`, 'i').test(own) ? tag : ''
  )
}

/**
 * Drops a protocol tag cut off at the end ("<rewr"). In a finished reply a
 * bare "<" or "<r" may be the author's own, so it stays.
 */
function withoutCutTag(text: string, done: boolean): string {
  const cut = /<(\/?)([a-z]*)$/i.exec(text)
  if (!cut) return text
  const [, slash, name] = cut
  if (done && !slash && name.length < 3) return text
  return PROTOCOL.some(tag => tag.startsWith(name.toLowerCase()))
    ? text.slice(0, cut.index)
    : text
}

/** Drops a trailing fragment that could still grow into `tag` ("</rew"). */
export function withoutPartialTag(text: string, tag: string): string {
  for (let n = Math.min(tag.length - 1, text.length); n > 0; n--) {
    if (text.endsWith(tag.slice(0, n))) return text.slice(0, -n)
  }
  return text
}

export function stripFences(text: string): string {
  return text
    .replace(/^\s*```[a-zA-Z]*[ \t]*\n?/, '')
    .replace(/\n?```\s*$/, '')
}

/** A fence around the whole reply comes off; code blocks in the text stay. */
function unwrapMarkdownFence(text: string): string {
  const open = /^\s*```(?:markdown|md)[ \t]*\n/.exec(text)
  return open ? text.slice(open[0].length).replace(/\n?```\s*$/, '') : text
}

function finish(
  text: string,
  complete: boolean,
  typst: boolean,
  markdown: boolean,
  selection: string
): string {
  const unwrap = typst
    ? unwrapTypstFence
    : markdown
      ? unwrapMarkdownFence
      : stripFences
  const clean = unwrap(stripProtocolTags(text, selection))
  return complete ? clean.trim() : clean.trimStart()
}

const REASONING = /^\s*<(think|thinking|reasoning)>[\s\S]*?<\/\1>/
const OPEN_REASONING = /^\s*<(think|thinking|reasoning)>/

/**
 * Some models (DeepSeek, Qwen, gateways that flatten reasoning) put their
 * reasoning in the reply text. It is never part of the answer; while it is
 * still open there is nothing to show yet.
 */
export function withoutReasoning(raw: string, done: boolean): string | null {
  let text = raw
  while (REASONING.test(text)) text = text.replace(REASONING, '')
  const open = text.match(OPEN_REASONING)
  if (open) return done ? text.slice(open[0].length) : null
  return text
}

/** "Sure, here is the revised text:" and the like, which a model may put first. */
const PREFACE =
  /^\s*(?:(?:sure|certainly|of course)[,.!]?\s*)?(?:here(?:'s| is| are)|below is)\s+(?:the|your|a|an)\b[^\n]*?\b(?:text|version|rewrite|translation|paragraph|sentence|passage|selection)\b[^\n]*:[ \t]*\n+/i

function parseCannot(raw: string, done: boolean, tag: RegExpExecArray) {
  const rest = raw.slice(tag.index + tag[0].length)
  const end = rest.search(CANNOT_CLOSE)
  const reason = end === -1 ? withoutCutTag(rest, done) : rest.slice(0, end)
  return {
    kind: 'cannot' as const,
    reason: stripProtocolTags(reason).trim(),
    complete: done || end !== -1,
  }
}

/**
 * Reads a rewrite reply, complete or still streaming. The contract is one
 * <rewrite> block or one <cannot> block; a model that ignores it has its whole
 * reply (minus code fences) taken as the rewrite.
 */
export function parseRewrite(
  reply: string,
  done: boolean,
  typst = false,
  markdown = false,
  selection = ''
): ParsedRewrite {
  const raw = withoutReasoning(reply, done)
  if (raw === null) return { kind: 'rewrite', text: '', complete: false }
  const cannot = CANNOT_OPEN.exec(raw)
  const open = OPEN.exec(raw)
  if (cannot && (!open || cannot.index < open.index)) {
    return parseCannot(raw, done, cannot)
  }
  if (open) {
    const rest = raw.slice(open.index + open[0].length)
    const closes = [...rest.matchAll(CLOSE)]
    // A selection that holds the closing tag keeps its own: the last one ends
    const close = closes[selection.search(CLOSE) === -1 ? 0 : closes.length - 1]
    const complete = done || Boolean(close)
    const body = close ? rest.slice(0, close.index) : withoutCutTag(rest, done)
    return {
      kind: 'rewrite',
      text: finish(body, complete, typst, markdown, selection),
      complete,
    }
  }
  // Nothing to show while the reply could still be opening a tag
  const head = withoutCutTag(raw, done).trim()
  if (!head) return { kind: 'rewrite', text: '', complete: done }
  if (!done && PREFACE.test(`${head}\n`) && !head.includes('\n')) {
    return { kind: 'rewrite', text: '', complete: false }
  }
  const body = withoutCutTag(raw.replace(PREFACE, ''), done)
  return {
    kind: 'rewrite',
    text: finish(body, done, typst, markdown, selection),
    complete: done,
  }
}

/** Drops wrapping quotes and a closing full stop a list item may carry. */
export function cleanOption(option: string): string {
  return option
    .trim()
    .replace(/^(?:"(.+)"|“(.+)”|‘(.+)’)$/, '$1$2$3')
    .replace(/^([^.]*)\.$/, '$1')
    .trim()
}

// Not every browser has it, and this module loads with the editor
const words =
  typeof Intl.Segmenter === 'function'
    ? new Intl.Segmenter(undefined, { granularity: 'word' })
    : null

function wordCount(text: string): number {
  if (!words) return text.split(/\s+/).filter(Boolean).length
  return [...words.segment(text)].filter(part => part.isWordLike).length
}

/**
 * A synonym takes the capitals of the word it replaces. Lower case stays as
 * the model gave it: it may be a proper noun.
 */
function matchCase(option: string, selection: string): string {
  const letters = selection.match(/\p{L}/gu) ?? []
  if (!/\p{Lu}/u.test(letters[0] ?? '')) return option
  if (letters.length > 1 && !/\p{Ll}/u.test(selection)) {
    // Upper-casing a command name would break it
    return option.includes('\\') ? option : option.toUpperCase()
  }
  // "iPhone" and "eBay" keep their own capitals
  return /^\p{Ll}[\p{Ll}\p{M}]*(?![\p{L}\p{M}])/u.test(option)
    ? option.charAt(0).toUpperCase() + option.slice(1)
    : option
}

/** What makes two choices the same word. */
export function wordKey(text: string): string {
  return text.trim().normalize('NFC').toLowerCase()
}

/**
 * Reads a <synonyms><s>…</s></synonyms> reply, deduplicated, best first.
 * An item much longer than the selection is an explanation, not a synonym.
 */
export function parseSynonyms(
  reply: string,
  done: boolean,
  selection = ''
): ParsedSynonyms {
  const raw = withoutReasoning(reply, done)
  if (raw === null) return { kind: 'synonyms', options: [], complete: false }
  const cannot = CANNOT_OPEN.exec(raw)
  if (cannot) return parseCannot(raw, done, cannot)

  const count = wordCount(selection)
  const maxWords = selection ? Math.max(count + 3, count * 2) : Infinity
  const fits = (option: string) => wordCount(option) <= maxWords

  const text = stripProtocolTags(
    raw.replace(/^[ \t]*```.*$/gm, ''),
    selection
  )
  let options = [...text.matchAll(/<s>([\s\S]*?)<\/s>/gi)].map(m => m[1])
  if (options.length === 0 && done && !/<s>/i.test(text)) {
    // A model that ignored the format: one alternative per line or comma
    options = withoutCutTag(text, done)
      .replace(/<\/?synonyms>/gi, '')
      .split('\n')
      // "Here are some:" announces a list, it is not part of it
      .filter(line => !/[:：]\s*$/.test(line))
      .map(line =>
        line.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, '').split(/[,，、]/)
      )
      // One long piece makes the whole line prose, its short pieces too
      .filter(pieces => pieces.every(fits))
      .flat()
  }
  options = options.map(option =>
    cleanOption(option.replace(/<\/?(?:s|synonyms)>/gi, ''))
  )

  // The selected word is not a synonym of itself
  const seen = new Set([wordKey(selection)])
  const unique = options.filter(option => {
    const key = wordKey(option)
    if (!option || !fits(option) || seen.has(key)) return false
    seen.add(key)
    return true
  })
  return {
    kind: 'synonyms',
    options: unique
      .slice(0, MAX_SYNONYMS)
      .map(option => matchCase(option, selection)),
    complete: done || /<\/synonyms>/i.test(raw),
  }
}
