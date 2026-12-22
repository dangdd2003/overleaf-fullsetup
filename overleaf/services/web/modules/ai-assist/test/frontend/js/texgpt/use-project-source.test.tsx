import { expect } from 'chai'
import sinon from 'sinon'
import { ReactNode } from 'react'
import { renderHook, cleanup } from '@testing-library/react'
import { ProjectContext } from '@/shared/context/project-context'
import { CodeMirrorViewContext } from '@/features/source-editor/components/codemirror-context'
import { useProjectSource } from '../../../../frontend/js/features/ai-assist/texgpt/use-project-source'

function setup(refresh: () => Promise<void>) {
  const snapshot = {
    refresh: sinon.spy(refresh),
    getDocPaths: sinon.stub().returns(['/main.tex']),
    getDocContents: sinon.stub().returns('snapshot'),
  }
  const stringify = sinon.stub().returns('live')
  const view = { state: { doc: { toString: stringify } } }
  const wrapper = ({ children }: { children: ReactNode }) => (
    <ProjectContext.Provider value={{ projectSnapshot: snapshot } as any}>
      <CodeMirrorViewContext.Provider value={view as any}>
        {children}
      </CodeMirrorViewContext.Provider>
    </ProjectContext.Provider>
  )
  const { result } = renderHook(() => useProjectSource(), { wrapper })
  return { load: result.current, snapshot, stringify }
}

describe('texgpt: project source cancellation', function () {
  afterEach(function () {
    sinon.restore()
    cleanup()
  })

  it('stops collection promptly without cancelling the shared refresh', async function () {
    let finish!: () => void
    const shared = new Promise<void>(resolve => { finish = resolve })
    const { load, snapshot, stringify } = setup(() => shared)
    const controller = new AbortController()
    const loading = load(controller.signal)
    controller.abort()
    await expect(loading).to.be.rejectedWith('Aborted')
    finish()
    await shared
    expect(snapshot.getDocPaths).not.to.have.been.called
    expect(snapshot.getDocContents).not.to.have.been.called
    expect(stringify).not.to.have.been.called
  })

  it('does not traverse a snapshot that finishes just before cancellation', async function () {
    let finish!: () => void
    const refresh = new Promise<void>(resolve => { finish = resolve })
    const { load, snapshot, stringify } = setup(() => refresh)
    const controller = new AbortController()
    const loading = load(controller.signal)
    finish()
    controller.abort()
    await expect(loading).to.be.rejectedWith('Aborted')
    expect(snapshot.getDocPaths).not.to.have.been.called
    expect(stringify).not.to.have.been.called
  })

  it('does no work when already aborted', async function () {
    const { load, snapshot, stringify } = setup(async () => {})
    const controller = new AbortController()
    controller.abort()
    await expect(load(controller.signal)).to.be.rejectedWith('Aborted')
    expect(snapshot.refresh).not.to.have.been.called
    expect(stringify).not.to.have.been.called
  })

  for (const outcome of ['reject', 'timeout'] as const) {
    it(`does not collect fallback text when aborted after ${outcome}`, async function () {
      let rejectRefresh!: (error: Error) => void
      const refresh = new Promise<void>((_, reject) => { rejectRefresh = reject })
      const timeout = outcome === 'timeout' ? sinon.stub(window, 'setTimeout') : null
      const { load, snapshot, stringify } = setup(() => refresh)
      const controller = new AbortController()
      const loading = load(controller.signal)
      if (timeout) timeout.firstCall.args[0]()
      else rejectRefresh(new Error('refresh failed'))
      controller.abort()
      await expect(loading).to.be.rejectedWith('Aborted')
      expect(snapshot.getDocPaths).not.to.have.been.called
      expect(stringify).not.to.have.been.called
    })
  }

  it('keeps the normal snapshot and fallback behavior', async function () {
    const success = setup(async () => {})
    expect(await success.load()).to.deep.equal({
      docs: { 'main.tex': 'snapshot', 'open-file.tex': 'live' },
      rootPath: null,
      openPath: 'open-file.tex',
      complete: true,
    })
    const failure = setup(async () => { throw new Error('failed') })
    expect(await failure.load()).to.deep.equal({
      docs: { 'open-file.tex': 'live' },
      rootPath: null,
      openPath: 'open-file.tex',
      complete: false,
    })
  })
})
