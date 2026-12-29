import { expect } from 'chai'
import { isTypstFile } from '@/shared/utils/typst'

describe('typst helpers', function () {
  it('knows a .typ file', function () {
    expect(isTypstFile('ch/main.TYP')).to.be.true
    expect(isTypstFile('main.typst')).to.be.false
    expect(isTypstFile('typ.tex')).to.be.false
  })
})
