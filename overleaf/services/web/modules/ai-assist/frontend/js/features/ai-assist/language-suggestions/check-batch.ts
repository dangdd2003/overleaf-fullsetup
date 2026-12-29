import { ProviderSettings } from '../providers/types'
import { ServerProviderClient } from '../providers/server-client'
import type { ModelSlot } from './preferences'
import {
  runWritingTool,
  StreamingClient,
} from '../writing-tools/run-writing-tool'
import { editsForCheck, MaskedEdit } from './edits'
import type { MaskedText } from './masked-text'
import { ParsedSentence, parseReply } from './parse-reply'
import {
  buildUserMessage,
  LANGUAGE_SUGGESTIONS_SYSTEM,
  TYPST_LANGUAGE_SUGGESTIONS_SYSTEM,
  MARKDOWN_LANGUAGE_SUGGESTIONS_SYSTEM,
  TEXT_LANGUAGE_SUGGESTIONS_SYSTEM,
  PROMPT_VERSION,
  PromptRequest,
} from './prompt'

export type CheckTarget = { id: string; masked: MaskedText }

/** Every language check shares its instructions: one prompt cache for all. */
export const LANGUAGE_CHECK_CACHE_KEY = `ai-assist:language-suggestions:${PROMPT_VERSION}`

/** A sentence's edits; [] when there is nothing to suggest. */
export type CheckResult = { id: string; edits: MaskedEdit[] }

/** Room for the changed sentences (twice with style), a little more than they take, and for any reasoning. */
export function maxTokensForBatch(targets: CheckTarget[], style = false): number {
  const chars = targets.reduce((n, target) => n + target.masked.text.length, 0)
  return Math.max(1024, Math.ceil((chars * (style ? 2 : 1)) / 3) + 256)
}

/**
 * Sends one batch and reports each target as soon as its sentence is
 * complete in the reply; a target without a usable answer is not reported.
 * Resolves `malformed` when any record is broken. A provider error rejects after the results
 * already reported.
 */
export async function checkBatch({
  request,
  targets,
  settings,
  slot = 'fast',
  signal,
  client,
  onResult,
}: {
  request: PromptRequest
  targets: CheckTarget[]
  settings: ProviderSettings
  slot?: ModelSlot
  signal?: AbortSignal
  client?: StreamingClient
  onResult: (result: CheckResult) => void
}): Promise<{ malformed: boolean }> {
  const byId = new Map(targets.map(target => [target.id, target]))
  const reported = new Set<string>()

  const report = (id: string, edits: MaskedEdit[]) => {
    reported.add(id)
    onResult({ id, edits })
  }

  /**
   * Reports each sentence once its results are in: its rewording (which
   * comes after its correction), a later sentence, or the end of the reply.
   * Without style, the correction is all there is.
   */
  const reportReady = (sentences: ParsedSentence[], done: boolean) => {
    type Results = { grammar?: string; style?: string; ok?: string }
    const byTarget = new Map<string, Results>()
    const order: Array<{ id: string; target: Results }> = []
    for (const sentence of sentences) {
      if (!byId.has(sentence.id)) break
      let record = byTarget.get(sentence.id)
      if (!record) {
        record = {}
        byTarget.set(sentence.id, record)
        order.push({ id: sentence.id, target: record })
      }
      record[sentence.kind] = sentence.text
    }
    order.forEach(({ id, target }, k) => {
      const ready =
        done ||
        !request.style ||
        target.style !== undefined ||
        target.ok !== undefined ||
        k < order.length - 1
      const unit = byId.get(id)
      if (!ready || !unit || reported.has(id)) return
      const edits = editsForCheck(unit.masked, request.style ? target : { grammar: target.grammar })
      // Unusable (broken placeholders, markup, another sentence): unanswered
      if (edits) report(id, edits)
    })
  }

  const relay = new ServerProviderClient(settings)
  const languageClient: StreamingClient = {
    async *streamChat({ signal, retryPolicy, ...request }) {
      yield* relay.streamNdjson('/ai-assist/providers/editor', {
        providerSettings: settings,
        editorFeature: 'language',
        ...(slot === 'main' ? { chatModel: 'advanced' } : {}),
        request,
        ...(retryPolicy ? { retryPolicy } : {}),
      }, signal)
    },
  }
  const reply = await runWritingTool({
    settings,
    system: request.typst
      ? TYPST_LANGUAGE_SUGGESTIONS_SYSTEM
      : request.format === 'markdown'
        ? MARKDOWN_LANGUAGE_SUGGESTIONS_SYSTEM
        : request.format === 'text'
          ? TEXT_LANGUAGE_SUGGESTIONS_SYSTEM
          : LANGUAGE_SUGGESTIONS_SYSTEM,
    messages: [{ role: 'user', content: buildUserMessage(request) }],
    maxTokens: maxTokensForBatch(targets, request.style),
    signal,
    client: client ?? languageClient,
    cacheKey: LANGUAGE_CHECK_CACHE_KEY,
    // Ghost-style marks with no status line: a retry is shown as nothing
    retryPolicy: 'inline',
    onText: text => reportReady(parseReply(text, false).sentences, false),
  })

  const parsed = parseReply(reply, true)
  reportReady(parsed.sentences, true)
  if (parsed.malformed || parsed.sentences.some(sentence => !byId.has(sentence.id))) {
    return { malformed: true }
  }
  if (parsed.none) {
    for (const target of targets) report(target.id, [])
  }
  return { malformed: false }
}
