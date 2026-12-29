import { foldable, LanguageSupport } from '@codemirror/language'
import { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { waitFor } from '@testing-library/react'
import { expect } from 'chai'
import { folding } from '../../../../../../frontend/js/features/source-editor/languages/typst/folding'
import { TypstLanguage } from '../../../../../../frontend/js/features/source-editor/languages/typst/typst-language'

const stateOf = (lines: string[]) =>
  EditorState.create({
    doc: lines.join('\n'),
    extensions: new LanguageSupport(TypstLanguage, folding()),
  })

// what each foldable line would hide
const folds = (lines: string[]) => {
  const state = stateOf(lines)
  const found: Record<number, string> = {}
  for (let number = 1; number <= state.doc.lines; number++) {
    const line = state.doc.line(number)
    const fold = foldable(state, line.from, line.to)
    if (fold) found[number] = state.sliceDoc(fold.from, fold.to)
  }
  return found
}

describe('Typst folding', function () {
  it('folds sections up to the next heading of the same or a higher level', function () {
    expect(
      folds([
        '= One',
        'a',
        '== Two',
        'b',
        '',
        '= Three',
        'c',
        '',
        '= Empty',
        '',
      ])
    ).to.deep.equal({
      1: '\na\n== Two\nb',
      3: '\nb',
      6: '\nc',
    })
  })

  it('ends a section with its content block', function () {
    expect(
      folds(['= A', '#box[', '  = B', '  b', ']', 'a', '= C'])
    ).to.deep.equal({
      1: '\n#box[\n  = B\n  b\n]\na',
      2: '\n  = B\n  b\n',
      3: '\n  b',
    })
  })

  it('folds brackets, math, raw text and block comments', function () {
    expect(
      folds([
        '#let f(x) = {',
        '  x',
        '}',
        '#table(columns: (',
        '  1fr,',
        '))',
        '$',
        '  x',
        '$',
        '```py',
        '{ not a bracket',
        '```',
        '/*',
        'note',
        '*/',
        '#f(a)[b] $x$ `{` "("',
      ])
    ).to.deep.equal({
      1: '\n  x\n',
      // the outer of the two brackets on that line
      4: 'columns: (\n  1fr,\n)',
      7: '\n  x\n',
      10: '\n{ not a bracket\n',
      13: '\nnote\n',
    })
  })

  it('leaves what is not closed', function () {
    expect(folds(['#f(', '$', 'x'])).to.deep.equal({})
  })

  it('folds comment lines and // { // } markers', function () {
    expect(
      folds([
        '// one',
        '// two',
        'text',
        '// { part',
        'a',
        '// {',
        'b',
        '// }',
        '// }',
        'x // not alone',
        '// alone',
      ])
    ).to.deep.equal({
      1: '\n// two',
      4: ' part\na\n// {\nb\n// }\n// ',
      6: '\nb\n// ',
      8: '\n// }',
    })
  })

  it('moves the folds of a long document until it is read again', async function () {
    const text = `${'text\n'.repeat(5000)}= One\na\n= Two\nb`
    const view = new EditorView({
      doc: text,
      extensions: new LanguageSupport(TypstLanguage, folding()),
    })
    const foldAt = (heading: string) => {
      const { state } = view
      const line = state.doc.lineAt(state.doc.toString().indexOf(heading))
      const fold = foldable(state, line.from, line.to)
      return fold && state.sliceDoc(fold.from, fold.to)
    }
    view.dispatch({ changes: { from: 0, insert: 'new\nlines\n' } })
    expect(foldAt('= One')).to.equal('\na')
    const from = view.state.doc.toString().indexOf('a\n= Two')
    view.dispatch({ changes: { from, insert: '== New\n' } })
    expect(foldAt('= One')).to.equal('\n== New\na')
    expect(foldAt('== New')).to.equal(null)
    await waitFor(() => expect(foldAt('== New')).to.equal('\na'))
    view.destroy()
  })

  it('reads large documents in linear time', function () {
    const start = Date.now()
    for (const doc of [
      '('.repeat(50_000) + '\n' + ')'.repeat(50_000),
      ' '.repeat(50_000) + '['.repeat(50_000),
      '= h\n'.repeat(20_000),
      ' '.repeat(50_000) + '= '.repeat(50_000),
      '// {\n'.repeat(20_000),
    ]) {
      const state = stateOf([doc])
      for (
        let number = 1;
        number <= 100 && number <= state.doc.lines;
        number++
      ) {
        const line = state.doc.line(number)
        foldable(state, line.from, line.to)
      }
    }
    expect(Date.now() - start).to.be.below(5000)
  })
})
