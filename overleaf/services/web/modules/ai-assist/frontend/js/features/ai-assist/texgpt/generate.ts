import {
  AgentMessage,
  ModelRole,
  ProviderRetry,
  ProviderSettings,
  RequestMeta,
} from '../providers/types'
import { runWritingTool, StreamingClient } from '../writing-tools/run-writing-tool'
import { splitWhitespace } from '../writing-tools/prompt'
import { Expect, parseReply, ParsedReply } from './parse-output'
import {
  buildRepairMessage,
  TEXGPT_SYSTEM,
  TEXGPT_SYSTEM_TYPST,
  listGeneratorSystem,
} from './prompt'
import { checkTypst, editingTypst, typstProblems } from '../writing-tools/typst'
import { typstHeadings } from '../completion/typst-headings'
import {
  editWarnings,
  missingPackages,
  packageWarning,
  structureProblems,
  TexGptWarning,
} from './checks'

/** Room for a long table or figure; `runWritingTool` caps it at the model's limit. */
export const TEXGPT_MAX_TOKENS = 8192

export type TexGptOutcome =
  | {
      kind: 'latex'
      text: string
      /** Packages the code needs that the project does not load. */
      packages: string[]
      warnings: TexGptWarning[]
      /** The reply as sent, for a follow-up or retry conversation. */
      raw: string
    }
  | { kind: 'answer'; text: string; raw: string }
  | { kind: 'options'; options: string[]; raw: string }
  | { kind: 'unchanged' }
  | { kind: 'cannot'; reason: string }
  | { kind: 'empty' }

export type TexGptProgress =
  | { stage: 'writing'; reply: ParsedReply }
  | { stage: 'repairing' }

function squash(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

/**
 * One TeXGPT request: a single model call, its reply parsed and checked
 * deterministically, and — only when the LaTeX structure is broken — one
 * repair turn that shows the model its own reply and the problems. The
 * repaired version is kept only when it is better.
 *
 * `original` is the text being replaced, as it is in the document
 * (surrounding whitespace included); empty when inserting.
 */
export async function generateTexGpt({
  messages,
  expect = 'latex',
  original = '',
  loaded,
  docClass,
  settings,
  signal,
  onProgress,
  client,
  onRetry,
  modelOverride,
  onMeta,
}: {
  messages: AgentMessage[]
  expect?: Expect
  original?: string
  loaded: Set<string>
  docClass: string | null
  settings: ProviderSettings
  signal?: AbortSignal
  onProgress: (progress: TexGptProgress) => void
  client?: StreamingClient
  /** Each scheduled retry of the model call, and null once output flows again. */
  onRetry?: (retry: ProviderRetry | null) => void
  modelOverride?: ModelRole
  onMeta?: (meta: RequestMeta) => void
}): Promise<TexGptOutcome> {
  const typst = editingTypst()
  const problemsIn = typst ? typstProblems : structureProblems
  const call = (conversation: AgentMessage[], onText: (text: string) => void) =>
    runWritingTool({
      settings,
      system:
        expect !== 'latex'
          ? listGeneratorSystem(expect, typst)
          : typst
            ? TEXGPT_SYSTEM_TYPST
            : TEXGPT_SYSTEM,
      messages: conversation,
      maxTokens: TEXGPT_MAX_TOKENS,
      signal,
      onText,
      onRetry,
      client,
      retryPolicy: 'interactive',
      editorFeature: 'texgpt',
      modelOverride,
      onMeta,
    })

  const raw = await call(messages, text =>
    onProgress({
      stage: 'writing',
      reply: parseReply(text, false, expect, typst),
    })
  )
  const reply = parseReply(raw, true, expect, typst)
  if (reply.kind === 'cannot') return { kind: 'cannot', reason: reply.reason }
  if (reply.kind === 'answer') {
    return reply.text ? { kind: 'answer', text: reply.text, raw } : { kind: 'empty' }
  }
  if (reply.kind === 'options') {
    return reply.options.length
      ? { kind: 'options', options: reply.options, raw }
      : { kind: 'empty' }
  }
  if (!reply.text.trim()) return { kind: 'empty' }

  const replacing = original.trim() !== ''
  if (replacing && squash(reply.text) === squash(original)) {
    return { kind: 'unchanged' }
  }
  // The selection's surrounding whitespace is the document's; put it back
  const { lead, trail } = splitWhitespace(original)
  // A `#` heading already in the text is code inside a raw block: leave it be
  const headings =
    typst && !/^[ \t]*#{1,6}[ \t]/m.test(original) ? typstHeadings : (text: string) => text
  const shape = (text: string) =>
    headings(replacing ? lead + text.trim() + trail : text)

  let text = shape(reply.text)
  let declared = reply.packages
  let finalRaw = raw
  let problems = problemsIn(original, text)
  if (problems.length > 0) {
    onProgress({ stage: 'repairing' })
    try {
      const repairedRaw = await call(
        [
          ...messages,
          { role: 'assistant', content: raw },
          { role: 'user', content: buildRepairMessage(problems, typst) },
        ],
        () => {}
      )
      const repaired = parseReply(repairedRaw, true, 'latex', typst)
      if (repaired.kind === 'latex' && repaired.text.trim()) {
        const repairedText = shape(repaired.text)
        const repairedProblems = problemsIn(original, repairedText)
        if (repairedProblems.length < problems.length) {
          text = repairedText
          declared = repaired.packages.length ? repaired.packages : declared
          finalRaw = repairedRaw
          problems = repairedProblems
        }
      }
    } catch (error) {
      if (signal?.aborted) throw error
      // The first version, with its warnings, is still worth showing
    }
  }

  const warnings: TexGptWarning[] = [
    ...problemsIn(original, text, 'author').map(message => ({
      kind: 'structure' as const,
      message,
    })),
    ...(!replacing
      ? []
      : typst
        ? checkTypst(original, text).flatMap(({ kind, message }) =>
            kind === 'droppedKey' || kind === 'addedKey' || kind === 'math'
              ? [{ kind, message }]
              : []
          )
        : editWarnings(original, text)),
  ]
  // Typst imports are written in the text; there is no preamble to add them to
  const missing = typst ? [] : missingPackages(text, declared, loaded, docClass)
  const note = packageWarning(missing)
  if (note) warnings.push(note)
  return { kind: 'latex', text, packages: missing, warnings, raw: finalRaw }
}
