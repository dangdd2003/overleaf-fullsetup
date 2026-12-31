import { diffArrays } from 'diff'
import { KEYED_COMMAND_PATTERN } from '../writing-tools/latex-patterns'
import { braceBalance } from '../writing-tools/latex-check'
import { checkTypst, typstProblems } from '../writing-tools/typst'

/** Where the equation goes in the model's passage. */
export const SLOT = '<equation/>'
const SLOT_SPELLINGS = /<equation\s*\/>/g

export function normalizeSlots(passage: string): string {
  return passage.replace(SLOT_SPELLINGS, SLOT)
}

/** Every key of `\cite…`, `\ref`, `\eqref`, `\cref`, `\label`… in the text. */
export function keysIn(text: string): Set<string> {
  const keys = new Set<string>()
  for (const match of text.matchAll(KEYED_COMMAND_PATTERN)) {
    for (const key of match[3].split(',')) {
      if (key.trim()) keys.add(key.trim())
    }
  }
  return keys
}

/** Models like `<passage>\n…\n</passage>`: a newline the original lacks is formatting, not an edit. */
export function alignEdges(reply: string, original: string): string {
  let text = reply
  if (!original.startsWith('\n') && text.startsWith('\n')) text = text.slice(1)
  if (!original.endsWith('\n') && text.endsWith('\n')) text = text.slice(0, -1)
  return text
}

function tokens(text: string): string[] {
  return text.split(/(\s+)/).filter(Boolean)
}

/** Runs of changed words (`hunks`) and how many words they add or remove. */
export function editStats(original: string, result: string): { hunks: number; words: number } {
  let hunks = 0
  let words = 0
  let inHunk = false
  for (const part of diffArrays(tokens(original), tokens(result))) {
    if (part.added || part.removed) {
      if (!inHunk) hunks++
      inHunk = true
      words += part.value.filter(token => /\S/.test(token)).length
    } else if (part.value.some(token => /\S/.test(token))) {
      inHunk = false
    }
  }
  return { hunks, words }
}

export type GuardResult =
  | { ok: true; editCount: number; changedWords: number }
  | { ok: false; problems: string[] }

const MAX_CHANGED_WORDS = 12

function blankLines(text: string): number {
  return (text.match(/\n[ \t]*\n/g) ?? []).length
}

function commentCount(text: string): number {
  return [...text.matchAll(/(?<!\\)%/g)].length
}

/** Every `\begin`/`\end` name with its count, as one comparable string. */
function environmentCounts(text: string): string {
  const counts = new Map<string, number>()
  for (const match of text.matchAll(/\\(begin|end)\s*\{([^}]+)\}/g)) {
    const key = `${match[1]}:${match[2].trim()}`
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  return [...counts]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, count]) => `${key}=${count}`)
    .join(',')
}

function latexPassageProblems(was: string, now: string): string[] {
  const problems: string[] = []
  const kept = keysIn(now)
  const lost = [...keysIn(was)].filter(key => !kept.has(key))
  if (lost.length > 0) problems.push(`Keep these keys: ${lost.join(', ')}.`)
  if (braceBalance(now) !== braceBalance(was)) {
    problems.push('Keep the braces in the passage balanced as they were.')
  }
  if (environmentCounts(now) !== environmentCounts(was)) {
    problems.push('Do not add or remove \\begin or \\end in the passage.')
  }
  if (commentCount(now) > commentCount(was)) {
    problems.push('Do not add comments to the passage.')
  }
  return problems
}

function typstPassageProblems(was: string, now: string): string[] {
  const problems = typstProblems(was, now)
  if (checkTypst(was, now).some(({ kind }) => kind === 'droppedKey')) {
    problems.push('Keep every label, reference and citation of the passage.')
  }
  const comments = (text: string) => text.match(/(?<!:)\/\/|\/\*/g)?.length ?? 0
  if (comments(now) > comments(was)) {
    problems.push('Do not add comments to the passage.')
  }
  return problems
}

