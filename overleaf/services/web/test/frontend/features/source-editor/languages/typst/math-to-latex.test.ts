import { expect } from 'chai'
import { typstMathToLatex } from '../../../../../../frontend/js/features/source-editor/languages/typst/math/to-latex'

const converts = (cases: Record<string, string>) => {
  for (const [source, tex] of Object.entries(cases)) {
    expect(typstMathToLatex(source), source).to.equal(tex)
  }
}

describe('Typst math to TeX', function () {
  it('reads letters, numbers, names, shorthands and strings', function () {
    converts({
      'a b 12 3.5': 'a b 12 3.5',
      'alpha -> RR': 'α → ℝ',
      'arrow.long.r != arrow.r.long': '⟶ ≠ ⟶',
      'x <= y - 1 ...': 'x ≤ y - 1 \\ldots',
      '"if" x': '\\text{if} \\  x',
      '\\{ \\# \\u{3b1}': '\\{ \\# α',
      'sin x + lim_n': '\\sin x + \\lim_{n}',
    })
  })

  it('attaches, and drops the parentheses of operands', function () {
    converts({
      'x_(i+1)^2': 'x_{i + 1}^{2}',
      "f'_1(x)": 'f_{1}^{\\prime} ( x )',
      '(a+b)/(2)': '\\frac{a + b}{2}',
      '((a))/b': '\\frac{( a )}{b}',
      'f(x)/2': '\\frac{f ( x )}{2}',
      'n!/2': '\\frac{n !}{2}',
      'a^b^c': 'a^{b^{c}}',
      '√x + root(3, y)': '\\sqrt{x} + \\sqrt[{3}]{y}',
    })
  })

  it('places limits as Typst does', function () {
    converts({
      'sum_(i=0)^n': '\\sum_{i = 0}^{n}',
      'scripts(sum)_1': '\\sum\\nolimits_{1}',
      'a ->^"f" b': 'a \\mathrel{\\mathop{→}^{\\text{f}}} b',
      'limits(A)_1': '\\mathop{A}\\limits_{1}',
      'op("argmax", limits: #true)_x': '\\operatorname*{argmax}_{x}',
    })
  })

  it('scales matched delimiters when they hold something tall', function () {
    converts({
      '[a, b]': '\\lbrack a , b \\rbrack',
      '(1/2)': '\\mathopen{}\\left( \\frac{1}{2} \\right)\\mathclose{}',
      'floor(x)': '\\lfloor x \\rfloor',
      '{x mid(|) 1/x}':
        '\\mathopen{}\\left\\{ x \\mathrel{}\\middle|\\mathrel{} \\frac{1}{x} \\right\\}\\mathclose{}',
    })
  })

  it('writes matrices, vectors and cases', function () {
    converts({
      'mat(1, 2; 3, 4)':
        '\\left( \\begin{array}{@{}c@{\\hspace{0.5em}}c@{}} 1 & 2 \\\\ 3 & 4 \\end{array} \\right)',
      'vec(delim: "[", a, b)':
        '\\left\\lbrack \\begin{array}{@{}c@{}} a \\\\ b \\end{array} \\right\\rbrack',
      'cases(1 &"if" x, 0)':
        '\\left\\{ \\begin{alignedat}{1} 1 & \\ \\text{if} \\  x \\\\ 0 \\end{alignedat} \\right.',
    })
  })

  it('lays out lines and alignment points', function () {
    converts({
      'a &= b \\ &= c':
        '\\begin{alignedat}{1} a & = b \\\\  & = c \\end{alignedat}',
      'a \\ b': '\\begin{gathered} a \\\\ b \\end{gathered}',
    })
  })

  it('calls symbols as accents or delimiters, and shows other calls', function () {
    converts({
      'arrow(x) hat(a b)': '\\vec{x} \\widehat{a b}',
      'alpha(x, y)': 'α ( x , y )',
    })
  })

  it('takes simple code only', function () {
    converts({
      'a #h(1em) b #"c"': 'a \\hspace{1em} b \\  \\text{c}',
      'lr((a), size: #50%)': '( a )',
      'lr((a), size: #200%)': '\\mathopen{}\\left( a \\right)\\mathclose{}',
    })
  })

  it('gives nothing for what it cannot show', function () {
    for (const source of [
      '',
      '  ',
      'myvar + 1',
      'myfunc(x)',
      '#x',
      '#text(red)[a]',
      'mat(..#args)',
      'mat(&1; 2)',
      'sqrt(a, b)',
      'x^',
      '"open',
      'sum(a',
      '(a \\ b)',
    ]) {
      expect(typstMathToLatex(source), source).to.equal(null)
    }
  })

  it('neither throws nor hangs on crafted text', function () {
    const start = Date.now()
    for (const source of [
      '('.repeat(19000),
      'f('.repeat(9000),
      'a/'.repeat(9000) + 'a',
      'a_'.repeat(9000) + 'a',
      '√'.repeat(19000),
      '/*'.repeat(9000),
      '\\u{'.repeat(6000),
      'mat(' + 'a;'.repeat(9000) + ')',
      'a' + '.b'.repeat(9000),
      '#('.repeat(9000),
      'x '.repeat(9000),
    ]) {
      typstMathToLatex(source)
    }
    const pieces = '( ) [ ] { } , ; : _ ^ / \\ & # " \' ! . .. a ab 1 mat( $'
    let seed = 1
    for (let round = 0; round < 3000; round++) {
      let source = ''
      for (let i = 0; i < 20; i++) {
        seed = (seed * 48271) % 2147483647
        const list = pieces.split(' ')
        source += list[seed % list.length] + (seed % 3 ? '' : ' ')
      }
      typstMathToLatex(source)
    }
    expect(Date.now() - start).to.be.lessThan(5000)
  })
})
