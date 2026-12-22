import { expect } from 'chai'
import { EditorSelection, EditorState } from '@codemirror/state'
import { LanguageSupport } from '@codemirror/language'
import { LaTeXLanguage } from '@/features/source-editor/languages/latex/latex-language'
import {
  citeTargetAt,
  insertKeys,
} from '../../../../frontend/js/citations/cite-target'

// | marks the cursor, or both ends of the selection
function stateOf(text: string) {
  const [before, middle, after] = text.split('|')
  const selected = after === undefined ? '' : middle
  return EditorState.create({
    doc: before + middle + (after ?? ''),
    selection: EditorSelection.range(
      before.length,
      before.length + selected.length
    ),
    extensions: new LanguageSupport(LaTeXLanguage),
  })
}

const isKey = (text: string) => ['alpha', 'beta', 'gamma'].includes(text)

function insert(text: string, ...keys: string[]) {
  const state = stateOf(text)
  const target = citeTargetAt(state, isKey)
  if (!target) return null
  return state.update(insertKeys(state, target, keys)).state.doc.toString()
}

describe('cite command at the cursor', function () {
  it('is found in every cite command, over several lines', function () {
    expect(insert('\\footcite{|}', 'x')).to.equal('\\footcite{x}')
    expect(insert('\\citep[p.~3][see]{|}', 'x')).to.equal(
      '\\citep[p.~3][see]{x}'
    )
    expect(insert('\\cite{alpha,\n|}', 'x')).to.equal('\\cite{alpha,\nx}')
    expect(insert('\\ref{|}', 'x')).to.be.null
    expect(insert('\\cite{alpha} |', 'x')).to.be.null
  })

  it('keeps the other keys and adds the commas', function () {
    expect(insert('\\cite{al|pha, beta}', 'x', 'y')).to.equal(
      '\\cite{alpha, x, y, beta}'
    )
    expect(insert('\\cite{|alpha}', 'x')).to.equal('\\cite{x, alpha}')
    expect(insert('\\cite{alpha, |}', 'x')).to.equal('\\cite{alpha, x}')
  })

  it('replaces the selected keys', function () {
    const text = '\\cite{alpha, be|ta, gam|ma}'
    expect(citeTargetAt(stateOf(text), isKey)?.keys).to.deep.equal([
      'beta',
      'gamma',
    ])
    expect(insert(text, 'x')).to.equal('\\cite{alpha, x}')
    expect(insert(text)).to.equal('\\cite{alpha}')
  })

  it('takes a half typed word as the search and replaces it', function () {
    const text = '\\cite{alpha, vasw|}'
    expect(citeTargetAt(stateOf(text), isKey)?.typed).to.equal('vasw')
    expect(insert(text, 'Vaswani2017')).to.equal('\\cite{alpha, Vaswani2017}')
  })
})
