import { latexToUnicode } from '../../../../../shared/bibtex/latex-to-unicode.mts'
import { foldLetters } from '../../../shared/fold-letters.mts'

const ACCENTS: Record<string, string> = {
  "'": '\u0301',
  '`': '\u0300',
  '^': '\u0302',
  '"': '\u0308',
  '~': '\u0303',
  '=': '\u0304',
  '.': '\u0307',
  u: '\u0306',
  v: '\u030C',
  H: '\u030B',
  c: '\u0327',
  k: '\u0328',
}

const LETTERS: Record<string, string> = {
  ss: 'ß',
  o: 'ø',
  O: 'Ø',
  l: 'ł',
  L: 'Ł',
  ae: 'æ',
  AE: 'Æ',
  oe: 'œ',
  OE: 'Œ',
  aa: 'å',
  AA: 'Å',
  i: 'ı',
  TeX: 'TeX',
  LaTeX: 'LaTeX',
  BibTeX: 'BibTeX',
}

/** Turns BibTeX/LaTeX markup in a field into plain Unicode text. */
export function decodeLatex(text: string): string {
  // Named symbols such as \kappa first, as \k is an accent on its own
  return latexToUnicode(text)
    .replace(/\\([`'^"~=.]|[uvHck](?![a-zA-Z]))\s*\{?\\?([a-zA-Z])\}?/g, (_, accent, letter) =>
      (letter + ACCENTS[accent]).normalize('NFC')
    )
    .replace(/\\([a-zA-Z]+)\s*(\{\})?/g, (match, name) =>
      LETTERS[name] ?? (name.length > 1 ? '' : match)
    )
    .replace(/\\([&%$#_{}])/g, '$1')
    .replace(/--/g, '\u2013')
    .replace(/~/g, ' ')
    .replace(/[{}]/g, '')
    .replace(/\\[a-zA-Z]+\s?/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .normalize('NFC')
}

/** Lower case, accent-free form used for matching. */
export function foldText(text: string): string {
  return foldLetters(decodeLatex(text)).toLowerCase()
}
