import { expect } from 'chai'
import fetchMock from 'fetch-mock'
import sinon from 'sinon'
import DocumentCompiler from '@/features/pdf-preview/util/compiler'

describe('DocumentCompiler', function () {
  let flushAll: sinon.SinonStub
  let saved: () => void
  let compiler: DocumentCompiler

  beforeEach(function () {
    // Node's AbortSignal.any does not take the signals of the test DOM
    sinon.stub(AbortSignal, 'any').callsFake(signals => signals[0])
    fetchMock.post('express:/project/:id/compile', {
      body: { status: 'success', outputFiles: [] },
    })
    flushAll = sinon.stub()
    compiler = new DocumentCompiler({
      compilingRef: { current: false },
      projectId: 'project123',
      setChangedAt: sinon.stub(),
      setCompiling: sinon.stub(),
      setData: sinon.stub(),
      setFirstRenderDone: sinon.stub(),
      setDeliveryLatencies: sinon.stub(),
      setError: sinon.stub(),
      cleanupCompileResult: sinon.stub(),
      signal: new AbortController().signal,
      openDocs: {
        flushAll,
        awaitBufferedOps: () => new Promise<void>(resolve => (saved = resolve)),
      } as any,
      getRootDocInfo: () => ({}) as any,
    })
  })

  afterEach(function () {
    sinon.restore()
    fetchMock.removeRoutes().clearHistory()
  })

  const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

  it('sends what is typed while it waits for edits to be saved, when live', async function () {
    compiler.isLive = () => true
    const done = compiler.compile()
    await wait(180)
    const { callCount } = flushAll
    expect(callCount).to.be.greaterThan(1)
    expect(fetchMock.callHistory.calls()).to.have.length(0)

    saved()
    await done
    expect(fetchMock.callHistory.calls()).to.have.length(1)
    flushAll.resetHistory()
    await wait(120)
    expect(flushAll).not.to.have.been.called
  })

  it('leaves the sending of edits alone otherwise', async function () {
    const done = compiler.compile()
    await wait(120)
    saved()
    await done
    expect(flushAll).not.to.have.been.called
  })
})
