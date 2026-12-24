import { expect } from 'chai'
import PageState from '@/features/pdf-preview/util/page-state'

describe('PageState', function () {
  const range = { from: 2, to: 3 }
  let state: PageState

  beforeEach(function () {
    state = new PageState()
    state.wholeRunFinished({
      revision: 0,
      success: true,
      root: 'main.tex',
      pageMode: true,
    })
  })

  it('allows page requests after a whole-document run, for up to 5 pages', function () {
    expect(state.canRequest(range, 'main.tex')).to.equal(true)
    expect(state.canRequest(range, 'other.tex')).to.equal(false)
    expect(state.canRequest({ from: 1, to: 6 }, 'main.tex')).to.equal(false)
    state.reset()
    expect(state.canRequest(range, 'main.tex')).to.equal(false)
  })

  it('allows page requests only after a run made in Current page mode', function () {
    state.leaveMode()
    expect(state.canRequest(range, 'main.tex')).to.equal(false)
    state.wholeRunFinished({ revision: 0, success: true, root: 'main.tex' })
    expect(state.canRequest(range, 'main.tex')).to.equal(false)
  })

  it('knows which pages are older than the last edit', function () {
    expect(state.isStale(range)).to.equal(false)
    state.edited()
    expect(state.isStale(range)).to.equal(true)

    const seq = state.send(range)
    expect(state.isStale(range)).to.equal(false) // on its way
    expect(state.accept(seq, [2, 3])).to.equal(true)
    state.finish(seq)
    expect(state.isStale(range)).to.equal(false)
    expect(state.isStale({ from: 3, to: 4 })).to.equal(true)
    expect(state.isAhead).to.equal(true)
  })

  it('drops answers older than one already shown or than a whole run', function () {
    state.edited()
    const first = state.send(range)
    const second = state.send(range)
    expect(state.accept(second, [2])).to.equal(true)
    expect(state.accept(first, [2])).to.equal(false)

    const third = state.send(range)
    state.wholeRunFinished({ revision: state.revision, success: true })
    expect(state.accept(third, [2])).to.equal(false)
    expect(state.isAhead).to.equal(false)
  })

  it('tells when a whole run brings back older pages', function () {
    state.edited()
    const revision = state.revision
    state.edited()
    state.accept(state.send(range), [2])
    expect(state.wholeRunFinished({ revision, success: true })).to.equal(true)
  })

  it('forgets the pages of the newest answer when they cannot be loaded', function () {
    state.edited()
    const old = state.send(range)
    state.accept(old, [2])
    const seq = state.send(range)
    state.accept(seq, [2])

    expect(state.failed(old)).to.equal(undefined)
    expect(state.failed(seq)).to.equal(1)
    expect(state.failed(seq)).to.equal(undefined)
    expect(state.isStale(range)).to.equal(false)
  })
})
