import {
  availableActions,
  JOINED_SENTENCE_WORDS,
  menuNotice,
  SelectionShape,
  SHORT_SENTENCE_WORDS,
  WritingActionId,
  WritingMenuNotice,
} from './actions'
import {
  COMMENT_PATTERN,
  KEYED_COMMAND_PATTERN,
  MATH_PATTERN,
} from './latex-patterns'
import { scanTypstProse } from '../language-suggestions/typst-prose'
import {
  scanMarkdownProse,
  scanTextProse,
} from '../language-suggestions/markdown-prose'
import type { Paragraph } from '../language-suggestions/prose'
import { writesProse } from './availability'
import { editingFormat } from './typst'
import {
  cursorContext,
  TextContainer,
} from '../inline-context/cursor-context'
import type { FileFormat } from '../inline-context/editor-format'

const WORD = /[\p{L}\p{N}]+(?:['’][\p{L}]+)?/gu

function countWords(text: string): number {
  return text.match(WORD)?.length ?? 0
}

/**
 * The prose a reader would see, for counting only: comments, math, keys and
 * command names are dropped. Hard line breaks inside a paragraph become
 * spaces, because a sentence segmenter treats every newline as a sentence end
 * and LaTeX source is usually hard-wrapped. Paragraphs, separated by a blank
 * line, \par, \item or an environment boundary, come out as "\n\n".
 */
export function proseOf(latex: string): string {
  return latex
    .replace(COMMENT_PATTERN, '$1')
    .replace(MATH_PATTERN, ' ')
    .replace(KEYED_COMMAND_PATTERN, ' ')
    .replace(
      /\\(?:begin|end)\s*\{[^}]*\}|\\(?:item|par)(?![a-zA-Z@])(?:\[[^\]]*\])?/g,
      '\n\n'
    )
    .replace(/\\[a-zA-Z@]+\*?/g, ' ')
    .replace(/\\./g, ' ')
    .replace(/[{}]/g, '')
    .replace(/~/g, ' ')
    .split(/\n[ \t]*\n\s*/)
    .map(paragraph => paragraph.replace(/[ \t]*\n[ \t]*/g, ' '))
    .join('\n\n')
}

/** The same for the formats that have a scanner of their own. */
const SCANNERS: Partial<Record<FileFormat, (source: string) => Paragraph[]>> = {
  typst: scanTypstProse,
  markdown: scanMarkdownProse,
  text: scanTextProse,
}

function scannedProseOf(paragraphs: Paragraph[]): string {
  return paragraphs
    .map(({ masked }) =>
      masked.text.replace(/\[\[[MCRX]\d+\]\]/g, ' ').replace(/\n/g, ' ')
    )
    .join('\n\n')
}

/** Words, sentences and the longest sentence of a selection. */
export function selectionShape(
  latex: string,
  format: FileFormat = 'latex'
): SelectionShape {
  const scan = SCANNERS[format]
  const prose = scan ? scannedProseOf(scan(latex)) : proseOf(latex)
  let sentences = 0
  let longestSentence = 0
  let joinable = 0
  const segmenter = new Intl.Segmenter(undefined, { granularity: 'sentence' })
  for (const paragraph of prose.split(/\n{2,}/)) {
    // Sentences are joined within a paragraph, never across one
    let previous = 0
    for (const { segment } of segmenter.segment(paragraph)) {
      const words = countWords(segment)
      if (words === 0) continue
      sentences++
      longestSentence = Math.max(longestSentence, words)
      if (
        previous > 0 &&
        Math.min(previous, words) <= SHORT_SENTENCE_WORDS &&
        previous + words <= JOINED_SENTENCE_WORDS
      ) {
        joinable++
      }
      previous = words
    }
  }
  return {
    words: countWords(prose),
    sentences,
    longestSentence,
    joinable,
    hasLetters: /\p{L}/u.test(prose),
    chars: latex.trim().length,
  }
}

/** The kind of text at `pos`: what the menu and the request are told. */
export function containerAt(
  doc: string,
  pos: number,
  format: FileFormat
): TextContainer {
  if (format === 'latex' || format === 'typst') {
    return cursorContext(doc, pos).container
  }
  if (format !== 'markdown') return 'text'
  // A selection may start at the line's marker, before the paragraph's words
  const newline = doc.indexOf('\n', pos)
  const lineEnd = newline === -1 ? doc.length : newline
  const found = scanMarkdownProse(doc).find(
    ({ masked }) =>
      masked.starts[0] <= lineEnd && pos <= masked.ends[masked.ends.length - 1]
  )
  return found?.container ?? 'text'
}

/** The Writing tools menu for a selection in a given kind of text. */
export function writingMenu(
  latex: string,
  container?: TextContainer
): { actions: WritingActionId[]; notice: WritingMenuNotice | null } {
  const format = editingFormat()
  const shape = selectionShape(latex, format)
  return {
    actions: writesProse(format) ? availableActions(shape, container) : [],
    notice: menuNotice(shape),
  }
}
