import { expect } from 'chai'
import { toolGroupAllowed } from '../../../../frontend/js/features/ai-assist/agent/tool-switch'

describe('tool group switches in the editor', function () {
  beforeEach(function () {
    window.metaAttributesCache = new Map()
  })
  afterEach(function () {
    window.metaAttributesCache = new Map()
  })

  it('allows a group unless a site admin turned it off', function () {
    expect(toolGroupAllowed('editingTools')).to.equal(true)
    window.metaAttributesCache.set('ol-aiToolSwitches', { editingTools: false, webTools: true })
    expect(toolGroupAllowed('editingTools')).to.equal(false)
    expect(toolGroupAllowed('webTools')).to.equal(true)
    expect(toolGroupAllowed('pdfTools')).to.equal(true)
  })
})
