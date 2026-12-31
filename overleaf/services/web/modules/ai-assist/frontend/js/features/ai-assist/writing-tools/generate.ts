import {
  AgentMessage,
  ModelRole,
  ProviderRetry,
  ProviderSettings,
  RequestMeta,
} from '../providers/types'
import {
  buildRepairMessage,
  buildUserMessage,
  splitWhitespace,
  SYNONYMS_REMINDER,
  WRITING_TOOLS_SYSTEM,
  WRITING_TOOLS_SYSTEM_MARKDOWN,
  WRITING_TOOLS_SYSTEM_TEXT,
  WRITING_TOOLS_SYSTEM_TYPST,
  WritingRequest,
} from './prompt'
import { parseRewrite, parseSynonyms, wordKey } from './parse-output'
import { findingText, Reader } from '../utils/finding-text'
import { braceBalance, checkLatex, LatexWarning } from './latex-check'
import { maxTokensFor, runWritingTool, StreamingClient } from './run-writing-tool'
import { scriptWarning, ScriptWarning } from './script-support'
import { checkTypst, editingFormat } from './typst'
import { checkMarkdown } from './markdown'
import { writesProse } from './availability'

export type WritingWarning =
  | LatexWarning
  | { kind: 'context'; message: string }
  | ScriptWarning

export type WritingOutcome =
  | { kind: 'rewrite'; text: string; warnings: WritingWarning[] }
  | { kind: 'unchanged' }
  | { kind: 'synonyms'; options: string[] }
  | { kind: 'cannot'; reason: string }
  | { kind: 'empty' }

export type WritingProgress =
  | { stage: 'writing'; text: string; options: string[] }
  | { stage: 'repairing'; text: string }

/** Problems worth one automatic repair turn; an added key may be intended. */
const REPAIRABLE = new Set<WritingWarning['kind']>([
  'droppedKey',
  'math',
  'environment',
  'braces',
  'context',
])

/** Long enough that a match is a copy, not a coincidence. */
const ECHO_CHARS = 30

