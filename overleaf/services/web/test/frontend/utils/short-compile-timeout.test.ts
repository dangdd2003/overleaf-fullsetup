import { expect } from 'chai'
import { hasShortCompileTimeout } from '@/features/pdf-preview/util/short-compile-timeout'

describe('short compile timeout presentation', function () {
  it('keeps the upstream 60 second check', function () {
    expect(hasShortCompileTimeout(60)).to.be.true
    expect(hasShortCompileTimeout(30)).to.be.true
    expect(hasShortCompileTimeout(61)).to.be.false
    expect(hasShortCompileTimeout(-1)).to.be.false
    expect(hasShortCompileTimeout(undefined)).to.be.false
  })
})