/** A command with its argument: what an edit around math must never lose. */
const LATEX_COMMAND = /\\[A-Za-z@]+\*?(?:\s*\[[^\]]*\])?(?:\s*\{[^{}]*\})?/g
/** Commands that shape the document: an edit around math never adds one either. */
const LATEX_STRUCTURE =
  /\\(?:documentclass|usepackage|input|include|bibliography(?:style)?|addbibresource|printbibliography|part|chapter|(?:sub)*section|(?:sub)?paragraph|label|maketitle|tableofcontents|appendix|newpage|clearpage|(?:re)?newcommand|def|item|begin|end)(?![A-Za-z])/g
/** Typst calls, headings and labels; `$…$` math has none of these. */
const TYPST_STRUCTURE =
  /#[A-Za-z_][\w-]*(?:\([^()\n]*\))?|^[ \t]*=+[ \t][^\n]*|<[\p{L}\p{N}_\-.:]+>/gmu
/** Markdown headings, fences, table rows, rules, definitions, list and quote markers, links, HTML. */
const MARKDOWN_STRUCTURE =
  /^[ \t]*(?:#{1,6}[ \t][^\n]*|(?:```|~~~)[^\n]*|\|[^\n]*|(?:-{3,}|\*{3,}|_{3,})[ \t]*$|\[[^\]\n]+\]:[^\n]*|[-*+][ \t]|\d+[.)][ \t]|>)|\]\([^)\n]*\)|<\/?[A-Za-z][^<>\n]*>/gm

export type PassageFormat = 'latex' | 'typst' | 'markdown'

function counts(text: string, pattern: RegExp): Map<string, number> {
  const found = new Map<string, number>()
  for (const [match] of text.matchAll(pattern)) {
    const key = match.replace(/\s+/g, ' ').trim()
    found.set(key, (found.get(key) ?? 0) + 1)
  }
  return found
}

/** Whether `now` has as many of everything `pattern` finds in `was`. */
function keeps(was: string, now: string, pattern: RegExp): boolean {
  const left = counts(now, pattern)
  return [...counts(was, pattern)].every(([key, count]) => (left.get(key) ?? 0) >= count)
}

/**
 * Companion edits never delete or change the document's structure, whatever
 * the model was told: this is checked here, not asked for.
 */
function structureKept(was: string, now: string, format: PassageFormat): boolean {
  if (format === 'typst') {
    return keeps(was, now, TYPST_STRUCTURE) && keeps(now, was, TYPST_STRUCTURE)
  }
  if (format === 'markdown') {
    return keeps(was, now, MARKDOWN_STRUCTURE) && keeps(now, was, MARKDOWN_STRUCTURE)
  }
  return keeps(was, now, LATEX_COMMAND) && keeps(now, was, LATEX_STRUCTURE)
}

/** Lines with words: none below the math may vanish. */
function wordLines(text: string): number {
  return text.split('\n').filter(line => /[\p{L}\p{N}]/u.test(line)).length
}

/**
 * Whether the model's passage only made the small edits it was allowed:
 * the slot once, every key kept, balanced braces, unchanged environments
 * and structure, no removed line below the math, no added comments or blank
 * lines, and at most 12 changed words.
 */
export function guardPassage(
  original: { before: string; after: string },
  reply: string,
  format: PassageFormat = 'latex'
): GuardResult {
  const pieces = normalizeSlots(reply).split(SLOT)
  if (pieces.length !== 2) {
    return { ok: false, problems: [`The <passage> must contain ${SLOT} exactly once.`] }
  }
  const [left, right] = pieces
  const problems: string[] = []
  const was = original.before + original.after
  const now = left + right
  if (format === 'typst') {
    problems.push(...typstPassageProblems(was, now))
  } else {
    problems.push(...latexPassageProblems(was, now))
  }
  // A lost key or environment is already named above
  if (
    problems.length === 0 &&
    (!structureKept(was, now, format) || wordLines(right) < wordLines(original.after))
  ) {
    problems.push('Do not remove or change commands, headings or lines around the math.')
  }
  if (blankLines(now) > blankLines(was)) {
    problems.push('Do not add blank lines to the passage.')
  }
  if (problems.length > 0) return { ok: false, problems }
  const before = editStats(original.before, left)
  const after = editStats(original.after, right)
  const changedWords = before.words + after.words
  if (changedWords > MAX_CHANGED_WORDS) {
    return {
      ok: false,
      problems: [`Change at most ${MAX_CHANGED_WORDS} words around the equation.`],
    }
  }
  return { ok: true, editCount: before.hunks + after.hunks, changedWords }
}
