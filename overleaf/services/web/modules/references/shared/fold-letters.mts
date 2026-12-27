// Letters that NFD does not split into a base letter and an accent
const LETTERS: Record<string, string> = {
  đ: 'd',
  Đ: 'D',
  ð: 'd',
  Ð: 'D',
  ł: 'l',
  Ł: 'L',
  ø: 'o',
  Ø: 'O',
  ħ: 'h',
  Ħ: 'H',
  ı: 'i',
  ŋ: 'ng',
  Ŋ: 'NG',
  æ: 'ae',
  Æ: 'AE',
  œ: 'oe',
  Œ: 'OE',
  ß: 'ss',
  ẞ: 'SS',
  þ: 'th',
  Þ: 'Th',
}

const LETTER = new RegExp(`[${Object.keys(LETTERS).join('')}]`, 'g')

/** The text without accents, and with letters such as "Đ" or "ø" spelled plainly. */
export function foldLetters(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(LETTER, letter => LETTERS[letter])
}

// What a plain spelling stands for in lower-case text that was not folded
const SPELLINGS: Record<string, string> = {
  d: '[dđð]',
  l: '[lł]',
  o: '[oø]',
  h: '[hħ]',
  i: '[iı]',
  ng: '(?:ng|ŋ)',
  ae: '(?:ae|æ)',
  oe: '(?:[oø]e|œ)',
  ss: '(?:ss|ß)',
  th: '(?:t[hħ]|þ)',
}

/**
 * A regex source for a folded, lower-case word that also matches the letters
 * above in text that was stored before they were folded.
 */
export function foldedPattern(word: string): string {
  return word
    .replace(/[^\p{L}\p{N}\s]/gu, '\\$&')
    .replace(/ng|ae|oe|ss|th|[dlohi]/g, spelling => SPELLINGS[spelling])
}
