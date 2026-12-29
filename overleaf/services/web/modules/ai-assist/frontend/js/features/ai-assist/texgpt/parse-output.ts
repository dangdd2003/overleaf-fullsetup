import { keywordsFromBlock } from './generators'
import {
  cleanOption,
  stripFences,
  withoutPartialTag,
  withoutReasoning,
} from '../writing-tools/parse-output'
import { editingTypst, unwrapTypstFence } from '../writing-tools/typst'

/** What a request asks for: code, or a list of titles or keywords. */
export type Expect = 'latex' | 'titles' | 'keywords'

export type ParsedReply =
  | { kind: 'latex'; text: string; packages: string[]; complete: boolean }
  | { kind: 'answer'; text: string; complete: boolean }
  | { kind: 'cannot'; reason: string; complete: boolean }
  | { kind: 'options'; options: string[]; complete: boolean }

const MAX_OPTIONS = 8
const OPEN_TAGS = ['<latex>', '<answer>', '<cannot>', '<titles>', '<keywords>']

/** "Sure, here is the LaTeX code:" and the like, which a model may put first. */
const PREFACE =
  /^\s*(?:(?:sure|certainly|of course)[,.!]?\s*)?(?:here(?:'s| is| are)|below is)\b[^\n]*?\b(?:code|latex|snippet|table|figure|equation|text|version|abstract|titles?|keywords?)\b[^\n]*:[ \t]*\n+/i

/** The body of `<tag>…</tag>` opening at `at`; while streaming, without a half-written closing tag. */
function section(raw: string, tag: string, at: number, done: boolean) {
  const close = `</${tag}>`
  const rest = raw.slice(at + tag.length + 2)
  const end = rest.indexOf(close)
  if (end !== -1) return { body: rest.slice(0, end), closed: true }
  return { body: done ? rest : withoutPartialTag(rest, close), closed: false }
}

function packagesIn(raw: string): string[] {
  const match = raw.match(/<packages>([\s\S]*?)<\/packages>/)
  if (!match) return []
  const names = match[1]
    .split(/[\s,]+/)
    .map(name => name.trim())
    .filter(name => /^[A-Za-z][A-Za-z0-9-]*$/.test(name))
  return [...new Set(names)]
}

/** Fences and echoed tags removed; leading blank lines dropped, indentation kept. */
function cleanLatex(text: string, complete: boolean, typst: boolean): string {
  const clean = (typst ? unwrapTypstFence(text) : stripFences(text))
    .replace(/<\/?(?:latex|typst|selection|request|packages)>/g, tag =>
      // `<typst>` is a label in LaTeX-free text only when this is not a .typ file
      !typst && tag.endsWith('typst>') ? tag : ''
    )
    .replace(/^\s*\n/, '')
  return complete ? clean.replace(/\s+$/, '') : clean
}

const LIST_MARKER = /^(?:[-*•]|\d+[.)])\s+/
// e.g. "Keywords: …", "**Từ khóa:** …"; the heading isn't a keyword.
const LABELLED_TERMS = /^[^:：,;]{1,60}[:：](?:\*\*)?\s*(.+[,;].+)$/

function plainOptions(raw: string, item: 't' | 'k', wrapped: boolean): string[] {
  if (item === 'k' && raw.includes('\\')) {
    const terms = keywordsFromBlock(raw)
    if (terms.length) return terms
  }
  const lines = stripFences(raw).replace(PREFACE, '').split('\n').map(line => line.trim())
  const marked = lines.filter(line => LIST_MARKER.test(line))
  // Ignore commentary before or after a marked list.
  if (marked.length) return marked.map(line => line.replace(LIST_MARKER, ''))
  if (item === 'k') {
    for (const line of lines) {
      const labelled = LABELLED_TERMS.exec(line)
      if (labelled) return labelled[1].split(/[,;]/)
    }
  }
  // Don't turn an explanatory answer or arbitrary LaTeX into an editor action.
  if (wrapped) return []
  const bare = lines.filter(line => !/[:：]\s*$/.test(line))
  return item === 'k' ? bare.flatMap(line => line.split(/[,;]/)) : bare
}

function optionsIn(reply: string, item: 't' | 'k', done: boolean, wrapped = false): string[] {
  // Some models spell the item tag out: <title>…</title> for <t>…</t>
  const raw = reply.replace(
    item === 't' ? /<(\/?)title>/g : /<(\/?)keyword>/g,
    `<$1${item}>`
  )
  let found = [
    ...raw.matchAll(new RegExp(`<${item}>([\\s\\S]*?)</${item}>`, 'g')),
  ].map(match => match[1])
  if (!found.length && done && !raw.includes(`<${item}>`)) {
    found = plainOptions(raw, item, wrapped)
  }
  const seen = new Set<string>()
  return found
    .map(option => cleanOption(option.replace(/<\/?[tk]>/g, '')))
    .filter(option => {
      const key = option.toLowerCase()
      if (!option || seen.has(key)) return false
      seen.add(key)
      return true
    })
    .slice(0, MAX_OPTIONS)
}

/**
 * Reads a TeXGPT reply, complete or still streaming. The contract is one
 * <latex> block (with an optional <packages> list), an <answer>, a <cannot>,
 * or for generators <titles>/<keywords>. A model that ignores it has its
 * reply taken as LaTeX — only the fenced block when it wrapped the code in
 * prose — or, for generators, one option per line.
 */
export function parseReply(
  reply: string,
  done: boolean,
  expect: Expect = 'latex',
  typst = editingTypst()
): ParsedReply {
  const empty: ParsedReply =
    expect === 'latex'
      ? { kind: 'latex', text: '', packages: [], complete: false }
      : { kind: 'options', options: [], complete: false }
  const raw = withoutReasoning(reply, done)
  if (raw === null) return empty

  const tags: string[] = typst ? [...OPEN_TAGS, '<typst>'] : [...OPEN_TAGS]
  const first = tags
    .map(tag => ({ tag, at: raw.indexOf(tag) }))
    .filter(found => found.at !== -1)
    .sort((a, b) => a.at - b.at)[0]
  const name = first?.tag.slice(1, -1)
  const { body, closed } = first && name
    ? section(raw, name, first.at, done)
    : { body: raw, closed: false }
  const complete = done || closed
  if (name === 'cannot') return { kind: 'cannot', reason: body.trim(), complete }

  // The selected generator, not the model's choice of wrapper, determines the UI.
  if (expect !== 'latex') {
    const wrapped = name === 'answer' || name === 'latex' || name === 'typst'
    const options = !name || name === expect || wrapped
      ? optionsIn(body, expect === 'titles' ? 't' : 'k', complete, wrapped)
      : []
    return { kind: 'options', options, complete }
  }
  if (first) {
    switch (name) {
      case 'answer':
        return {
          kind: 'answer',
          text: complete ? body.trim() : body.trimStart(),
          complete,
        }
      case 'titles':
        return { kind: 'options', options: optionsIn(body, 't', complete), complete }
      case 'keywords':
        return { kind: 'options', options: optionsIn(body, 'k', complete), complete }
      default:
        return {
          kind: 'latex',
          text: cleanLatex(body, complete, typst),
          packages: packagesIn(raw),
          complete,
        }
    }
  }

  // Nothing to show while the reply could still be opening a tag or a preface
  const head = raw.trimStart()
  if (!done && tags.some(tag => tag.startsWith(head))) return empty
  if (!done && !head.includes('\n') && PREFACE.test(`${head}\n`)) return empty

  const untagged = raw.replace(PREFACE, '')
  // In Typst, only a fence naming Typst wraps the code; others are raw blocks
  const fence = (
    typst
      ? /```(?:typst|typ)[ \t]*\n([\s\S]*?)(\n```|$)/
      : /```[a-zA-Z]*[ \t]*\n([\s\S]*?)(\n```|$)/
  ).exec(untagged)
  if (
    fence &&
    (untagged.slice(0, fence.index).trim() ||
      untagged.slice(fence.index + fence[0].length).trim())
  ) {
    return {
      kind: 'latex',
      text: cleanLatex(fence[1], done, typst),
      packages: [],
      complete: done,
    }
  }
  return {
    kind: 'latex',
    text: cleanLatex(untagged, done, typst),
    packages: packagesIn(raw),
    complete: done,
  }
}
