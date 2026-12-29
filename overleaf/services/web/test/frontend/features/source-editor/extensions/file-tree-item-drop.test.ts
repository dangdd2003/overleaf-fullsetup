import { EditorView } from '@codemirror/view'
import { LanguageSupport } from '@codemirror/language'
import { expect } from 'chai'
import sinon from 'sinon'
import { fileTreeItemDrop } from '@/features/source-editor/extensions/file-tree-item-drop'
import { typst } from '@/features/source-editor/languages/typst'

describe('dropping a file from the file tree', function () {
  const drop = (languageSupport: LanguageSupport | [], filePath: string) => {
    const view = new EditorView({
      extensions: [fileTreeItemDrop(), languageSupport],
    })
    sinon.stub(view, 'posAtCoords').returns(0)
    const event = new Event('drop', { bubbles: true, cancelable: true })
    Object.assign(event, {
      dataTransfer: {
        getData: (type: string) => (type.endsWith('path') ? filePath : 'id'),
      },
    })
    const onFigure = sinon.spy()
    window.addEventListener('figure-modal:open', onFigure)
    view.contentDOM.dispatchEvent(event)
    window.removeEventListener('figure-modal:open', onFigure)
    if (onFigure.called) return 'figure'
    const text = view.state.doc.toString()
    view.destroy()
    return text
  }

  it('inserts LaTeX', function () {
    expect(drop([], 'refs.bib')).to.equal('\\bibliography{refs}')
    expect(drop([], 'a.eps')).to.equal('figure')
  })

  it('inserts Typst in a Typst file', function () {
    expect(drop(typst(), 'refs.bib')).to.equal('#bibliography("/refs.bib")')
    expect(drop(typst(), 'a/b.typ')).to.equal('#include "/a/b.typ"')
    expect(drop(typst(), 'a.tex')).to.equal('')
    expect(drop(typst(), 'a.png')).to.equal('figure')
    expect(drop(typst(), 'a.eps')).to.equal('')
  })
})
