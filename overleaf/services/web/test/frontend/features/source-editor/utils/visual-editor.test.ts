import { expect } from 'chai'
import {
  isCmVisualEditorAvailable,
  isVisualEditorAvailable,
} from '@/features/source-editor/utils/visual-editor'
import getMeta from '@/utils/meta'

describe('visual editor availability', function () {
  let exposedSettings: ReturnType<typeof getMeta<'ol-ExposedSettings'>>

  beforeEach(function () {
    exposedSettings = getMeta('ol-ExposedSettings')
    window.metaAttributesCache.set('ol-ExposedSettings', {
      ...exposedSettings,
      validRootDocExtensions: ['tex', 'typ'],
    })
  })

  afterEach(function () {
    window.metaAttributesCache.set('ol-ExposedSettings', exposedSettings)
  })

  it('is not there for a .typ file, though it can be the main document', function () {
    expect(isCmVisualEditorAvailable('main.tex')).to.be.true
    expect(isCmVisualEditorAvailable('main.typ')).to.be.false
    expect(isVisualEditorAvailable('main.typ')).to.be.false
  })
})
