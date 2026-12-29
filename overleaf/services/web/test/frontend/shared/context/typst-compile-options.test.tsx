import { cleanup, renderHook, waitFor } from '@testing-library/react'
import { expect } from 'chai'
import fetchMock from 'fetch-mock'
import sinon from 'sinon'
import { EditorProviders } from '../../helpers/editor-providers'
import { useDetachCompileContext } from '@/shared/context/detach-compile-context'
import localStorage from '@/infrastructure/local-storage'
import { ProjectCompiler } from '../../../../types/project-settings'

const PROJECT = 'project123'

describe('Compile options of a Typst project', function () {
  beforeEach(function () {
    window.metaAttributesCache.set('ol-safeCompilers', ['pdflatex', 'typst'])
    // Node's AbortSignal.any does not take the signals of the test DOM
    sinon.stub(AbortSignal, 'any').callsFake(signals => signals[0])
    // set while the project was compiled with LaTeX
    localStorage.setItem(`draft:${PROJECT}`, true)
    localStorage.setItem(`stop_on_first_error:${PROJECT}`, true)
    fetchMock.get('express:/project/:id/output/cached/*', 404)
    fetchMock.post('express:/project/:id/compile', {
      body: { status: 'success', outputFiles: [] },
    })
  })

  afterEach(function () {
    cleanup()
    sinon.restore()
    fetchMock.removeRoutes().clearHistory()
    window.metaAttributesCache.clear()
    localStorage.clear()
  })

  const compileOnLoad = async (
    compiler: ProjectCompiler,
    openDocContent = '= Title',
    paths = ['main.typ']
  ) => {
    renderHook(() => useDetachCompileContext(), {
      wrapper: ({ children }) => (
        <EditorProviders
          compiler={compiler}
          rootDocId="main-doc-id"
          rootFolder={[
            {
              _id: 'root-folder-id',
              name: 'rootFolder',
              docs: paths.map((name, i) => ({
                _id: i === 0 ? 'main-doc-id' : name,
                name,
              })),
              fileRefs: [],
              folders: [],
            },
          ]}
          scope={{
            editor: {
              sharejs_doc: {
                doc_id: 'open-doc-id',
                getSnapshot: () => openDocContent,
                hasBufferedOps: () => false,
                on: () => {},
                off: () => {},
              } as any,
            },
          }}
        >
          {children}
        </EditorProviders>
      ),
    })
    const calls = () =>
      fetchMock.callHistory.calls('express:/project/:id/compile')
    await waitFor(() => expect(calls()).to.have.length(1))
    return JSON.parse(calls()[0].options.body as string)
  }

  it('keeps the draft setting and leaves out stop on first error', async function () {
    expect(await compileOnLoad('typst')).to.include({
      draft: true,
      stopOnFirstError: false,
      rootDoc_id: 'main-doc-id',
    })
  })

  it('keeps them for LaTeX', async function () {
    expect(await compileOnLoad('pdflatex')).to.include({
      draft: true,
      stopOnFirstError: true,
    })
  })

  it('compiles the main file while a LaTeX file is open', async function () {
    const latex = '\\documentclass{article}'
    expect((await compileOnLoad('typst', latex)).rootDoc_id).to.equal(
      'main-doc-id'
    )
    cleanup()
    fetchMock.clearHistory()
    expect((await compileOnLoad('pdflatex', latex)).rootDoc_id).to.equal(
      'open-doc-id'
    )
  })
  it('compiles a .typ file while the main file is still LaTeX', async function () {
    const rootOf = async (...paths: string[]) => {
      const body = await compileOnLoad('typst', '= Title', paths)
      cleanup()
      fetchMock.clearHistory()
      return [body.rootDoc_id, body.rootResourcePath]
    }
    expect(await rootOf('main.tex', 'a.typ', 'main.typ')).to.deep.equal([
      'main.typ',
      'main.typ',
    ])
    expect(await rootOf('main.tex', 'paper.typ')).to.deep.equal([
      'paper.typ',
      'paper.typ',
    ])
    // the error of the compile says what to do
    expect(await rootOf('main.tex')).to.deep.equal(['main-doc-id', 'main.tex'])
  })
})
