import { EditorSelection } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import {
  CompletionContext,
  CompletionResult,
  CompletionSource,
} from '@codemirror/autocomplete'
import { ensureSyntaxTree } from '@codemirror/language'
import { expect } from 'chai'
import { typst } from '@/features/source-editor/languages/typst'
import {
  addReferences,
  insertFigure,
  typstCitations,
} from '@/features/source-editor/languages/typst/commands'
import {
  codeCompletions,
  pathCompletions,
  referenceCompletions,
} from '@/features/source-editor/languages/typst/complete'
import {
  metadataState,
  setMetadata,
} from '@/features/source-editor/extensions/language'
import * as commands from '@/features/source-editor/extensions/toolbar/commands'
import {
  findCurrentSectionHeadingLevel,
  setSectionHeadingLevel,
} from '@/features/source-editor/extensions/toolbar/sections'
import { withinFormattingCommand } from '@/features/source-editor/utils/tree-operations/formatting'

describe('the toolbar in a Typst file', function () {
  let view: EditorView
  afterEach(function () {
    view.destroy()
  })

  /** `«` and `»` in the text are the ends of the selection, `|` the cursor. */
  const open = (text: string) => {
    const from = text.search(/[«|]/)
    const to = text.includes('»') ? text.indexOf('»') - 1 : from
    view = new EditorView({
      doc: text.replace(/[«»|]/g, ''),
      selection: EditorSelection.range(from, to),
      extensions: [typst()],
    })
    ensureSyntaxTree(view.state, view.state.doc.length, 1000)
  }
  const result = () => {
    const { from, to } = view.state.selection.main
    const text = view.state.doc.toString()
    return from === to
      ? `${text.slice(0, from)}|${text.slice(from)}`
      : `${text.slice(0, from)}«${text.slice(from, to)}»${text.slice(to)}`
  }
  const run = (text: string, command: (view: EditorView) => unknown) => {
    open(text)
    command(view)
    return result()
  }

  const cases: [string, (view: EditorView) => unknown, string, string][] = [
    ['makes text bold', commands.toggleBold, 'a «b» c', 'a *«b»* c'],
    ['removes bold', commands.toggleBold, 'a *«b»* c', 'a «b» c'],
    ['removes bold at the cursor', commands.toggleBold, 'a *b|b* c', 'a b|b c'],
    ['makes one bold part', commands.toggleBold, '«a *b* c»', '*«a b c»*'],
    [
      'makes part of a word bold',
      commands.toggleBold,
      'a«b»c',
      'a#strong[«b»]c',
    ],
    ['removes that again', commands.toggleBold, 'a#strong[«b»]c', 'a«b»c'],
    ['starts bold text', commands.toggleBold, 'a |', 'a *|*'],
    [
      'keeps a label outside',
      commands.toggleBold,
      '«= Title <sec>»',
      '«= *Title* <sec>»',
    ],
    [
      'keeps a reference apart from the words around it',
      view => view.dispatch(addReferences(view.state, '@key')),
      'see|here',
      'see @key| here',
    ],
    ['makes paragraphs bold', commands.toggleBold, '«a\n\nb»', '*«a*\n\n*b»*'],
    [
      'does not take a product for bold',
      commands.toggleBold,
      '#let x = 1 * 2\n«b» * c',
      '#let x = 1 * 2\n*«b»* * c',
    ],
    [
      'makes list items and headings bold',
      commands.toggleBold,
      '«= T\n- a\n- b\n  c»',
      '«= *T*\n- *a*\n- *b\n  c»*',
    ],
    [
      'removes bold from list items',
      commands.toggleBold,
      '«- *a*\n- *b*»',
      '«- a\n- b»',
    ],
    [
      'keeps the text after a bold part out of the function',
      commands.toggleBold,
      'a«b».c',
      'a#strong[«b»];.c',
    ],
    ['removes that too', commands.toggleBold, 'a#strong[«b»];.c', 'a«b».c'],
    ['leaves a comment out', commands.toggleBold, '«a // b»', '*«a* // b»'],
    [
      'takes in a bold part that is half selected',
      commands.toggleBold,
      '«a *b» c* d',
      '*«a b» c* d',
    ],
    [
      'does not add marks to code',
      commands.toggleBold,
      '#let a = «b»',
      '#let a = «b»',
    ],
    ['makes text italic', commands.toggleItalic, '*«b»*', '*_«b»_*'],
    ['adds inline math', commands.wrapInInlineMath, '«x»', '$«x»$'],
    ['adds display math', commands.wrapInDisplayMath, '«x»', '\n$ «x» $\n'],
    ['adds a link', commands.wrapInHref, '«x»', '#link("|")[x]'],
    ['starts a reference', commands.insertRef, 'see |', 'see @|'],
    ['keeps the selected text', commands.insertRef, '«see» b', 'see @| b'],
    ['makes a list', commands.toggleBulletList, '«a\n\nb»', '- «a\n\n- b»'],
    [
      'leaves out the line after the selection',
      commands.toggleBulletList,
      '«a\n»b',
      '- «a\n»b',
    ],
    ['changes a list', commands.toggleNumberedList, '- |a', '+ |a'],
    ['ends a list', commands.toggleNumberedList, '1. |a', '|a'],
    ['indents', commands.indentIncrease, '- a\n- |b', '- a\n  - |b'],
    ['unindents', commands.indentDecrease, '- a\n   - |b', '- a\n- |b'],
    ['keeps the first level', commands.indentDecrease, '- |a', '- |a'],
    [
      'adds a table',
      view => commands.insertTable(view, 2, 1),
      '|',
      '\n#figure(\n  table(\n    columns: 2,\n    [|], [],\n  ),\n  caption: [Caption],\n) <tab:placeholder>',
    ],
  ]
  for (const [name, command, before, after] of cases) {
    it(name, function () {
      expect(run(before, command)).to.equal(after)
    })
  }

  it('sets and shows the level of a heading', function () {
    open('Tit|le')
    setSectionHeadingLevel(view, 'subsection')
    expect(result()).to.equal('== Tit|le')
    expect(findCurrentSectionHeadingLevel(view.state)?.level).to.equal(
      'subsection'
    )
    setSectionHeadingLevel(view, 'section')
    expect(result()).to.equal('= Tit|le')
    setSectionHeadingLevel(view, 'text')
    expect(result()).to.equal('Tit|le')
  })

  it('shows bold and italic', function () {
    open('*a _«b»_*')
    expect(withinFormattingCommand(view.state)('\\textbf')).to.equal(true)
    expect(withinFormattingCommand(view.state)('\\textit')).to.equal(true)
    view.dispatch({ selection: { anchor: 2 } })
    expect(withinFormattingCommand(view.state)('\\textit')).to.equal(false)
  })

  it('adds a figure on a line of its own', function () {
    const insert = (text: string, path: string) =>
      run(text, view =>
        insertFigure(view, view.state.selection.main.from, '', {
          path,
          includeCaption: false,
          includeLabel: false,
        })
      )
    expect(insert('// note|', 'a.png')).to.equal(
      '// note\n#figure(\n  image("/a.png"),\n)|'
    )
    expect(insert('|', '#{a}${b}.png')).to.equal(
      '#figure(\n  image("/#{a}${b}.png"),\n)|'
    )
  })

  it('cites keys that @ cannot', function () {
    open('|')
    expect(typstCitations(['knuth:84', 'a/b'])).to.equal(
      '@knuth:84 #cite(label("a/b"))'
    )
  })

  it('completes code after #', function () {
    const complete = (doc: string) => {
      open(`${doc}|`)
      const context = new CompletionContext(view.state, doc.length, false)
      const found = codeCompletions(context) as CompletionResult | null
      return found?.options.some(({ label }) => label === 'image')
    }
    expect(complete('a #')).to.equal(true)
    expect(complete('$x #im')).to.equal(true)
    for (const doc of ['a \\#im', '// #im', '`#im', 'https://a.org/#im']) {
      expect(complete(doc), doc).to.equal(undefined)
    }
  })

  it('completes references and paths', function () {
    const complete = (source: CompletionSource, doc: string) => {
      view = new EditorView({ doc, extensions: [typst(), metadataState] })
      view.dispatch(
        setMetadata({
          labels: new Set(['fig:a']),
          referenceKeys: new Set(['knuth']),
          fileTreeData: {
            docs: [{ name: 'main.typ' }],
            fileRefs: [],
            folders: [
              {
                name: 'img',
                docs: [],
                fileRefs: [{ name: 'a.png' }],
                folders: [],
              },
            ],
          },
        } as any)
      )
      const context = new CompletionContext(view.state, doc.length, false)
      const found = source(context) as CompletionResult | null
      return found?.options.map(
        ({ label, apply }) => doc.slice(0, found.from) + (apply ?? label)
      )
    }
    expect(complete(referenceCompletions, 'see @f')).to.deep.equal([
      'see @fig:a',
      'see @knuth',
    ])
    expect(complete(referenceCompletions, 'me@f')).to.equal(undefined)
    for (const path of ['', '/', 'im', '/im']) {
      expect(complete(pathCompletions, `#image("${path}`)).to.deep.equal([
        '#image("/img/a.png',
      ])
    }
    expect(complete(pathCompletions, '#include "')).to.deep.equal([
      '#include "/main.typ',
    ])
  })
})
