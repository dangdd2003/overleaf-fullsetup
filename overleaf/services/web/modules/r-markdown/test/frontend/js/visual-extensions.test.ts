import { expect } from 'chai'
import { getExtensions } from '../../../frontend/js/visual-extensions'
import {
  getVisualEditorDefault,
  getVisualEditorStorageKey,
  isCmVisualEditorAvailable,
} from '@/features/source-editor/utils/visual-editor'

function setRootDocExtensions(validRootDocExtensions: string[]) {
  window.metaAttributesCache.set('ol-ExposedSettings', {
    validRootDocExtensions,
  })
}

describe('R Markdown visual extensions', function () {
  it('keeps the LaTeX visual mode off .Rmd root documents', function () {
    setRootDocExtensions(['tex', 'Rtex', 'ltx', 'Rnw', 'Rmd'])
    expect(getExtensions('rmd')).to.not.be.empty
    expect(getVisualEditorStorageKey('main.Rmd')).to.equal(
      'editor.lastUsedMode.rmd'
    )
    expect(getVisualEditorDefault('main.Rmd')).to.equal(false)
  })

  it('leaves LaTeX files to the LaTeX visual mode', function () {
    setRootDocExtensions(['tex', 'Rtex', 'ltx', 'Rnw', 'Rmd'])
    expect(getExtensions('tex')).to.be.empty
    expect(getVisualEditorStorageKey('main.tex')).to.equal(
      'editor.lastUsedMode'
    )
  })

  it('claims nothing when .Rmd is not a root document type', function () {
    setRootDocExtensions(['tex', 'Rtex', 'ltx', 'Rnw'])
    expect(getExtensions('rmd')).to.be.empty
    expect(isCmVisualEditorAvailable('notes.Rmd')).to.equal(false)
    expect(getVisualEditorStorageKey('notes.Rmd')).to.equal(
      'editor.lastUsedMode'
    )
  })
})
