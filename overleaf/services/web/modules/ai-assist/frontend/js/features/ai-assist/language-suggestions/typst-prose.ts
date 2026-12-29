import {
  TypstToken,
  walkTypst,
} from '@/features/source-editor/languages/typst/walk-typst'
import type { TextContainer } from '../inline-context/cursor-context'
import { MaskedBuilder, PlaceholderKind } from './masked-text'
import type { Paragraph } from './prose'

/** One markup block being read: the document, or a `[content]` block. */
type Level = {
  builder: MaskedBuilder
  base: TextContainer
  container: TextContainer
  /** Code, math, a reference… not yet known to be inside the paragraph. */
  pending: { from: number; to: number; kind: PlaceholderKind } | null
  /** Whitespace after `pending`. */
  space: { from: number; to: number; kind: 'space' | 'break' } | null
}

const PROSE_STYLE =
  /^(?:heading|strong|emphasis)(?: (?:heading|strong|emphasis))*$/
const WORD_CHAR = /[\p{L}\p{N}]/u

const level = (base: TextContainer): Level => ({
  builder: new MaskedBuilder(),
  base,
  container: base,
  pending: null,
  space: null,
})

/**
 * The prose of a Typst file, paragraph by paragraph: markup only. Code, math,
 * raw text, links and references are placeholders inside a sentence, or are
 * left out when they stand on their own lines; comments and labels are left
 * out. Text in a `[content]` block is a paragraph of its own.
 */
export function scanTypstProse(doc: string): Paragraph[] {
  const out: Paragraph[] = []
  const levels = [level('text')]

  const startsLine = (from: number) =>
    !doc.slice(doc.lastIndexOf('\n', from - 1) + 1, from).trim()
  const endsLine = (to: number) =>
    /^[ \t]*(?:\n|\/\/|$)/.test(doc.slice(to, to + 200))
  /** Math or code on lines of its own is not part of a sentence. */
  const ownLines = ({ from, to, kind }: NonNullable<Level['pending']>) =>
    (kind === 'M' || kind === 'X') && startsLine(from) && endsLine(to)

  const emit = (l: Level) => {
    const masked = { ...l.builder.build(), typst: true }
    if (masked.text.length > 0) out.push({ container: l.container, masked })
    l.builder = new MaskedBuilder()
  }
  const place = (l: Level) => {
    const { from, to, kind } = l.pending!
    l.builder.pushPlaceholder(kind, from, to, doc.slice(from, to))
  }
  /** Ends the paragraph. */
  const flush = (l: Level, container: TextContainer = l.base) => {
    if (l.pending && l.builder.length > 0 && !ownLines(l.pending)) place(l)
    emit(l)
    l.pending = l.space = null
    l.container = container
  }
  const hide = (l: Level, { from, to }: TypstToken, kind: PlaceholderKind) => {
    l.pending ??= { from, to, kind }
    l.pending.to = to
    l.space = null
  }
  const space = (
    l: Level,
    from: number,
    to: number,
    kind: 'space' | 'break'
  ) => {
    if (l.pending) l.space ??= { from, to, kind }
    else l.builder.pushSpace(from, to, kind)
  }
  /** Prose goes on: what was pending is part of the sentence, or ends it. */
  const resume = (l: Level) => {
    if (!l.pending) return
    if (ownLines(l.pending)) emit(l)
    else place(l)
    if (l.space) l.builder.pushSpace(l.space.from, l.space.to, l.space.kind)
    l.pending = l.space = null
  }
  const kindOf = (value: string): PlaceholderKind =>
    value.startsWith('$')
      ? 'M'
      : value.startsWith('@') || value === '#ref'
        ? 'R'
        : value === '#cite'
          ? 'C'
          : 'X'

  const read = (token: TypstToken, l: Level) => {
    const { from, to, value, style } = token
    const styles = style?.split(' ') ?? []
    if (/^\s+$/.test(value)) return space(l, from, to, 'space')
    if (styles[0] === 'heading' && value.startsWith('=') && startsLine(from)) {
      return flush(l, 'heading')
    }
    // A list or term marker
    if (style === 'keyword' && /^([-+/]|\d+\.)$/.test(value)) return flush(l, 'item')
    if (styles.includes('attributeValue')) {
      // A label prints nothing
      if (value.startsWith('<')) return
      return hide(l, token, 'R')
    }
    if (styles.includes('literal')) {
      if (value.startsWith('\\u{')) return hide(l, token, 'X')
      resume(l)
      const symbol = value.slice(1)
      if (!symbol.trim()) l.builder.pushSpace(from, to, 'hard')
      else l.builder.push(symbol, from, to, 'escaped')
      return
    }
    if (style !== null && !PROSE_STYLE.test(style)) {
      return hide(l, token, kindOf(value))
    }
    // Bold and italic delimiters; inside a word they are text
    if (
      (value === '*' || value === '_') &&
      !(WORD_CHAR.test(doc.charAt(from - 1)) && WORD_CHAR.test(doc.charAt(to)))
    ) {
      return
    }
    // `#` before something the tokenizer does not name
    if (value === '#') return hide(l, token, 'X')
    resume(l)
    if (value === '~') return l.builder.pushSpace(from, to, 'hard')
    for (let i = 0; i < value.length; i++) {
      l.builder.push(value[i], from + i, from + i + 1, 'text')
    }
  }

  const markupCount = (stack: TypstToken['stack']) =>
    stack.filter(frame => frame.type === 'markup').length
  /** The frame a line break is read in: statements end there. */
  const around = (stack: TypstToken['stack']) =>
    [...stack].reverse().find(f => f.type !== 'line' && f.type !== 'chain')!
      .type

  walkTypst(doc, {
    token: token => {
      const count = markupCount(token.stack)
      while (levels.length > count) flush(levels.pop()!)
      if (token.style === 'comment') return
      const top = token.stack[token.stack.length - 1].type
      const reading = top === 'markup' && count === levels.length
      // Blocks around this one see it as part of one construct
      const outer = reading ? count - 1 : Math.min(count, levels.length)
      for (let i = 0; i < outer; i++) {
        hide(levels[i], token, kindOf(token.value))
      }
      if (reading) read(token, levels[count - 1])
      while (levels.length < count) {
        const before = doc.slice(Math.max(0, token.from - 40), token.from)
        levels.push(
          level(
            /\bcaption:\s*$/.test(before)
              ? 'caption'
              : /#footnote$/.test(before)
                ? 'footnote'
                : 'text'
          )
        )
      }
    },
    blank: state => {
      if (around(state.stack) === 'markup') flush(levels[levels.length - 1])
    },
    newline: (at, state) => {
      if (around(state.stack) !== 'markup') return
      const l = levels[levels.length - 1]
      if (l.container === 'heading') flush(l)
      else space(l, at, at + 1, 'break')
    },
  })
  while (levels.length > 0) flush(levels.pop()!)
  return out.sort((a, b) => a.masked.starts[0] - b.masked.starts[0])
}
