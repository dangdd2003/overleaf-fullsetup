// How characters, symbols and operators are written in TeX

const characters: Record<string, string> = {
  '−': '-',
  '∗': '\\ast',
  '*': '\\ast',
  '{': '\\{',
  '}': '\\}',
  '[': '\\lbrack',
  ']': '\\rbrack',
  '#': '\\#',
  '%': '\\%',
  '&': '\\&',
  $: '\\$',
  _: '\\_',
  '^': '\\text{^}',
  '~': '\\sim',
  '\\': '\\backslash',
  "'": '\\prime',
  '…': '\\ldots',
  '⋯': '\\cdots',
  '\u2002': '\\enspace',
  '\u2003': '\\quad',
  '\u2004': '\\;',
  '\u2005': '\\:',
  '\u2009': '\\,',
  '\u200a': '\\mkern1mu',
  '\u205f': '\\:',
  ' ': '\\ ',
  '\u00a0': '\\ ',
}

/** Characters that take no room. */
export const invisible = /[\u200b-\u200d\u2060-\u2064\ufe0e\ufe0f]/g

export const charTex = (text: string): string =>
  Array.from(
    text.replace(invisible, ''),
    char => characters[char] ?? char
  ).join('')

// in display equations their attachments go above and below them
export const largeOperators: Record<string, string> = {
  '∑': '\\sum',
  '∏': '\\prod',
  '∐': '\\coprod',
  '⋃': '\\bigcup',
  '⋂': '\\bigcap',
  '⋁': '\\bigvee',
  '⋀': '\\bigwedge',
  '⨁': '\\bigoplus',
  '⨂': '\\bigotimes',
  '⨀': '\\bigodot',
  '⨄': '\\biguplus',
  '⨆': '\\bigsqcup',
}

export const integrals: Record<string, string> = {
  '∫': '\\int',
  '∬': '\\iint',
  '∭': '\\iiint',
  '∮': '\\oint',
}

// their attachments go above and below them everywhere
const relations = new Set(
  '=<>:≤≥≪≫≠≡≢≈≉∼≁≃≅≇≆∝∈∉∋∌⊂⊃⊆⊇⊄⊅⊈⊉⊊⊋≔⩴≕⊢⊣⊨≺≻⪯⪰≼≽⊏⊐⊑⊒∣∤∥∦≐≜≝≟≍≎≏⩽⩾≲≳≦≧⊲⊳⊴⊵'
)

export const isRelation = (char: string) =>
  relations.has(char) || /^[←-⇿⟰-⟿⤀-⥿⬰-⭌]$/u.test(char)

const texOperators = new Set(
  (
    'arccos arcsin arctan arg cos cosh cot coth csc deg det dim exp gcd hom ' +
    'inf ker lg lim liminf limsup ln log max min Pr sec sin sinh sup tan tanh'
  ).split(' ')
)
const otherOperators = 'csch ctg id im lcm mod sech sinc tg tr'.split(' ')
const limitOperators = new Set(
  'det gcd lcm inf lim liminf limsup max min Pr sup'.split(' ')
)

export const operator = (name: string) => {
  if (!texOperators.has(name) && !otherOperators.includes(name)) return null
  const limits = limitOperators.has(name)
  const tex = texOperators.has(name)
    ? `\\${name}`
    : `\\operatorname${limits ? '*' : ''}{${name}}`
  return { tex, limits }
}

export const spaces: Record<string, string> = {
  thin: '\\,',
  med: '\\:',
  thick: '\\;',
  quad: '\\quad',
  wide: '\\qquad',
}

// [over one letter, over more]
export const accents: Record<string, [string, string]> = {}
const accent = (chars: string, short: string, wide = short) => {
  for (const char of chars) accents[char] = [short, wide]
}
accent('`\u0300', '\\grave')
accent('´\u0301', '\\acute')
accent('^ˆ\u0302', '\\hat', '\\widehat')
accent('~∼˜\u0303', '\\tilde', '\\widetilde')
accent('¯\u0304-–‾−\u0305', '\\bar', '\\overline')
accent('˘\u0306', '\\breve')
accent('.˙⋅\u0307', '\\dot')
accent('¨\u0308', '\\ddot')
accent('\u20db', '\\dddot')
accent('\u20dc', '\\ddddot')
accent('∘○\u030a', '\\mathring')
accent('ˇ\u030c', '\\check')
accent('←\u20d6', '\\overleftarrow')
accent('→⟶\u20d7', '\\vec', '\\overrightarrow')
accent('↔⟷\u20e1', '\\overleftrightarrow')
accent('↼\u20d0', '\\overset{↼}')
accent('⇀\u20d1', '\\overset{⇀}')

// what MathJax can stretch
const stretchy: Record<string, string> = {
  '(': '(',
  ')': ')',
  '[': '\\lbrack',
  ']': '\\rbrack',
  '{': '\\{',
  '}': '\\}',
  '|': '|',
  '‖': '\\|',
  '/': '/',
  '\\': '\\backslash',
  '⟨': '\\langle',
  '⟩': '\\rangle',
  '⌊': '\\lfloor',
  '⌋': '\\rfloor',
  '⌈': '\\lceil',
  '⌉': '\\rceil',
  '⌜': '\\ulcorner',
  '⌝': '\\urcorner',
  '⌞': '\\llcorner',
  '⌟': '\\lrcorner',
  '⎰': '\\lmoustache',
  '⎱': '\\rmoustache',
  '↑': '\\uparrow',
  '↓': '\\downarrow',
}

/** After \left and \right, `null` for what stays at its size. */
export const delimiterTex = (char: string) =>
  Object.hasOwn(stretchy, char) ? stretchy[char] : null

// strings are upright text. MathJax reads `$` and `\` in \text as TeX
export const textTex = (value: string) => {
  const parts = value.replace(invisible, '').split(/([{}$\\%])/)
  return parts
    .map((part, i) =>
      i % 2 ? charTex(part) : part ? `\\text{${part}}` : undefined
    )
    .filter(Boolean)
    .join('')
}
