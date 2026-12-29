import { describe, it, beforeEach, afterEach } from 'vitest'
import { expect } from 'chai'
import sinon from 'sinon'
import {
  clearWorkingSet,
  keepWorkingDocument,
  workingDocument,
} from '../../../../app/src/web-fetch/working-set.mjs'

const MINUTE_MS = 60 * 1000

describe('web_fetch working set', function () {
  let clock

  beforeEach(function () {
    clearWorkingSet()
    clock = sinon.useFakeTimers({ now: Date.now() })
  })

  afterEach(function () {
    clock.restore()
    clearWorkingSet()
  })

  it('keeps a document while it is used, and lets it go ten minutes later', function () {
    keepWorkingDocument('u', 'a', { text: 'x' })
    clock.tick(9 * MINUTE_MS)
    expect(workingDocument('u', 'a')).to.exist
    clock.tick(9 * MINUTE_MS)
    expect(workingDocument('u', 'a')).to.exist
    clock.tick(10 * MINUTE_MS)
    expect(workingDocument('u', 'a')).to.equal(null)
  })

  it('keeps the document just read whatever its size, and drops older ones', function () {
    keepWorkingDocument('u', 'old', { text: 'x' })
    keepWorkingDocument('u', 'long', { text: 'x'.repeat(17_000_000) })
    expect(workingDocument('u', 'long')).to.exist
    expect(workingDocument('u', 'old')).to.equal(null)
  })
})