function squash(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

/** Where the last `count` non-blank characters of `text` begin. */
function tailStart(text: string, count: number): number {
  let index = text.length
  while (count > 0) if (/\S/.test(text[--index])) count--
  return index
}

/** Where the first `count` non-blank characters of `text` end. */
function headEnd(text: string, count: number): number {
  let index = 0
  while (count > 0) if (/\S/.test(text[index++])) count--
  return index
}

function visibleLength(text: string): number {
  return text.replace(/\s+/g, '').length
}

/** The braces, brackets and environments `text` leaves open or closes. */
function openness(text: string): string {
  const environments = new Map<string, number>()
  for (const [, command, name] of text.matchAll(
    /\\(begin|end)\s*\{([^{}]*)\}/g
  )) {
    const step = command === 'begin' ? 1 : -1
    environments.set(name, (environments.get(name) ?? 0) + step)
  }
  const unmatched = [...environments].filter(([, count]) => count !== 0).sort()
  const brackets = text.split('[').length - text.split(']').length
  return JSON.stringify([braceBalance(text), brackets, unmatched])
}

/**
 * Whether the result needs what matches the surrounding text: it is balanced as
 * the selection was, and would not be without it (`\end{itemize}` of a new
 * list inside another).
 */
function isOwn(original: string, result: string, rest: string): boolean {
  const wanted = openness(original)
  return openness(result) === wanted && openness(rest) !== wanted
}

/**
 * Where the result's end starts repeating the text after the selection. A run
 * shorter than ECHO_CHARS counts only when it is made of whole lines.
 */
function overrunAt(original: string, result: string, after: string): number {
  const text = squash(result)
  const next = squash(after)
  const source = squash(original)
  const newLine = /\n\s*$/.test(original) || /^[ \t\r]*\n/.test(after)
  for (let n = Math.min(text.length, next.length); n > 0; n--) {
    const run = next.slice(0, n)
    if (!text.endsWith(run) || source.includes(run)) continue
    const count = visibleLength(run)
    const at = tailStart(result, count)
    if (isOwn(original, result, result.slice(0, at))) continue
    if (
      run.length >= ECHO_CHARS ||
      (newLine &&
        /\n[ \t]*$/.test(result.slice(0, at)) &&
        /^[ \t\r]*(\n|$)/.test(after.slice(headEnd(after, count))))
    ) {
      return at
    }
  }
  return -1
}

/** overrunAt, mirrored: where the repeat of the text before ends. */
function underrunTo(original: string, result: string, before: string): number {
  const text = squash(result)
  const previous = squash(before)
  const source = squash(original)
  const newLine = /^\s*\n/.test(original) || /\n[ \t]*$/.test(before)
  for (let n = Math.min(text.length, previous.length); n > 0; n--) {
    const run = previous.slice(-n)
    if (!text.startsWith(run) || source.includes(run)) continue
    const count = visibleLength(run)
    const end = headEnd(result, count)
    if (isOwn(original, result, result.slice(end))) continue
    if (
      run.length >= ECHO_CHARS ||
      (newLine &&
        /^[ \t\r]*\n/.test(result.slice(end)) &&
        /(^|\n)[ \t]*$/.test(before.slice(0, tailStart(before, count))))
    ) {
      return end
    }
  }
  return -1
}

/**
 * The following block copied but not word for word to the end: a new paragraph
 * of the result that opens like the text after the selection.
 */
function copiesNextBlock(
  original: string,
  result: string,
  after: string
): boolean {
  const head = squash(after).slice(0, ECHO_CHARS)
  return (
    head.length === ECHO_CHARS &&
    /^\s*\n/.test(after) &&
    !squash(original).includes(head) &&
    result
      .split(/\n\s*\n/)
      .slice(1)
      .some((_, i, blocks) => squash(blocks.slice(i).join(' ')).startsWith(head))
  )
}

/** The rewrite without the run it copied from around the selection. */
function trimEchoes(
  original: string,
  result: string,
  before: string,
  after: string
): string {
  let text = result
  const end = overrunAt(original, text, after)
  // A reply that is nothing but context stays, with its warning
  if (end > 0) text = text.slice(0, end).trimEnd()
  const start = underrunTo(original, text, before)
  if (start > 0 && start < text.length) text = text.slice(start).trimStart()
  return text
}

/**
 * The result repeats text from around the selection: the model continued
 * into the context instead of stopping at the selection's end, or started
 * before it. Pasting it would duplicate that text in the document.
 */
export function contextEchoes(
  original: string,
  result: string,
  before: string,
  after: string,
  reader: Reader = 'author'
): WritingWarning[] {
  return overrunAt(original, result, after) !== -1 ||
    underrunTo(original, result, before) !== -1 ||
    copiesNextBlock(original, result, after)
    ? [
        {
          kind: 'context',
          message: findingText(reader)(
            'ai_assist_writing_repeats_context',
            'The result repeats text from around the selection'
          ),
        },
      ]
    : []
}

/** The syntax checks of the request's format; plain text has none. */
function checkSyntax(
  request: WritingRequest,
  original: string,
  result: string,
  reader: Reader
): LatexWarning[] {
  if (request.typst) return checkTypst(original, result, reader)
  if (request.format === 'markdown') {
    return checkMarkdown(original, result, reader)
  }
  if (request.format === 'text') return []
  const translate = request.action === 'translate'
  return checkLatex(original, result, { translate, reader })
}

function check(
  request: WritingRequest,
  original: string,
  result: string,
  doc: string | undefined,
  reader: Reader = 'author'
): WritingWarning[] {
  const warnings: WritingWarning[] = [
    ...checkSyntax(request, original, result, reader),
    ...contextEchoes(original, result, request.before, request.after, reader),
  ]
  const latex = !request.typst && !request.format
  if (request.action === 'translate' && doc !== undefined && latex) {
    const script = scriptWarning(request.targetLanguage, doc)
    if (script) warnings.push(script)
  }
  return warnings
}

function repairable(warnings: WritingWarning[]): WritingWarning[] {
  return warnings.filter(warning => REPAIRABLE.has(warning.kind))
}

/**
 * One writing-tool run: a single model call, its reply parsed and checked
 * deterministically, and — only when the check finds broken LaTeX or copied
 * context — one repair turn that shows the model its own reply and the
 * problems. The repaired version is kept only when it is better.
 *
 * `original` is the selection as it is in the document, surrounding
 * whitespace included; `request.selection` is the same text trimmed.
 */
export async function generate({
  request,
  original,
  doc,
  settings,
  signal,
  onProgress,
  client,
  onRetry,
  modelOverride,
  onMeta,
}: {
  request: WritingRequest
  original: string
  /** The open file, for checks that need the document's setup. */
  doc?: string
  settings: ProviderSettings
  signal?: AbortSignal
  onProgress: (progress: WritingProgress) => void
  client?: StreamingClient
  /** Each scheduled retry of the model call, and null once output flows again. */
  onRetry?: (retry: ProviderRetry | null) => void
  modelOverride?: ModelRole
  onMeta?: (meta: RequestMeta) => void
}): Promise<WritingOutcome> {
  const format = editingFormat()
  // Never a request for a .bib or code file, whoever asks
  if (!writesProse(format)) return { kind: 'cannot', reason: '' }
  const typst = format === 'typst'
  const markdown = format === 'markdown'
  request = {
    ...request,
    typst,
    ...(format === 'markdown' || format === 'text' ? { format } : {}),
  }
  const system = typst
    ? WRITING_TOOLS_SYSTEM_TYPST
    : markdown
      ? WRITING_TOOLS_SYSTEM_MARKDOWN
      : format === 'text'
        ? WRITING_TOOLS_SYSTEM_TEXT
        : WRITING_TOOLS_SYSTEM
  const user: AgentMessage = {
    role: 'user',
    content: buildUserMessage(request),
  }
  const call = (messages: AgentMessage[], onText: (text: string) => void) =>
    runWritingTool({
      settings,
      system,
      messages,
      maxTokens: maxTokensFor(request.selection),
      signal,
      onText,
      onRetry,
      client,
      retryPolicy: 'interactive',
      editorFeature: 'writing',
      modelOverride,
      onMeta,
    })

  if (request.action === 'synonyms') {
    const exclude = new Set((request.previous ?? []).map(wordKey))
    const fresh = (options: string[]) =>
      options.filter(option => !exclude.has(wordKey(option)))
    const ask = async (messages: AgentMessage[]) => {
      const raw = await call(messages, text => {
        const parsed = parseSynonyms(text, false, request.selection)
        onProgress({
          stage: 'writing',
          text: '',
          options: parsed.kind === 'synonyms' ? fresh(parsed.options) : [],
        })
      })
      const parsed = parseSynonyms(raw, true, request.selection)
      return {
        raw,
        // A refusal's explanation has no place among the word buttons
        cannot: parsed.kind === 'cannot',
        options: parsed.kind === 'synonyms' ? fresh(parsed.options) : [],
      }
    }
    let answer = await ask([user])
    if (!answer.cannot && !answer.options.length) {
      try {
        answer = await ask(
          answer.raw.trim()
            ? [
                user,
                { role: 'assistant', content: answer.raw },
                { role: 'user', content: SYNONYMS_REMINDER },
              ]
            : [user]
        )
      } catch (error) {
        if (signal?.aborted) throw error
      }
    }
    if (answer.options.length) {
      return { kind: 'synonyms', options: answer.options }
    }
    // It answered, but proposed nothing other than what is there
    return !answer.cannot && answer.raw.trim()
      ? { kind: 'unchanged' }
      : { kind: 'empty' }
  }

  const { lead, trail } = splitWhitespace(original)
  const raw = await call([user], text => {
    const parsed = parseRewrite(
      text,
      false,
      typst,
      markdown,
      request.selection
    )
    onProgress({
      stage: 'writing',
      text: parsed.kind === 'rewrite' ? parsed.text : '',
      options: [],
    })
  })
  const parsed = parseRewrite(raw, true, typst, markdown, request.selection)
  if (parsed.kind === 'cannot') {
    return { kind: 'cannot', reason: parsed.reason }
  }
  const clean = (rewrite: string) =>
    trimEchoes(original, rewrite, request.before, request.after)
  const rewrite = clean(parsed.text)
  if (!rewrite) return { kind: 'empty' }
  if (squash(rewrite) === squash(request.selection)) {
    return { kind: 'unchanged' }
  }

  let text = lead + rewrite + trail
  let warnings = check(request, original, text, doc)
  const problems = repairable(warnings)
  // The author's own instruction may ask for exactly what the check flags
  const custom =
    request.action === 'rephrase' && request.rephrase?.prompt?.trim()
  if (problems.length === 0 || custom) {
    return { kind: 'rewrite', text, warnings }
  }

  onProgress({ stage: 'repairing', text: rewrite })
  let repairedRaw: string
  try {
    repairedRaw = await call(
      [
        user,
        { role: 'assistant', content: raw },
        {
          role: 'user',
          content: buildRepairMessage(
            repairable(check(request, original, text, doc, 'model')).map(
              problem => problem.message
            )
          ),
        },
      ],
      () => {}
    )
  } catch (error) {
    if (signal?.aborted) throw error
    // The first version, with its warnings, is still worth showing
    return { kind: 'rewrite', text, warnings }
  }
  const repaired = parseRewrite(
    repairedRaw,
    true,
    typst,
    markdown,
    request.selection
  )
  if (repaired.kind === 'rewrite' && repaired.text) {
    const repairedText = lead + clean(repaired.text) + trail
    const repairedWarnings = check(request, original, repairedText, doc)
    if (repairable(repairedWarnings).length < problems.length) {
      text = repairedText
      warnings = repairedWarnings
    }
  }
  return { kind: 'rewrite', text, warnings }
}
