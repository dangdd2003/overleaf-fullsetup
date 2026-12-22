import { stripFences, withoutReasoning } from '../writing-tools/parse-output'

export type ParsedSentence = {
  id: string
  /** Which result: the correction, or the rewording (prompt.ts). */
  kind: 'grammar' | 'style'
  text: string
}

export type ParsedReply = {
  sentences: ParsedSentence[]
  /** The model said nothing needs a change. */
  none: boolean
  /** A finished reply with an invalid or unfinished record. */
  malformed: boolean
}

/** `<s id="s1" kind="grammar" why="…">`, attributes in any order; no kind is a correction. */
const SENTENCE = /<s((?:\s+[a-z]+\s*=\s*"[^"<>]*")+)\s*>([\s\S]*?)<\/s>/y
const ATTRIBUTE = /([a-z]+)\s*=\s*"([^"]*)"/g
const NONE = /^<none\s*\/?>$/
const WHITESPACE = /\s*/y
export const REPLY_TAG =
  /<\/?(?:s|c|paragraph|document|none|think|thinking|reasoning)(?=[\s/>]|$)/i

/**
 * Reads a reply, complete or still streaming. Only closed sentences count,
 * so a sentence is never shown half-written.
 */
export function parseReply(raw: string, done: boolean): ParsedReply {
  const visible = withoutReasoning(raw, false)
  if (visible === null) return { sentences: [], none: false, malformed: done }
  const text = stripFences(visible).trim()
  const sentences: ParsedSentence[] = []
  const seen = new Set<string>()
  if (NONE.test(text)) return { sentences, none: true, malformed: false }

  let offset = 0
  while (offset < text.length) {
    SENTENCE.lastIndex = offset
    const match = SENTENCE.exec(text)
    // A later record's closing tag cannot complete an earlier one. Stop at
    // the broken record rather than salvaging a nested record as its own edit.
    if (!match || REPLY_TAG.test(match[2])) break
    const attributes = Object.fromEntries(
      [...match[1].matchAll(ATTRIBUTE)].map(([, name, value]) => [name, value])
    )
    const id = attributes.id?.trim()
    const kind = attributes.kind?.trim() ?? 'grammar'
    const body = match[2].replace(/<\\\//g, '</').trim()
    if (!id || !body || (kind !== 'grammar' && kind !== 'style')) break

    WHITESPACE.lastIndex = SENTENCE.lastIndex
    WHITESPACE.exec(text)
    offset = WHITESPACE.lastIndex

    const key = `${id}\u0000${kind}`
    if (seen.has(key)) continue
    seen.add(key)
    sentences.push({ id, kind, text: body })
  }
  return { sentences, none: false, malformed: done && offset < text.length }
}
