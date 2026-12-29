import { EditorSelection, EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { history } from '@codemirror/commands'
import { nextSnippetField } from '@codemirror/autocomplete'
import { expect } from 'chai'
import { LaTeXLanguage } from '@/features/source-editor/languages/latex/latex-language'
import { extension as symbolPalette } from '../../frontend/js/entry/extension-symbol-palette'
import {
  detectInlineMathStyle,
  insertSymbolIntoView,
  isInMathMode,
} from '../../frontend/js/editor/insertSymbol'
import type { SymbolEntry } from '../../frontend/js/data/types'
import { toTypstSymbols } from '../../frontend/js/data/typst'
import { typst } from '@/features/source-editor/languages/typst'

const ALPHA: SymbolEntry = {
  id: 'latex:alpha',
  cmd: '\\alpha',
  glyph: 'α',
  katex: true,
  category: 'Greek',
  safeAutoImport: true,
  mode: 'math',
  name: 'Greek small letter alpha',
  aliases: ['alpha'],
  tier: 1,
}

const SQRT_SNIPPET: SymbolEntry = {
  id: 'latex:sqrt',
  cmd: '\\sqrt',
  snippet: '\\sqrt{$1}',
  katexCmd: '\\sqrt{x}',
  glyph: '√',
  katex: true,
  category: 'Operators',
  safeAutoImport: true,
  mode: 'math',
  name: 'Square root',
  aliases: ['sqrt'],
  tier: 1,
}

const FRAC_SNIPPET: SymbolEntry = {
  id: 'latex:frac',
  cmd: '\\frac',
  snippet: '\\frac{$1}{$2}',
  katexCmd: '\\frac{a}{b}',
  katex: true,
  category: 'Operators',
  safeAutoImport: true,
  mode: 'math',
  name: 'Fraction',
  aliases: ['frac'],
  tier: 1,
}

const LEFT_BRACE_SNIPPET: SymbolEntry = {
  id: 'latex:left-brace',
  cmd: '\\left\\{ \\right\\}',
  snippet: '\\left\\{ $1 \\right\\}',
  katexCmd: '\\left\\{ x \\right\\}',
  katex: true,
  category: 'Delimiters & Accents',
  safeAutoImport: true,
  mode: 'math',
  name: 'Auto-sized curly braces',
  aliases: ['braces'],
  tier: 1,
}

const TEXT_DEGREE: SymbolEntry = {
  id: 'textcomp:textdegree',
  cmd: '\\textdegree',
  glyph: '°',
  katex: true,
  category: 'Text & Misc',
  pkg: 'textcomp',
  safeAutoImport: true,
  mode: 'text',
  name: 'Degree sign',
  aliases: ['degree'],
  tier: 1,
}

function createLatexView(doc: string, anchor: number, head = anchor): EditorView {
  return new EditorView({
    doc,
    selection: EditorSelection.range(anchor, head),
    extensions: [LaTeXLanguage, history(), symbolPalette()],
  })
}

describe('AST math detection & insertSymbol', function () {
  let view: EditorView | null = null

  afterEach(function () {
    view?.destroy()
    view = null
  })

  for (const [style, doc, expected] of [
    ['none', 'Text: ', '\\alpha'],
    ['dollar', '\\(x\\) then ', '$\\alpha$'],
    ['paren', '$x$ then ', '\\(\\alpha\\)'],
  ] as const) {
    it(`respects the ${style} delimiter preference in text`, function () {
      view = createLatexView(doc, doc.length)
      insertSymbolIntoView(view, ALPHA, style)
      expect(view.state.doc.toString()).to.equal(doc + expected)
    })
  }

  it('detects plain text vs all inline, display, and math environments via Lezer AST', function () {
    const cases: Array<{ doc: string; marker: string; expected: boolean }> = [
      { doc: 'Hello | world', marker: '|', expected: false },
      { doc: 'Inline $x + | + y$ text', marker: '|', expected: true },
      { doc: 'Before |$x$ after', marker: '|', expected: false },
      { doc: 'After $x$| text', marker: '|', expected: false },
      { doc: 'Display $$x + |$$ end', marker: '|', expected: true },
      { doc: 'Paren \\( x + | \\) end', marker: '|', expected: true },
      { doc: 'Bracket \\[ x + | \\] end', marker: '|', expected: true },
      { doc: '\\begin{math}x + |\\end{math}', marker: '|', expected: true },
      {
        doc: '\\begin{displaymath}x + |\\end{displaymath}',
        marker: '|',
        expected: true,
      },
      {
        doc: '\\begin{equation}x + |\\end{equation}',
        marker: '|',
        expected: true,
      },
      { doc: '\\begin{align*}a &= |\\end{align*}', marker: '|', expected: true },
      {
        doc: '\\begin{gather*}a + |\\end{gather*}',
        marker: '|',
        expected: true,
      },
      {
        doc: '\\begin{cases}x & |\\end{cases}',
        marker: '|',
        expected: true,
      },
      {
        doc: '\\begin{pmatrix}1 & |\\end{pmatrix}',
        marker: '|',
        expected: true,
      },
      { doc: '\\begin{equa|tion}x\\end{equation}', marker: '|', expected: false },
      { doc: '$x + \\text{if |} + y$', marker: '|', expected: false },
      { doc: '% $x + |$ comment', marker: '|', expected: false },
    ]

    for (const c of cases) {
      const pos = c.doc.indexOf(c.marker)
      const doc = c.doc.replace(c.marker, '')
      const state = EditorState.create({ doc, extensions: [LaTeXLanguage] })
      expect(isInMathMode(state, pos), `Failed for "${c.doc}"`).to.equal(
        c.expected
      )
    }
  })

  it('inserts the raw math command in text by default', function () {
    view = createLatexView('Hello ', 6)
    insertSymbolIntoView(view, ALPHA)
    expect(view.state.doc.toString()).to.equal('Hello \\alpha')
  })

  it('auto-wraps math symbols when matching the buffer is enabled', function () {
    view = createLatexView('Hello ', 6)
    expect(insertSymbolIntoView(view, ALPHA, 'auto')).to.equal(true)
    expect(view.state.doc.toString()).to.equal('Hello $\\alpha$')

    view.destroy()
    view = createLatexView('Use \\(x\\) and ', 14)
    expect(detectInlineMathStyle(view.state.doc.toString())).to.equal('paren')
    insertSymbolIntoView(view, ALPHA, 'auto')
    expect(view.state.doc.toString()).to.equal('Use \\(x\\) and \\(\\alpha\\)')
  })

  it('never double-wraps inside $, $$, \\(, \\[, \\begin{math}, or \\begin{align*}', function () {
    const mathDocs = [
      { doc: '$x + $', pos: 5, expected: '$x + \\alpha$' },
      { doc: '$$x + $$', pos: 6, expected: '$$x + \\alpha$$' },
      { doc: '\\(x + \\)', pos: 6, expected: '\\(x + \\alpha\\)' },
      { doc: '\\[x + \\]', pos: 6, expected: '\\[x + \\alpha\\]' },
      {
        doc: '\\begin{math}\\end{math}',
        pos: 12,
        expected: '\\begin{math}\\alpha\\end{math}',
      },
      {
        doc: '\\begin{align*}a &= \\end{align*}',
        pos: 19,
        expected: '\\begin{align*}a &= \\alpha\\end{align*}',
      },
    ]

    for (const tc of mathDocs) {
      view?.destroy()
      view = createLatexView(tc.doc, tc.pos)
      insertSymbolIntoView(view, ALPHA, 'auto')
      expect(view.state.doc.toString()).to.equal(tc.expected)
    }
  })

  it('inserts text-mode symbols directly in plain text without $ ... $', function () {
    view = createLatexView('90', 2)
    insertSymbolIntoView(view, TEXT_DEGREE)
    expect(view.state.doc.toString()).to.equal('90\\textdegree')
  })

  it('wraps selected text into $1 snippets without overwriting selection', function () {
    view = createLatexView('Value: x + y', 7, 12)
    insertSymbolIntoView(view, SQRT_SNIPPET)
    expect(view.state.doc.toString()).to.equal('Value: \\sqrt{x + y}')

    view.destroy()
    view = createLatexView('$x + y$', 1, 6)
    insertSymbolIntoView(view, SQRT_SNIPPET)
    expect(view.state.doc.toString()).to.equal('$\\sqrt{x + y}$')
  })

  it('wraps selected text into multi-arg snippets and advances tab-stop to $2', function () {
    view = createLatexView('x + y', 0, 5)
    insertSymbolIntoView(view, FRAC_SNIPPET, 'auto')
    expect(view.state.doc.toString()).to.equal('$\\frac{x + y}{}$')
    expect(view.state.selection.main.from).to.equal(14)

    nextSnippetField(view)
    expect(view.state.selection.main.from).to.equal(16)
  })

  it('supports Tab tab-stops for empty-cursor multi-arg snippets and preserves \\{ \\} delimiters', function () {
    view = createLatexView('$', 1)
    // Put cursor inside $ | $
    view.destroy()
    view = createLatexView('$$', 1)
    // Empty $$ is DisplayMath; test inside $x$ at pos 1 -> $ | $
    view.destroy()
    view = createLatexView('$ $', 2)
    insertSymbolIntoView(view, FRAC_SNIPPET)
    expect(view.state.doc.toString()).to.equal('$ \\frac{}{}$')
    expect(view.state.selection.main.from).to.equal(8)

    nextSnippetField(view)
    expect(view.state.selection.main.from).to.equal(10)

    view.destroy()
    view = createLatexView('$ $', 2)
    insertSymbolIntoView(view, LEFT_BRACE_SNIPPET)
    expect(view.state.doc.toString()).to.equal('$ \\left\\{  \\right\\}$')
  })

  it('appends a trailing space inside math mode before [a-zA-Z] to prevent token collision', function () {
    view = createLatexView('$x$', 1)
    insertSymbolIntoView(view, ALPHA)
    expect(view.state.doc.toString()).to.equal('$\\alpha x$')

    view.destroy()
    view = createLatexView('$ + y$', 1)
    insertSymbolIntoView(view, ALPHA)
    expect(view.state.doc.toString()).to.equal('$\\alpha + y$')
  })

  it('inserts multi-slot formula templates with tab-stops and respects mode wrapping', function () {
    const templates: SymbolEntry[] = [
      {
        id: 'tpl:bmatrix',
        cmd: '\\begin{bmatrix}',
        snippet: '\\begin{bmatrix}\n  $1 & $2 \\\\\n  $3 & $4\n\\end{bmatrix}',
        katexCmd: '\\begin{bmatrix} a & b \\\\ c & d \\end{bmatrix}',
        katex: true,
        category: 'Templates',
        pkg: 'amsmath',
        safeAutoImport: true,
        mode: 'math',
        name: '2x2 matrix',
        aliases: ['bmatrix'],
        tier: 1,
      },
      {
        id: 'tpl:cases',
        cmd: '\\begin{cases}',
        snippet: '\\begin{cases}\n  $1 & \\text{if } $2 \\\\\n  $3 & \\text{otherwise}\n\\end{cases}',
        katexCmd: '\\begin{cases} x & x \\ge 0 \\\\ -x & x < 0 \\end{cases}',
        katex: true,
        category: 'Templates',
        pkg: 'amsmath',
        safeAutoImport: true,
        mode: 'math',
        name: 'Cases',
        aliases: ['cases'],
        tier: 1,
      },
      {
        id: 'tpl:aligned',
        cmd: '\\begin{aligned}',
        snippet: '\\begin{aligned}\n  $1 &= $2 \\\\\n  $3 &= $4\n\\end{aligned}',
        katexCmd: '\\begin{aligned} a &= b \\\\ c &= d \\end{aligned}',
        katex: true,
        category: 'Templates',
        pkg: 'amsmath',
        safeAutoImport: true,
        mode: 'math',
        name: 'Aligned',
        aliases: ['aligned'],
        tier: 1,
      },
      {
        id: 'tpl:cancelto',
        cmd: '\\cancelto',
        snippet: '\\cancelto{$1}{$2}',
        katexCmd: '\\cancel{x}^{\\nearrow 0}',
        katex: true,
        category: 'Templates',
        pkg: 'cancel',
        safeAutoImport: true,
        mode: 'math',
        name: 'Cancel to',
        aliases: ['cancelto'],
        tier: 1,
      },
      {
        id: 'tpl:braket',
        cmd: '\\braket',
        snippet: '\\braket{$1 | $2}',
        katexCmd: '\\braket{\\psi | \\phi}',
        katex: true,
        category: 'Templates',
        pkg: 'braket',
        safeAutoImport: true,
        mode: 'math',
        name: 'Braket',
        aliases: ['braket'],
        tier: 1,
      },
    ]

    for (const tpl of templates) {
      view?.destroy()
      view = createLatexView('$$', 1)
      view.destroy()
      view = createLatexView('$ $', 2)
      insertSymbolIntoView(view, tpl)
      const doc = view.state.doc.toString()
      expect(doc).to.include(tpl.cmd)
      const beforeCursor = view.state.selection.main.from
      nextSnippetField(view)
      expect(view.state.selection.main.from).to.be.greaterThan(beforeCursor)
    }

    // \ce has mode: 'both', so outside math mode it is NOT wrapped in $ ... $
    const ceReaction: SymbolEntry = {
      id: 'tpl:ce-reaction',
      cmd: '\\ce{A -> B}',
      snippet: '\\ce{$1 -> $2}',
      katexCmd: '\\ce{A -> B}',
      katex: true,
      category: 'Templates',
      pkg: 'mhchem',
      safeAutoImport: true,
      mode: 'both',
      name: 'Chemical reaction',
      aliases: ['ce'],
      tier: 1,
    }
    view?.destroy()
    view = createLatexView('Reaction: ', 10)
    insertSymbolIntoView(view, ceReaction)
    expect(view.state.doc.toString()).to.equal('Reaction: \\ce{ -> }')
    expect(view.state.selection.main.from).to.equal(14)
    nextSnippetField(view)
    expect(view.state.selection.main.from).to.equal(18)
  })

  it('inserts Typst in a .typ file', function () {
    const insert = (
      entry: SymbolEntry,
      doc: string,
      ...ranges: [number, number?][]
    ) => {
      const view = new EditorView({
        doc,
        selection: EditorSelection.create(
          ranges.map(([from, to]) => EditorSelection.range(from, to ?? from))
        ),
        extensions: [
          typst(),
          EditorState.allowMultipleSelections.of(true),
        ],
      })
      insertSymbolIntoView(view, toTypstSymbols([entry])[0], 'auto')
      const text = view.state.doc.toString()
      view.destroy()
      return text
    }
    expect(insert(ALPHA, 'a ', [2])).to.equal('a $α$')
    expect(insert(ALPHA, '$x $', [3])).to.equal('$x α$')
    expect(insert(FRAC_SNIPPET, '$$', [1])).to.equal('$frac(, )$')
    // text in a formula
    expect(insert(ALPHA, '$#text[x ]$', [9])).to.equal('$#text[x $α$]$')

    // letters next to a symbol stay apart from it
    expect(insert(ALPHA, '$x$', [2])).to.equal('$x α$')
    expect(insert(ALPHA, '$x2$', [2])).to.equal('$x α 2$')
    expect(insert(ALPHA, '$x_$', [3])).to.equal('$x_α$')
    expect(insert(FRAC_SNIPPET, '$x$', [2])).to.equal('$x frac(, )$')

    // the selection is one argument
    expect(insert(SQRT_SNIPPET, '$f(a, b), c$', [1, 11])).to.equal(
      '$sqrt(f(a, b)\\, c)$'
    )
    expect(insert(FRAC_SNIPPET, '$a; b$', [1, 5])).to.equal('$frac(a\\; b, )$')

    // without a cursor for each argument, they need a value
    expect(insert(SQRT_SNIPPET, 'a b', [1], [3])).to.equal(
      'a$sqrt("")$ b$sqrt("")$'
    )

    // `${` would be a field of the snippet
    expect(insert(LEFT_BRACE_SNIPPET, '', [0])).to.equal('$lr({})$')
    expect(insert({ ...ALPHA, glyph: ']' }, '$$', [1])).to.equal('$\\]$')
  })
})
