import type { SymbolEntry } from './types'

// The templates of the palette in Typst math. Those that have no match there,
// such as chemistry, are not offered in a .typ file.
const TEMPLATES: Record<string, string> = {
  // letters
  '\\mathbb{$1}': 'bb($1)',
  '\\mathbbm{$1}': 'bb($1)',
  '\\mathds{$1}': 'bb($1)',
  '\\boldsymbol{$1}': 'bold($1)',
  '\\mathbf{$1}': 'upright(bold($1))',
  '\\mathcal{$1}': 'cal($1)',
  '\\mathfrak{$1}': 'frak($1)',
  '\\mathrm{$1}': 'upright($1)',
  '\\mathscr{$1}': 'scr($1)',
  '\\text{$1}': '"$1"',
  // accents and lines
  '\\acute{$1}': 'acute($1)',
  '\\bar{$1}': 'macron($1)',
  '\\breve{$1}': 'breve($1)',
  '\\check{$1}': 'caron($1)',
  '\\dot{$1}': 'dot($1)',
  '\\ddot{$1}': 'dot.double($1)',
  '\\dddot{$1}': 'dot.triple($1)',
  '\\ddddot{$1}': 'dot.quad($1)',
  '\\grave{$1}': 'grave($1)',
  '\\hat{$1}': 'hat($1)',
  '\\widehat{$1}': 'hat($1)',
  '\\mathring{$1}': 'circle($1)',
  '\\tilde{$1}': 'tilde($1)',
  '\\widetilde{$1}': 'tilde($1)',
  '\\vec{$1}': 'arrow($1)',
  '\\overrightarrow{$1}': 'arrow($1)',
  '\\overleftarrow{$1}': 'arrow.l($1)',
  '\\overleftrightarrow{$1}': 'arrow.l.r($1)',
  '\\overline{$1}': 'overline($1)',
  '\\underline{$1}': 'underline($1)',
  '\\overbrace{$1}^{$2}': 'overbrace($1, $2)',
  '\\underbrace{$1}_{$2}': 'underbrace($1, $2)',
  '\\overbracket{$1}': 'overbracket($1)',
  '\\underbracket{$1}': 'underbracket($1)',
  '\\overparen{$1}': 'overparen($1)',
  '\\underparen{$1}': 'underparen($1)',
  '\\cancel{$1}': 'cancel($1)',
  '\\bcancel{$1}': 'cancel(inverted: #true, $1)',
  '\\xcancel{$1}': 'cancel(cross: #true, $1)',
  '\\cancelto{$1}{$2}': 'cancel($2)^($1)',
  // delimiters
  '\\left( $1 \\right)': '($1)',
  '\\left[ $1 \\right]': '[$1]',
  '\\left\\{ $1 \\right\\}': 'lr({$1})',
  '\\left\\langle $1 \\right\\rangle': 'lr(⟨$1⟩)',
  '\\left\\lceil $1 \\right\\rceil': 'ceil($1)',
  '\\left\\lfloor $1 \\right\\rfloor': 'floor($1)',
  '\\left\\| $1 \\right\\|': 'norm($1)',
  '\\left| $1 \\right|': 'abs($1)',
  '\\left. $1 \\right|_{$2}^{$3}': 'lr($1|)_($2)^($3)',
  '\\bra{$1}': 'lr(\\⟨$1|)',
  '\\ket{$1}': 'lr(|$1\\⟩)',
  '\\braket{$1 | $2}': 'lr(⟨$1|$2⟩)',
  '\\set{$1 | $2}': 'lr({$1 | $2})',
  // fractions, roots and stacks
  '\\frac{$1}{$2}': 'frac($1, $2)',
  '\\dfrac{$1}{$2}': 'display(frac($1, $2))',
  '\\cfrac{$1}{$2}': 'display(frac($1, $2))',
  '\\tfrac{$1}{$2}': 'inline(frac($1, $2))',
  '\\frac{\\partial $1}{\\partial $2}': 'frac(partial $1, partial $2)',
  '\\frac{d$1}{d$2}': 'frac(d $1, d $2)',
  '\\frac{\\partial^{2} $1}{\\partial $2 \\partial $3}':
    'frac(partial^2 $1, partial $2 partial $3)',
  '\\frac{d^{2}$1}{d$2^{2}}': 'frac(d^2 $1, d $2^2)',
  '\\binom{$1}{$2}': 'binom($1, $2)',
  '\\sqrt{$1}': 'sqrt($1)',
  '\\sqrt[$1]{$2}': 'root($1, $2)',
  '\\cuberoot{$1}': 'root(3, $1)',
  '\\fourthroot{$1}': 'root(4, $1)',
  '\\overset{$1}{$2}': 'limits($2)^($1)',
  '\\underset{$1}{$2}': 'limits($2)_($1)',
  '\\xrightarrow{$1}': 'stretch(->, size: #200%)^($1)',
  '\\xleftarrow{$1}': 'stretch(<-, size: #200%)^($1)',
  '\\boxed{$1}': '#box(stroke: 0.5pt, inset: 3pt)[$ $1 $]',
  // operators with limits
  '\\sum_{$1}^{$2}': 'sum_($1)^($2)',
  '\\prod_{$1}^{$2}': 'product_($1)^($2)',
  '\\coprod_{$1}^{$2}': 'product.co_($1)^($2)',
  '\\bigcap_{$1}^{$2}': 'inter.big_($1)^($2)',
  '\\bigcup_{$1}^{$2}': 'union.big_($1)^($2)',
  '\\int_{$1}^{$2}': 'integral_($1)^($2)',
  '\\iint_{$1}': 'integral.double_($1)',
  '\\iiint_{$1}': 'integral.triple_($1)',
  '\\oint_{$1}': 'integral.cont_($1)',
  '\\lim_{$1 \\to $2}': 'lim_($1 -> $2)',
  '\\liminf_{$1 \\to $2}': 'liminf_($1 -> $2)',
  '\\limsup_{$1 \\to $2}': 'limsup_($1 -> $2)',
  '\\operatorname*{arg\\,min}_{$1}': 'op("arg min", limits: #true)_($1)',
  '\\mathbb{E}\\left[$1\\right]': 'EE[$1]',
  // several rows
  '\\begin{pmatrix}\n  $1 & $2 \\\\\n  $3 & $4\n\\end{pmatrix}':
    'mat($1, $2; $3, $4)',
  '\\begin{bmatrix}\n  $1 & $2 \\\\\n  $3 & $4\n\\end{bmatrix}':
    'mat(delim: "[", $1, $2; $3, $4)',
  '\\begin{vmatrix}\n  $1 & $2 \\\\\n  $3 & $4\n\\end{vmatrix}':
    'mat(delim: "|", $1, $2; $3, $4)',
  '\\begin{smallmatrix}\n  $1 & $2 \\\\\n  $3 & $4\n\\end{smallmatrix}':
    'inline(mat(delim: #none, $1, $2; $3, $4))',
  '\\begin{pmatrix}\n  $1 \\\\\n  $2\n\\end{pmatrix}': 'vec($1, $2)',
  '\\begin{cases}\n  $1 & \\text{if } $2 \\\\\n  $3 & \\text{otherwise}\n\\end{cases}':
    'cases($1 & "if" $2, $3 & "otherwise")',
  '\\begin{aligned}\n  $1 &= $2 \\\\\n  $3 &= $4\n\\end{aligned}':
    '$1 &= $2 \\\n  $3 &= $4',
  '\\begin{gathered}\n  $1 \\\\\n  $2\n\\end{gathered}': '$1 \\\n  $2',
}

/** The code of a symbol in Typst: the character itself, unless it is syntax. */
function symbolCode({ cmd, glyph }: SymbolEntry) {
  if (cmd === '\\quad') return 'quad'
  if (!glyph) return undefined
  // several letters are one name in math
  if (/^\p{L}{2,}$/u.test(glyph)) return `"${glyph}"`
  // a single bracket would look for its other half
  return /^[\p{Ps}\p{Pe}*_#$@<>\\`~&"'/=+^,;√∛∜-]$/u.test(glyph) ? `\\${glyph}` : glyph
}

/** The palette for a .typ file. The tiles still show what KaTeX draws. */
export function toTypstSymbols(
  symbols: readonly SymbolEntry[]
): readonly SymbolEntry[] {
  return symbols.flatMap(entry => {
    const snippet = entry.snippet && TEMPLATES[entry.snippet]
    const cmd = entry.snippet ? snippet : symbolCode(entry)
    if (!cmd) return []
    return {
      ...entry,
      cmd: cmd.replace(/\$\d/g, ''),
      snippet,
      katexCmd: entry.katexCmd ?? entry.cmd,
      pkg: undefined,
      engine: undefined,
      customMacro: undefined,
    }
  })
}
