import { expect } from 'chai'
import sinon from 'sinon'
import {
  decideChange,
  getChangeDecisions,
  getPendingEdits,
  registerPendingEdit,
} from '../../../../frontend/js/features/ai-assist/edit-review/store'

const CHANGES = [
  { id: 'c1', startLine: 1, oldLines: ['a'], newLines: ['A'] },
  { id: 'c2', startLine: 4, oldLines: ['d'], newLines: ['D'] },
]

let count = 0
let editId: string
let unregisters: Array<() => void>

function register(submit: sinon.SinonStub, id = editId) {
  const unregister = registerPendingEdit(
    { id, docId: 'doc1', path: 'main.tex', changes: CHANGES },
    submit
  )
  unregisters.push(unregister)
  return unregister
}

describe('edit review store', function () {
  beforeEach(function () {
    count += 1
    editId = `edit-store-${count}`
    unregisters = []
  })

  afterEach(function () {
    for (const unregister of unregisters) unregister()
  })

  it('sends the accepted changes once every change is decided', async function () {
    const submit = sinon.stub().resolves(true)
    register(submit)

    await decideChange(editId, 'c1', 'accepted')
    await decideChange(editId, 'c2', 'rejected')

    expect(submit).to.have.been.calledOnceWith({
      accepted: true,
      acceptedChanges: ['c1'],
    })
  })

  it('sends accepted false when every change is rejected', async function () {
    const submit = sinon.stub().resolves(true)
    register(submit)

    await decideChange(editId, 'c1', 'rejected')
    await decideChange(editId, 'c2', 'rejected')

    expect(submit).to.have.been.calledOnceWith({ accepted: false })
  })

  it('sends nothing while a change is undecided', async function () {
    const submit = sinon.stub().resolves(true)
    register(submit)

    await decideChange(editId, 'c1', 'accepted')

    expect(submit).not.to.have.been.called
    expect(getChangeDecisions(editId)).to.deep.equal({ c1: 'accepted' })
  })

  it('gives one edit for two cards with the same id and keeps it until both unregister', async function () {
    const first = sinon.stub().resolves(true)
    const second = sinon.stub().resolves(true)
    const unregisterFirst = register(first)
    register(second)

    expect(getPendingEdits().filter(edit => edit.id === editId)).to.have.length(1)

    unregisterFirst()
    expect(getPendingEdits().some(edit => edit.id === editId)).to.be.true

    await decideChange(editId, 'c1', 'accepted')
    await decideChange(editId, 'c2', 'accepted')

    expect(first).not.to.have.been.called
    expect(second).to.have.been.calledOnceWith({
      accepted: true,
      acceptedChanges: ['c1', 'c2'],
    })
  })

  it('removes the edit when the last card unregisters', function () {
    const unregister = register(sinon.stub().resolves(true))
    unregister()
    expect(getPendingEdits().some(edit => edit.id === editId)).to.be.false
  })

  it('keeps decisions after the card unregisters and registers again', async function () {
    const submit = sinon.stub().resolves(true)
    const unregister = register(submit)
    await decideChange(editId, 'c1', 'accepted')
    unregister()
    unregisters = []

    register(submit)
    expect(getChangeDecisions(editId)).to.deep.equal({ c1: 'accepted' })

    await decideChange(editId, 'c2', 'accepted')
    expect(submit).to.have.been.calledOnceWith({
      accepted: true,
      acceptedChanges: ['c1', 'c2'],
    })
  })

  it('re-opens only the last decided change when the submit fails', async function () {
    const submit = sinon.stub()
    submit.onFirstCall().resolves(false)
    submit.onSecondCall().resolves(true)
    register(submit)

    await decideChange(editId, 'c1', 'accepted')
    await decideChange(editId, 'c2', 'rejected')
    expect(getChangeDecisions(editId)).to.deep.equal({ c1: 'accepted' })

    await decideChange(editId, 'c2', 'accepted')
    expect(submit).to.have.been.calledTwice
    expect(submit.secondCall).to.have.been.calledWith({
      accepted: true,
      acceptedChanges: ['c1', 'c2'],
    })
  })

  it('ignores decisions for unknown edits and changes', async function () {
    const submit = sinon.stub().resolves(true)
    register(submit)

    await decideChange('no-such-edit', 'c1', 'accepted')
    await decideChange(editId, 'no-such-change', 'accepted')

    expect(submit).not.to.have.been.called
    expect(getChangeDecisions(editId)).to.deep.equal({})
  })
})
