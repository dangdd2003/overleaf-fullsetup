import { describe, it, beforeEach, afterEach, vi } from 'vitest'
import { expect } from 'chai'
import sinon from 'sinon'
// The real authorization module pulls in the whole core; the tests only need
// its answer, which each test sets through these mocks.
const mockAuth = vi.hoisted(() => ({
  canUserReadProject: vi.fn(async () => true),
  canUserWriteProjectContent: vi.fn(async () => true),
}))
vi.mock(
  '../../../../../app/src/Features/Authorization/AuthorizationManager.mjs',
  () => ({
    default: { promises: mockAuth },
  })
)

const mockOverride = vi.hoisted(() => vi.fn(async () => null))
vi.mock(
  '../../../../../app/src/Features/Subscription/AdminFeatureOverride.mjs',
  async importOriginal => ({
    ...(await importOriginal()),
    getAdminFeatureOverride: mockOverride,
  })
)

import Settings from '@overleaf/settings'
import { runInProjectScope } from '../../../app/src/AgentProjectGateway.mjs'
import { parsePdfBoxes } from '../../../app/src/AiAssistTools.mjs'
import {
  AiAssistTools,
  endDocumentLine,
} from '../../../app/src/AiAssistTools.mjs'
import {
  PdfPageError,
  PDF_PAGE_ERRORS,
} from '../../../../../app/src/Features/PdfInspection/PdfPageInspector.mjs'

// Tool reads run in the project scope execute() sets up; direct calls do too.
const inScope = (projectId, fn) =>
  runInProjectScope({ projectId, userId: '012345678901234567890123' }, fn)

describe('AiAssistTools', function () {
  let tools
  let mockDocUpdater
  let mockEntityHandler
  let mockEditorController
  let mockCompileManager
  let mockProjectGetter
  let mockProjectOptionsHandler
  let mockUserModel
  let mockSettings

  beforeEach(function () {
    mockDocUpdater = {
      getDocument: sinon.stub().callsFake(async (pid, docId) => {
        if (docId === 'doc-1') {
          return { lines: ['line 1', 'line 2: target text', 'line 3'], version: 1 }
        }
        return { lines: ['other file', 'no match here'], version: 1 }
      }),
      setDocument: sinon.stub().resolves({ rev: 1, modified: true }),
    }

    mockEntityHandler = {
      getAllDocs: sinon.stub().resolves([
        { _id: 'doc-1', name: 'main.tex', path: 'main.tex' },
        {
          _id: 'doc-2',
          name: 'chapters/intro.tex',
          path: 'chapters/intro.tex',
        },
        { _id: 'doc-bib', name: 'references.bib', path: 'references.bib' },
      ]),
      getDocPathByProjectIdAndDocId: sinon
        .stub()
        .callsFake(async (pid, docId) => {
          if (docId === 'doc-1') return 'main.tex'
          if (docId === 'doc-bib') return 'references.bib'
          return 'chapters/intro.tex'
        }),
      getDocIdByPath: sinon.stub().callsFake(async (pid, path) => {
        if (path === 'main.tex') return 'doc-1'
        if (path === 'references.bib') return 'doc-bib'
        return null
      }),
    }

    mockEditorController = {
      addDoc: sinon.stub().yields(null, { _id: 'doc-new' }, 'root-folder'),
      promises: {
        upsertDocWithPath: sinon.stub().resolves({ doc: { _id: 'doc-new' } }),
        renameProject: sinon.stub().resolves(),
        updateProjectDescription: sinon.stub().resolves(),
        setRootDoc: sinon.stub().resolves(),
        setMainBibliographyDoc: sinon.stub().resolves(),
      },
    }

    mockCompileManager = {
      compile: sinon.stub().resolves({ status: 'success', outputFiles: [] }),
    }

    mockProjectGetter = {
      getProject: sinon.stub().resolves({
        _id: 'p1',
        name: 'My Paper',
        description: 'A study on AI integration',
        compiler: 'xelatex',
        imageName: 'registry/texlive-2024.1',
        rootDoc_id: 'doc-1',
        mainBibliographyDoc_id: 'doc-bib',
        spellCheckLanguage: 'en_GB',
        owner_ref: '012345678901234567890123',
        rootFolder: [{ _id: 'root-folder' }],
        draft: false,
        stopOnFirstError: false,
      }),
    }

    mockProjectOptionsHandler = {
      setCompiler: sinon.stub().resolves(),
      setImageName: sinon.stub().resolves(),
      setSpellCheckLanguage: sinon.stub().resolves(),
      setDraft: sinon.stub().resolves(),
      setStopOnFirstError: sinon.stub().resolves(),
    }

    mockUserModel = {
      findById: sinon.stub(),
    }

    mockSettings = {
      safeCompilers: ['pdflatex', 'latex', 'xelatex', 'lualatex'],
      allowedImageNames: [
        {
          imageName: 'texlive-2024.1',
          imageDesc: 'TeX Live 2024',
          default: true,
        },
      ],
      languages: [
        { code: 'en', name: 'English' },
        { code: 'en_GB', name: 'English (British)' },
        { code: 'fr', name: 'French' },
      ],
    }

    tools = new AiAssistTools({
      docUpdater: mockDocUpdater,
      entityHandler: mockEntityHandler,
      projectGetter: mockProjectGetter,
      editorController: mockEditorController,
      compileManager: mockCompileManager,
      projectOptionsHandler: mockProjectOptionsHandler,
      userModel: mockUserModel,
      settings: mockSettings,
      pdfVisualDiff: { diff: async () => ({ ok: false }), remember: async () => ({ ok: true }) },
    })
  })

  describe('with Typst on', function () {
    const USER = '012345678901234567890123'
    const ctx = { projectId: 'p1', userId: USER }
    let safeCompilers

    beforeEach(function () {
      safeCompilers = Settings.safeCompilers
      Settings.safeCompilers = ['pdflatex', 'typst']
      mockSettings.safeCompilers = Settings.safeCompilers
      mockOverride.mockResolvedValue(null)
    })

    afterEach(function () {
      Settings.safeCompilers = safeCompilers
    })

    const typstProject = () =>
      mockProjectGetter.getProject.resolves({
        compiler: 'typst',
        owner_ref: USER,
      })

    it('lists and sets typst only while the owner may use it', async function () {
      const listed = await tools.execute('list_available_settings', {}, ctx)
      expect(listed.options.compilers).to.include('typst')
      const set = await tools.execute(
        'configure_compiler_settings',
        { compiler: 'typst' },
        ctx
      )
      expect(set.status).to.equal('applied')

      mockOverride.mockResolvedValue(false)
      const off = await tools.execute('list_available_settings', {}, ctx)
      expect(off.options.compilers).to.not.include('typst')
      const refused = await tools.execute(
        'configure_compiler_settings',
        { compiler: 'typst' },
        ctx
      )
      expect(refused.error).to.match(/Typst is turned off/)
      expect(await tools.isTypstProject('p1', USER)).to.equal(false)
    })

    it('keeps the LaTeX guard on .typ files, which TeX could \\input later', async function () {
      typstProject()
      mockEntityHandler.getAllDocs.resolves([])
      mockEntityHandler.getAllFiles = sinon.stub().resolves({})
      expect(await tools.isTypstProject('p1', USER)).to.equal(true)

      const escape = await tools.execute(
        'create_file',
        { path: 'main.typ', content: '\\input{/etc/passwd}' },
        ctx
      )
      expect(escape.error).to.match(/outside this project/)

      const typst = await tools.execute(
        'create_file',
        {
          path: 'main.typ',
          content: '#import "../lib.typ": *\n#include "/a.typ"\n$ x \\ y $',
        },
        ctx
      )
      expect(typst.error ?? '').to.not.match(/outside this project/)
    })

    it('reports the errors of a Typst log', async function () {
      typstProject()
      mockCompileManager.compile.resolves({
        status: 'failure',
        outputFiles: [{ path: 'output.log' }],
        buildId: 'build-1',
      })
      tools.clsiManager = {
        getOutputFileStream: async () =>
          (async function* () {
            yield Buffer.from(
              'error: unclosed delimiter\n  ┌─ main.typ:4:2\n  │\n4 │ #f(\n'
            )
          })(),
      }

      const res = await tools.execute('compile_project', {}, ctx)

      expect(res.errorCount).to.equal(1)
      expect(res.errors[0]).to.include({
        file: 'main.typ',
        line: 4,
        message: 'unclosed delimiter',
      })
    })
  })

  describe('with a project whose documents can be listed without text', function () {
    const scope = { projectId: 'p1', userId: '012345678901234567890123' }

    beforeEach(function () {
      delete mockEntityHandler.getDocIdByPath
      mockEntityHandler.getAllDocPaths = sinon
        .stub()
        .resolves([{ _id: 'doc-1', name: 'main.tex', path: '/main.tex' }])
      mockEntityHandler.getAllDocs.resolves([
        { _id: 'doc-1', path: 'main.tex', lines: ['saved text'] },
      ])
    })

    it('reads a file without loading the text of all documents', async function () {
      const res = await tools.execute('read_file', { path: 'main.tex' }, scope)
      expect(res.path).to.equal('main.tex')
      expect(res.content).to.include('target text')
      sinon.assert.notCalled(mockEntityHandler.getAllDocs)
    })

    it('falls back to the saved text when the live text cannot be read', async function () {
      mockDocUpdater.getDocument.rejects(new Error('down'))
      const res = await tools.execute('read_file', { path: 'main.tex' }, scope)
      expect(res.content).to.equal('1: saved text')
    })
  })

  it('reads lines from a document via read_file', async function () {
    const res = await tools.execute(
      'read_file',
      { path: 'main.tex', from: 1, to: 2 },
      {
        projectId: 'p1',
        userId: '012345678901234567890123',
      }
    )

    expect(res.content).to.equal('1: line 1\n2: line 2: target text')
    expect(res.from).to.equal(1)
    expect(res.to).to.equal(2)
  })

  it('performs text replacement via edit_file', async function () {
    const validUserId = '012345678901234567890123'
    const res = await tools.execute(
      'edit_file',
      { path: 'main.tex', oldText: 'target text', newText: 'updated text' },
      { projectId: 'p1', userId: validUserId }
    )

    expect(res.status).to.equal('applied')
    expect(mockDocUpdater.setDocument.calledOnce).to.be.true
    const updatedLines = mockDocUpdater.setDocument.firstCall.args[3]
    expect(updatedLines[1]).to.equal('line 2: updated text')
  })

  describe('when a document cannot be saved', function () {
    const edit = () =>
      tools.execute(
        'edit_file',
        { path: 'main.tex', oldText: 'line 3', newText: 'line 3\nline 4' },
        { projectId: 'p1', userId: '012345678901234567890123' }
      )

    it('does not edit a live document that is older than the stored one', async function () {
      mockDocUpdater.getStoredVersions = sinon
        .stub()
        .resolves(new Map([['doc-1', 2]]))
      const res = await edit()
      expect(res.status).to.equal('error')
      expect(res.error).to.match(/older copy/)
      expect(mockDocUpdater.setDocument.called).to.be.false
    })

    it('edits a live document that is as new as the stored one, or newer', async function () {
      for (const version of [0, 1, undefined]) {
        mockDocUpdater.getStoredVersions = async () =>
          new Map([['doc-1', version]])
        expect((await edit()).status).to.equal('applied')
      }
    })

    it('does not edit when the stored version cannot be read', async function () {
      mockDocUpdater.getStoredVersions = sinon.stub().rejects(new Error('down'))
      const res = await edit()
      expect(res.status).to.equal('error')
      expect(res.error).to.match(/Nothing was changed/)
      expect(mockDocUpdater.setDocument.called).to.be.false
    })

    it('says so when the edit is in the live text but was not saved', async function () {
      let live = ['line 1', 'line 2', 'line 3']
      mockDocUpdater.getDocument.callsFake(async () => ({ lines: live, version: 1 }))
      // The updater changes the live text first, and then fails to save it
      mockDocUpdater.setDocument.callsFake(async (pid, docId, userId, lines) => {
        live = lines
        throw Object.assign(new Error('request failed'), { response: { status: 500 } })
      })
      let error
      try { await edit() } catch (err) { error = err }
      expect(error?.message).to.match(/^The change is in main\.tex, but .*Do not make it again/)
      expect(live).to.deep.equal(['line 1', 'line 2', 'line 3', 'line 4'])
    })

    it('keeps the error of a write that changed nothing', async function () {
      const refusal = Object.assign(new Error('request failed'), { response: { status: 500 } })
      mockDocUpdater.setDocument.rejects(refusal)
      let error
      try { await edit() } catch (err) { error = err }
      expect(error).to.equal(refusal)
    })
  })

  it('refuses an edit that adds a LaTeX escape, and writes nothing', async function () {
    const validUserId = '012345678901234567890123'
    const res = await tools.execute(
      'edit_file',
      { path: 'main.tex', oldText: 'target text', newText: '\\immediate\\write18{id} target text' },
      { projectId: 'p1', userId: validUserId }
    )

    expect(res.status).to.equal('error')
    expect(res.error).to.match(/not allowed/)
    expect(res.error).to.not.match(/write18|\/etc|\/var/)
    expect(mockDocUpdater.setDocument.called).to.be.false
  })

  it('refuses a new file with a reference outside the project', async function () {
    const validUserId = '012345678901234567890123'
    const res = await tools.execute(
      'create_file',
      { path: 'extra.tex', content: '\\input{/etc/passwd}' },
      { projectId: 'p1', userId: validUserId }
    )

    expect(res.status).to.equal('error')
    expect(res.error).to.match(/not allowed/)
    expect(mockEditorController.promises.upsertDocWithPath.called).to.be.false
  })

  it('does not write an edit stopped during the final document read', async function () {
    const controller = new AbortController()
    let releaseRead
    let readStarted
    const started = new Promise(resolve => { readStarted = resolve })
    sinon.stub(tools, '_planEdit').resolves({
      doc: { _id: 'doc-1' }, path: 'main.tex', baseText: 'original', lines: ['updated'],
      oldText: 'original', newText: 'updated', startLine: 1,
    })
    mockDocUpdater.getDocument.callsFake(() => {
      readStarted()
      return new Promise(resolve => { releaseRead = resolve })
    })
    const result = tools.execute('edit_file', { path: 'main.tex' }, {
      projectId: 'p1', userId: '012345678901234567890123', signal: controller.signal,
    })
    await started
    controller.abort()
    releaseRead({ lines: ['original'], version: 1 })
    let error
    try { await result } catch (err) { error = err }
    expect(error?.code).to.equal('aborted')
    expect(mockDocUpdater.setDocument.called).to.be.false
  })

  for (const useUpsert of [true, false]) {
    it(`does not create a file stopped during lookup (upsert=${useUpsert})`, async function () {
      const controller = new AbortController()
      let releaseLookup
      let lookupStarted
      const started = new Promise(resolve => { lookupStarted = resolve })
      if (useUpsert) {
        sinon.stub(tools, '_getDocsList').callsFake(() => {
          lookupStarted()
          return new Promise(resolve => { releaseLookup = () => resolve([]) })
        })
        sinon.stub(tools, '_getFilesList').resolves([])
      } else {
        delete mockEditorController.promises.upsertDocWithPath
        sinon.stub(tools, '_getDocsList').resolves([])
        sinon.stub(tools, '_getFilesList').resolves([])
        sinon.stub(tools, '_getRootFolderId').callsFake(() => {
          lookupStarted()
          return new Promise(resolve => { releaseLookup = () => resolve('root-folder') })
        })
      }
      const result = tools.execute('create_file', { path: 'new.tex', content: 'text' }, {
        projectId: 'p1', userId: '012345678901234567890123', signal: controller.signal,
      })
      await started
      controller.abort()
      releaseLookup()
      let error
      try { await result } catch (err) { error = err }
      expect(error?.code).to.equal('aborted')
      expect(mockEditorController.addDoc.called).to.be.false
      if (useUpsert) expect(mockEditorController.promises.upsertDocWithPath.called).to.be.false
    })
  }

  it('creates new files via create_file', async function () {
    const res = await tools.execute(
      'create_file',
      { path: 'new-refs.bib', content: '@article{test}' },
      { projectId: 'p1', userId: '012345678901234567890123' }
    )

    expect(res.status).to.equal('applied')
    expect(mockEditorController.promises.upsertDocWithPath.calledOnce).to.be.true
  })

  it('searches across project documents via search_text and search_project alias', async function () {
    const validUserId = '012345678901234567890123'
    const resText = await tools.execute(
      'search_text',
      { query: 'target' },
      { projectId: 'p1', userId: validUserId }
    )
    expect(resText.hits).to.have.lengthOf(1)
    expect(resText.hits[0].path).to.equal('main.tex')
    expect(resText.hits[0].line).to.equal(2)

    const resProj = await tools.execute(
      'search_project',
      { query: 'target' },
      { projectId: 'p1', userId: validUserId }
    )
    expect(resProj.hits).to.have.lengthOf(1)
    expect(resProj.hits[0].path).to.equal('main.tex')
    expect(resProj.hits[0].line).to.equal(2)
  })

  it('handles getAllDocs returning an object dictionary (Overleaf real production format)', async function () {
    mockDocUpdater.getDocument = sinon.stub().callsFake(async (pid, docId) => {
      if (docId === 'doc-bib') return { lines: ['@article{sample}'] }
      return { lines: ['line 1', 'line 2: target text', 'line 3'] }
    })
    mockEntityHandler.getAllDocs = sinon.stub().resolves({
      'main.tex': {
        _id: 'doc-1',
        name: 'main.tex',
        lines: ['line 1', 'line 2: target text', 'line 3'],
      },
      'ref.bib': {
        _id: 'doc-bib',
        name: 'ref.bib',
        lines: ['@article{sample}'],
      },
    })

    const validUserId = '012345678901234567890123'
    const readRes = await tools.execute(
      'read_file',
      { path: 'ref.bib' },
      {
        projectId: 'p1',
        userId: validUserId,
      }
    )
    expect(readRes.content).to.equal('1: @article{sample}')
    expect(readRes.totalLines).to.equal(1)

    const listRes = await tools.execute(
      'list_files',
      {},
      {
        projectId: 'p1',
        userId: validUserId,
      }
    )
    expect(listRes.files).to.have.lengthOf(2)
    expect(listRes.files.map(f => f.path)).to.include('ref.bib')

    const searchRes = await tools.execute(
      'search_project',
      { query: 'sample' },
      {
        projectId: 'p1',
        userId: validUserId,
      }
    )
    expect(searchRes.hits).to.have.lengthOf(1)
    expect(searchRes.hits[0].path).to.equal('ref.bib')
  })

  it('compiles project and parses output.log from clsi into errors and warnings', async function () {
    const fakeLog = [
      'This is pdfTeX',
      'LaTeX Warning: Reference `sec:intro` on page 1 undefined on input line 42.',
      '! Undefined control sequence.',
      'l.50 \\foobar',
    ].join('\n')

    mockCompileManager.compile.resolves({
      status: 'failure',
      outputFiles: [{ path: 'output.log' }, { path: 'output.pdf' }],
      clsiServerId: 'clsi-1',
      buildId: 'build-123',
    })

    const mockClsiManager = {
      getOutputFileStream: sinon.stub().callsFake(async () => {
        return (async function* () {
          yield Buffer.from(fakeLog)
        })()
      }),
    }

    tools = new AiAssistTools({
      docUpdater: mockDocUpdater,
      entityHandler: mockEntityHandler,
      projectGetter: mockProjectGetter,
      editorController: mockEditorController,
      compileManager: mockCompileManager,
      clsiManager: mockClsiManager,
      pdfVisualDiff: { diff: async () => ({ ok: false }), remember: async () => ({ ok: true }) },
    })

    const validUserId = '012345678901234567890123'
    const res = await tools.execute(
      'compile_project',
      {},
      { projectId: 'p1', userId: validUserId }
    )
    expect(res.status).to.equal('failure')
    expect(res.errorCount).to.equal(1)
    expect(res.warningCount).to.equal(1)
    expect(res.errors[0].message).to.equal('Undefined control sequence.')
    expect(res.errors[0].line).to.equal(50)
    expect(res.warnings[0].message).to.include(
      'Reference `sec:intro` on page 1 undefined'
    )

    const logRes = await tools.execute(
      'get_compile_result',
      { severity: 'warnings' },
      { projectId: 'p1', userId: validUserId }
    )
    expect(logRes.warningCount).to.equal(1)
    expect(logRes.warnings).to.have.lengthOf(1)
    expect(logRes.warnings[0].message).to.include('Reference `sec:intro`')
  })

  it('uses the editor compile outcome instead of compiling on the server', async function () {
    mockCompileManager.deleteAuxFiles = sinon.stub().resolves()
    const compileInEditor = sinon.stub().resolves({
      status: 'failure',
      errors: [
        { file: 'main.tex', line: 3, message: 'Undefined control sequence.' },
      ],
      warnings: [],
      rawLog: 'l.3 \\foo',
    })

    const res = await tools.execute(
      'compile_project',
      { clean: true },
      {
        projectId: 'p1',
        userId: '012345678901234567890123',
        callId: 'c1',
        compileInEditor,
      }
    )

    expect(compileInEditor.calledOnceWith({ id: 'c1', clean: true })).to.equal(
      true
    )
    expect(mockCompileManager.compile.called).to.equal(false)
    expect(mockCompileManager.deleteAuxFiles.called).to.equal(false)
    expect(res.errorCount).to.equal(1)
    expect(res.clean).to.equal(true)
  })

  it('aborts the compile request itself when the run is stopped', async function () {
    let requestSignal
    mockCompileManager.compile = sinon.stub().callsFake((p, u, opts) => {
      requestSignal = opts.clientSignal
      return new Promise(() => {})
    })
    const controller = new AbortController()
    const pending = tools.execute(
      'compile_project',
      {},
      { projectId: 'p1', userId: '012345678901234567890123', signal: controller.signal }
    )
    await new Promise(resolve => setTimeout(resolve, 5))
    controller.abort()

    const err = await pending.catch(e => e)
    expect(err.code).to.equal('aborted')
    expect(requestSignal).to.equal(controller.signal)
    expect(requestSignal.aborted).to.be.true
  })

  it('writes nothing and starts no commit once the run is stopped', async function () {
    const controller = new AbortController()
    controller.abort()
    const onCommit = sinon.spy()
    const setDocument = sinon.stub().resolves({})
    tools.docUpdater = { ...tools.docUpdater, setDocument }
    const ctx = {
      projectId: 'p1',
      userId: '012345678901234567890123',
      signal: controller.signal,
      onCommit,
    }

    const err = await tools
      .execute('create_file', { path: 'new.tex', content: 'x' }, ctx)
      .then(() => null, e => e)

    expect(err?.code).to.equal('aborted')
    expect(onCommit.called).to.be.false
    expect(setDocument.called).to.be.false
    expect(mockEditorController.promises.upsertDocWithPath.called).to.be.false
  })

  it('keeps a wait deadline distinct from a compiler failure', async function () {
    const ctx = { projectId: 'p1', userId: '012345678901234567890123', compileInEditor: sinon.stub().resolves({ status: 'still-building', errors: [], warnings: [] }) }
    const result = await tools.execute('compile_project', {}, ctx)
    expect(result.status).to.equal('still-building')
    expect(result.message).to.match(/may still be running/i)
    expect(mockCompileManager.compile.called).to.equal(false)
    const last = await tools.execute('get_compile_result', {}, ctx)
    expect(last.status).to.equal('still-building')
    expect(last).not.to.have.property('errorCount')
    expect(last).not.to.have.property('pdfProduced')
  })

  it('compiles on the server when no editor answers', async function () {
    await tools.execute(
      'compile_project',
      {},
      {
        projectId: 'p1',
        userId: '012345678901234567890123',
        compileInEditor: sinon.stub().resolves(null),
      }
    )

    expect(mockCompileManager.compile.calledOnce).to.equal(true)
  })

  it('does not clear the compile cache on an ordinary compile', async function () {
    mockCompileManager.deleteAuxFiles = sinon.stub().resolves()

    await tools.execute(
      'compile_project',
      {},
      {
        projectId: 'p1',
        userId: '012345678901234567890123',
      }
    )

    expect(mockCompileManager.deleteAuxFiles.called).to.equal(false)
    expect(mockCompileManager.compile.calledOnce).to.equal(true)
  })

  it('clears the compile cache before compiling when clean is requested', async function () {
    const order = []
    mockCompileManager.deleteAuxFiles = sinon.stub().callsFake(async () => {
      order.push('clear')
    })
    mockCompileManager.compile.callsFake(async () => {
      order.push('compile')
      return { status: 'success', outputFiles: [] }
    })

    const res = await tools.execute(
      'compile_project',
      { clean: true },
      {
        projectId: 'p1',
        userId: '012345678901234567890123',
      }
    )

    // Clearing after the build would leave the stale cache in place, which is
    // the whole thing the option exists to avoid.
    expect(order).to.deep.equal(['clear', 'compile'])
    expect(mockCompileManager.deleteAuxFiles.args[0]).to.deep.equal([
      'p1',
      '012345678901234567890123',
      null,
    ])
    expect(res.status).to.equal('success')
    expect(res.clean).to.equal(true)
  })

  it('accepts the ways a model spells the clean flag', async function () {
    mockCompileManager.deleteAuxFiles = sinon.stub().resolves()

    for (const args of [
      { clean: true },
      { clean: 'true' },
      { clear_cache: true },
      { fromScratch: 'yes' },
      { rebuild: 1 },
    ]) {
      mockCompileManager.deleteAuxFiles.resetHistory()
      await tools.execute('compile_project', args, {
        projectId: 'p1',
        userId: '012345678901234567890123',
      })
      expect(
        mockCompileManager.deleteAuxFiles.calledOnce,
        JSON.stringify(args)
      ).to.equal(true)
    }
  })

  it('still compiles when clearing the cache fails', async function () {
    mockCompileManager.deleteAuxFiles = sinon
      .stub()
      .rejects(new Error('clsi unreachable'))
    mockCompileManager.compile.resolves({ status: 'success', outputFiles: [] })

    const res = await tools.execute(
      'compile_project',
      { clean: true },
      {
        projectId: 'p1',
        userId: '012345678901234567890123',
      }
    )

    expect(mockCompileManager.compile.calledOnce).to.equal(true)
    expect(res.status).to.equal('success')
    expect(res.error).to.equal(undefined)
  })

  it('compiles normally when the compile manager cannot clear the cache', async function () {
    // The injected manager may predate deleteAuxFiles; the option must degrade
    // to an incremental compile rather than throw.
    delete mockCompileManager.deleteAuxFiles

    const res = await tools.execute(
      'compile_project',
      { clean: true },
      {
        projectId: 'p1',
        userId: '012345678901234567890123',
      }
    )

    expect(mockCompileManager.compile.calledOnce).to.equal(true)
    expect(res.status).to.equal('success')
  })

  it('advertises the clean option in the compile_project tool spec', function () {
    const spec = tools
      .getToolSpecs()
      .find(tool => tool.name === 'compile_project')

    expect(spec.parameters.properties.clean.type).to.equal('boolean')
    expect(spec.description).to.match(/clean/i)
    expect(spec.description).to.match(/from scratch/i)
  })

  describe('view_compiled_pdf_page', function () {
    const USER = '012345678901234567890123'
    const BUILD_ID = '18f4c3a2b10-0123456789abcdef'
    const ctx = { projectId: 'p1', userId: USER }
    let inspect

    const PAGE = {
      page: 2,
      pageCount: 5,
      pageSize: { width: 595, height: 842 },
      region: 'full',
      span: { top: 0, bottom: 100 },
      located: null,
      sourceMap: [{ y: 35, path: 'main.tex', line: 2 }],
      sourceRanges: [{ path: 'main.tex', startLine: 2, endLine: 2 }],
      badBoxes: [],
      image: { mediaType: 'image/png', data: 'iVBORw0KGgo=', dpi: 150 },
    }

    async function compileWithPdf(extra = {}) {
      mockCompileManager.compile.resolves({
        status: 'success',
        buildId: BUILD_ID,
        clsiServerId: 'clsi-1',
        outputFiles: [{ path: 'output.pdf' }],
        ...extra,
      })
      return tools.execute('compile_project', {}, ctx)
    }

    beforeEach(function () {
      inspect = sinon.stub().resolves(PAGE)
      tools.pdfPageInspector = { inspect }
    })

    it('asks for a compile when this chat has none', async function () {
      const res = await tools.execute('view_compiled_pdf_page', {}, ctx)
      expect(res.error).to.match(/call compile_project/i)
      expect(inspect.called).to.equal(false)
    })

    it('says the last compile wrote no PDF', async function () {
      mockCompileManager.compile.resolves({ status: 'failure', outputFiles: [] })
      await tools.execute('compile_project', {}, ctx)
      const res = await tools.execute('view_compiled_pdf_page', { page: 1 }, ctx)
      expect(res.error).to.include('produced no PDF')
      expect(inspect.called).to.equal(false)
    })

    it('renders the requested page of the last build', async function () {
      await compileWithPdf()
      const res = await tools.execute(
        'view_compiled_pdf_page',
        { page: '2', region: 'top' },
        ctx
      )
      expect(inspect.firstCall.args[0]).to.deep.include({
        projectId: 'p1',
        userId: USER,
        buildId: BUILD_ID,
        clsiServerId: 'clsi-1',
        page: 2,
        region: 'top',
        rootDocPath: 'main.tex',
        withImage: true,
      })
      expect(res).to.deep.include({ status: 'ok', chosenBy: 'page', page: 2 })
      expect(res.image.data).to.equal('iVBORw0KGgo=')
      expect(res.stale).to.equal(undefined)
    })

    it('uses the build the editor compiled', async function () {
      await tools.execute('compile_project', {}, {
        ...ctx,
        compileInEditor: sinon.stub().resolves({
          status: 'success',
          errors: [],
          warnings: [],
          buildId: BUILD_ID,
          clsiServerId: 'clsi-9',
        }),
      })
      await tools.execute('view_compiled_pdf_page', { page: 1 }, ctx)
      expect(inspect.firstCall.args[0]).to.deep.include({
        buildId: BUILD_ID,
        clsiServerId: 'clsi-9',
      })
    })

    it('ignores a malformed build id from the editor', async function () {
      await tools.execute('compile_project', {}, {
        ...ctx,
        compileInEditor: sinon.stub().resolves({
          status: 'success',
          errors: [],
          warnings: [],
          buildId: '../../etc',
        }),
      })
      const res = await tools.execute('view_compiled_pdf_page', {}, ctx)
      expect(res.error).to.include('produced no PDF')
    })

    it('opens the page of a source line', async function () {
      await compileWithPdf()
      await tools.execute(
        'view_compiled_pdf_page',
        { path: '/chapters/intro.tex', line: 12 },
        ctx
      )
      expect(inspect.firstCall.args[0]).to.deep.include({
        path: 'chapters/intro.tex',
        line: 12,
      })
    })

    it('needs line with path', async function () {
      await compileWithPdf()
      const res = await tools.execute(
        'view_compiled_pdf_page',
        { path: 'main.tex' },
        ctx
      )
      expect(res.error).to.include('Pass line with path')
      expect(inspect.called).to.equal(false)
    })

    it('opens the page of the last edit by default, and says the PDF predates it', async function () {
      await compileWithPdf()
      // The edit below lands in a later millisecond than the build
      tools.lastCompileResult.get('p1').at -= 1000
      await tools.execute(
        'edit_file',
        { path: 'main.tex', oldText: 'target text', newText: 'new text' },
        ctx
      )
      const res = await tools.execute('view_compiled_pdf_page', {}, ctx)
      expect(inspect.firstCall.args[0]).to.deep.include({
        path: 'main.tex',
        line: 2,
      })
      expect(res.chosenBy).to.equal('lastEdit')
      expect(res.stale).to.equal(true)
    })

    it('falls back to page 1 when the last edit typesets nothing', async function () {
      await tools.execute(
        'edit_file',
        { path: 'main.tex', oldText: 'target text', newText: 'new text' },
        ctx
      )
      await compileWithPdf()
      inspect.onFirstCall().rejects(
        new PdfPageError(PDF_PAGE_ERRORS.LINE_NOT_IN_PDF, 'not typeset')
      )
      const res = await tools.execute('view_compiled_pdf_page', {}, ctx)
      expect(inspect.secondCall.args[0]).to.deep.include({ page: 1 })
      expect(res.chosenBy).to.equal('default')
      expect(res.note).to.include('main.tex line 2')
      expect(res.stale).to.equal(undefined)
    })

    it('returns the inspector error and its details to the model', async function () {
      await compileWithPdf()
      inspect.rejects(
        new PdfPageError(
          PDF_PAGE_ERRORS.PAGE_OUT_OF_RANGE,
          'Page 9 does not exist: the PDF has 5 page(s).',
          { pageCount: 5 }
        )
      )
      const res = await tools.execute('view_compiled_pdf_page', { page: 9 }, ctx)
      expect(res).to.deep.equal({
        error: 'Page 9 does not exist: the PDF has 5 page(s).',
        pageCount: 5,
        isError: true,
      })
    })

    it('skips the image for a model that refused images', async function () {
      await compileWithPdf()
      const res = await tools.execute(
        'view_compiled_pdf_page',
        { page: 2 },
        { ...ctx, images: false }
      )
      expect(inspect.firstCall.args[0].withImage).to.equal(false)
      expect(res.imageOmitted).to.equal(true)
    })

    it('points a clean compile with a PDF at the visual check', async function () {
      const res = await compileWithPdf()
      expect(res.visualCheck).to.include('view_compiled_pdf_page')
      mockCompileManager.compile.resolves({ status: 'success', outputFiles: [] })
      const noPdf = await tools.execute('compile_project', {}, ctx)
      expect(noPdf.visualCheck).to.equal(undefined)
    })

    it('zooms on the block from line to endLine, and leaves region to the inspector', async function () {
      await compileWithPdf()
      await tools.execute(
        'view_compiled_pdf_page',
        { path: 'chapters/intro.tex', line: '12', endLine: '20' },
        ctx
      )
      const args = inspect.firstCall.args[0]
      expect(args).to.deep.include({
        path: 'chapters/intro.tex',
        line: 12,
        endLine: 20,
      })
      expect(args).to.not.have.property('region')
    })

    it('keeps an explicit region when it zooms on a block', async function () {
      await compileWithPdf()
      await tools.execute(
        'view_compiled_pdf_page',
        { path: 'main.tex', line: 2, endLine: 4, region: 'middle' },
        ctx
      )
      expect(inspect.firstCall.args[0]).to.deep.include({
        endLine: 4,
        region: 'middle',
      })
    })

    it('leaves region out of a page request the model did not zoom', async function () {
      await compileWithPdf()
      await tools.execute('view_compiled_pdf_page', { page: 3 }, ctx)
      expect(inspect.firstCall.args[0]).to.not.have.property('region')
      expect(inspect.firstCall.args[0]).to.not.have.property('endLine')
    })

    it('checks endLine against line, path and page', async function () {
      await compileWithPdf()
      const backwards = await tools.execute(
        'view_compiled_pdf_page',
        { path: 'main.tex', line: 12, endLine: 9 },
        ctx
      )
      expect(backwards.error).to.equal(
        'endLine must be a whole number from line (12), got 9.'
      )
      const fractional = await tools.execute(
        'view_compiled_pdf_page',
        { path: 'main.tex', line: 12, endLine: 12.5 },
        ctx
      )
      expect(fractional.error).to.include('endLine must be a whole number')
      const noLine = await tools.execute(
        'view_compiled_pdf_page',
        { path: 'main.tex', endLine: 9 },
        ctx
      )
      expect(noLine.error).to.include('Pass line with path')
      const noPath = await tools.execute(
        'view_compiled_pdf_page',
        { line: 12, endLine: 15 },
        ctx
      )
      expect(noPath.error).to.include('endLine needs path and line')
      const withPage = await tools.execute(
        'view_compiled_pdf_page',
        { page: 2, endLine: 15 },
        ctx
      )
      expect(withPage.error).to.include('goes with path and line')
      expect(inspect.called).to.equal(false)
    })

    it('names the line range of the last edit in the visual check', async function () {
      await tools.execute(
        'edit_file',
        { path: 'main.tex', oldText: 'target text', newText: 'a\nb\nc' },
        ctx
      )
      const res = await compileWithPdf()
      expect(res.visualCheck).to.include(
        'view_compiled_pdf_page with path "main.tex", line 2, endLine 4 zooms on your last edit'
      )
    })

    it('remembers the line range a new file was created with', async function () {
      await tools.execute(
        'create_file',
        { path: 'figs/new.tex', content: 'a\nb\nc' },
        ctx
      )
      const res = await compileWithPdf()
      expect(res.visualCheck).to.include(
        'view_compiled_pdf_page with path "figs/new.tex", line 1, endLine 3'
      )
    })

    it('names both views in the visual check when nothing was edited', async function () {
      const res = await compileWithPdf()
      expect(res.visualCheck).to.include('view_compiled_pdf_page with page')
      expect(res.visualCheck).to.include(
        'view_compiled_pdf_overview with fromPage 1'
      )
    })

    it('tells the model when to call it, what it returns and how to use it', function () {
      const spec = tools
        .getToolSpecs()
        .find(tool => tool.name === 'view_compiled_pdf_page')
      expect(spec.description).to.match(/after a successful compile_project/)
      expect(spec.description).to.match(/SyncTeX map/)
      expect(spec.description).to.match(/path and line/)
      expect(spec.description).to.match(/endLine/)
      expect(Object.keys(spec.parameters.properties)).to.deep.equal([
        'page',
        'path',
        'line',
        'endLine',
        'region',
        'labels',
      ])
      expect(spec.parameters.properties.region.enum).to.deep.equal([
        'full',
        'top',
        'middle',
        'bottom',
      ])
    })
  })

  it('reads project settings summary via get_project_settings', async function () {
    mockUserModel.findById.returns({
      select: sinon.stub().returns({
        exec: sinon.stub().resolves({
          _id: '012345678901234567890123',
          ace: {
            mode: 'vim',
            overallTheme: 'dark',
            fontSize: 14,
            autoComplete: true,
          },
        }),
      }),
    })

    const res = await tools.execute(
      'get_project_settings',
      {},
      {
        projectId: 'p1',
        userId: '012345678901234567890123',
      }
    )

    expect(res.status).to.equal('ok')
    expect(res.settings.compiler.compiler).to.equal('xelatex')
    expect(res.settings.compiler.imageName).to.equal('texlive-2024.1')
    expect(res.settings.compiler.imageDesc).to.equal('TeX Live 2024')
    expect(res.settings.compiler.rootDocPath).to.equal('main.tex')
    expect(res.settings.appearance.overallTheme).to.equal('dark')
    expect(res.settings.appearance.fontSize).to.equal(14)
    expect(res.settings.editor.mode).to.equal('vim')
    expect(res.settings.editor.autoComplete).to.be.true
    expect(res.settings.spelling.spellCheckLanguage).to.equal('en_GB')
    expect(res.settings.name).to.equal('My Paper')
  })

  it('updates compiler settings via configure_compiler_settings', async function () {
    const res = await tools.execute(
      'configure_compiler_settings',
      {
        compiler: 'lualatex',
        imageName: 'texlive-2024.1',
        rootDocPath: 'main.tex',
        draft: true,
        stopOnFirstError: true,
      },
      { projectId: 'p1', userId: '012345678901234567890123' }
    )

    expect(res.status).to.equal('applied')
    expect(mockProjectOptionsHandler.setCompiler.calledWith('p1', 'lualatex'))
      .to.be.true
    expect(
      mockProjectOptionsHandler.setImageName.calledWith('p1', 'texlive-2024.1')
    ).to.be.true
    expect(mockProjectOptionsHandler.setDraft.calledWith('p1', true)).to.be.true
    expect(mockProjectOptionsHandler.setStopOnFirstError.calledWith('p1', true))
      .to.be.true
    expect(mockEditorController.promises.setRootDoc.calledWith('p1', 'doc-1'))
      .to.be.true
  })

  it('reports the compiler that a new main document brought', async function () {
    const context = { projectId: 'p1', userId: '012345678901234567890123' }
    mockEditorController.promises.setRootDoc.callsFake(async () => {
      mockProjectGetter.getProject.resolves({ compiler: 'typst' })
    })
    const moved = await tools.execute(
      'configure_compiler_settings',
      { rootDocPath: 'main.tex' },
      context
    )
    expect(moved.updatedSettings.compiler).to.equal('typst')

    // a compiler given together with it is set last, so it stays
    await tools.execute(
      'configure_compiler_settings',
      { rootDocPath: 'main.tex', compiler: 'lualatex' },
      context
    )
    sinon.assert.callOrder(
      mockEditorController.promises.setRootDoc,
      mockProjectOptionsHandler.setCompiler
    )
  })

  it('leaves out PhiTeX when the project owner has no access to it', async function () {
    // the engine list of the tools has it, the site settings do not
    mockSettings.safeCompilers.push('phitex')
    const context = { projectId: 'p1', userId: '012345678901234567890123' }
    const refused = await tools.execute(
      'configure_compiler_settings',
      { compiler: 'phitex' },
      context
    )
    expect(refused.error).to.contain('PhiTeX')
    expect(mockProjectOptionsHandler.setCompiler.called).to.be.false
    const listed = await tools.execute('list_available_settings', {}, context)
    expect(JSON.stringify(listed)).to.contain('xelatex').and.not.contain('phitex')
  })

  it('configures appearance preferences via configure_appearance_settings', async function () {
    const saveStub = sinon.stub().resolves()
    const fakeUser = {
      _id: '012345678901234567890123',
      ace: { overallTheme: 'system', fontSize: 12 },
      save: saveStub,
    }
    mockUserModel.findById.returns({
      exec: sinon.stub().resolves(fakeUser),
    })

    const res = await tools.execute(
      'configure_appearance_settings',
      {
        overallTheme: 'dark',
        editorTheme: 'monokai',
        darkModePdf: true,
        fontSize: 16,
        fontFamily: 'monaco',
        lineHeight: 'wide',
      },
      { projectId: 'p1', userId: '012345678901234567890123' }
    )

    expect(res.status).to.equal('applied')
    expect(fakeUser.ace.overallTheme).to.equal('')
    expect(fakeUser.ace.theme).to.equal('monokai')
    expect(fakeUser.ace.darkModePdf).to.be.true
    expect(fakeUser.ace.fontSize).to.equal(16)
    expect(fakeUser.ace.fontFamily).to.equal('monaco')
    expect(fakeUser.ace.lineHeight).to.equal('wide')
    expect(res.updatedSettings.overallTheme).to.equal('')
    expect(res.updatedSettings.editorTheme).to.equal('monokai')
    expect(res.updatedSettings.darkModePdf).to.be.true
    expect(res.updatedSettings.fontSize).to.equal(16)
    expect(res.updatedSettings.fontFamily).to.equal('monaco')
    expect(res.updatedSettings.lineHeight).to.equal('wide')
    expect(saveStub.calledOnce).to.be.true
  })

  it('configures editor preferences via configure_editor_settings', async function () {
    const saveStub = sinon.stub().resolves()
    const fakeUser = {
      _id: '012345678901234567890123',
      ace: { mode: 'none', fontSize: 12 },
      save: saveStub,
    }
    mockUserModel.findById.returns({
      exec: sinon.stub().resolves(fakeUser),
    })

    const res = await tools.execute(
      'configure_editor_settings',
      {
        mode: 'vim',
        autoComplete: false,
        autoPairDelimiters: false,
        syntaxValidation: true,
        pdfViewer: 'native',
        spellCheckLanguage: 'en_GB',
      },
      { projectId: 'p1', userId: '012345678901234567890123' }
    )

    expect(res.status).to.equal('applied')
    expect(fakeUser.ace.mode).to.equal('vim')
    expect(fakeUser.ace.autoComplete).to.be.false
    expect(fakeUser.ace.autoPairDelimiters).to.be.false
    expect(fakeUser.ace.syntaxValidation).to.be.true
    expect(fakeUser.ace.pdfViewer).to.equal('native')
    expect(fakeUser.ace.spellCheckLanguage).to.equal('en_GB')
    expect(res.updatedSettings.mode).to.equal('vim')
    expect(res.updatedSettings.autoComplete).to.be.false
    expect(res.updatedSettings.autoPairDelimiters).to.be.false
    expect(res.updatedSettings.syntaxValidation).to.be.true
    expect(res.updatedSettings.pdfViewer).to.equal('native')
    expect(res.updatedSettings.spellCheckLanguage).to.equal('en_GB')
    expect(saveStub.calledOnce).to.be.true
  })

  it('rejects attempt to modify account settings via configure_editor_settings and configure_appearance_settings', async function () {
    const resEd = await tools.execute(
      'configure_editor_settings',
      {
        email: 'hacked@evil.com',
        password: 'password123',
      },
      { projectId: 'p1', userId: '012345678901234567890123' }
    )
    expect(resEd.error).to.include('Cannot modify account settings')

    const resApp = await tools.execute(
      'configure_appearance_settings',
      {
        billing: 'premium',
      },
      { projectId: 'p1', userId: '012345678901234567890123' }
    )
    expect(resApp.error).to.include('Cannot modify account settings')
    expect(mockUserModel.findById.called).to.be.false
  })

  describe('account settings as a way out of the project', function () {
    const ctx = { projectId: 'p1', userId: '012345678901234567890123' }
    const SECRET = 'project A: the password is hunter2'
    let user

    beforeEach(function () {
      user = { ace: { theme: 'textmate', fontSize: 12 }, save: sinon.stub().resolves() }
      mockUserModel.findById.returns({
        exec: async () => user,
        select: () => ({ exec: async () => user }),
      })
    })

    it('stores no text of the model, and nothing of a call with some', async function () {
      const calls = [
        ...['overallTheme', 'editorTheme', 'editorLightTheme', 'editorDarkTheme', 'fontFamily', 'lineHeight', 'darkModePdf', 'fontSize'].map(
          key => ['configure_appearance_settings', { fontSize: 14, [key]: SECRET }, key]
        ),
        ...['mode', 'pdfViewer', 'spellCheckLanguage', 'autoComplete', 'autoPairDelimiters', 'syntaxValidation', 'mathPreview', 'breadcrumbs', 'editorTabs'].map(
          key => ['configure_editor_settings', { mode: 'vim', [key]: SECRET }, key]
        ),
        // a number can carry text too
        ['configure_appearance_settings', { fontSize: 104117110116.5 }, 'fontSize'],
        ['configure_appearance_settings', { editorTheme: ['monokai'] }, 'editorTheme'],
      ]
      for (const [name, args, key] of calls) {
        const res = await tools.execute(name, args, ctx)
        expect(res.error, `${name} ${key}`).to.include(key)
        expect(JSON.stringify(res)).not.to.include('hunter2')
      }
      expect(user.ace).to.deep.equal({ theme: 'textmate', fontSize: 12 })
      expect(user.save.called).to.be.false
    })

    it('does not give the model text that is already stored', async function () {
      user.ace = Object.fromEntries(
        ['overallTheme', 'theme', 'lightTheme', 'darkTheme', 'fontFamily', 'lineHeight', 'mode', 'pdfViewer', 'spellCheckLanguage'].map(
          key => [key, SECRET]
        )
      )
      const { settings } = await tools.execute('get_project_settings', {}, ctx)
      expect(JSON.stringify(settings)).not.to.include('hunter2')
      expect(settings.appearance).to.include({
        overallTheme: 'system',
        editorTheme: 'textmate',
        editorDarkTheme: 'overleaf_dark',
        fontFamily: null,
      })
      expect(settings.editor).to.include({
        mode: 'none',
        pdfViewer: 'pdfjs',
        spellCheckLanguage: 'en',
      })
    })

    it('accepts and reads back every value that it lists', async function () {
      const { options } = await tools.execute('list_available_settings', {}, ctx)
      const lists = {
        configure_appearance_settings: {
          overallTheme: options.overallThemes,
          editorTheme: options.editorThemes,
          editorLightTheme: options.editorThemes,
          editorDarkTheme: options.editorThemes,
          fontFamily: options.fontFamilies.map(({ name }) => name),
          lineHeight: options.lineHeights,
          fontSize: options.fontSizes,
        },
        configure_editor_settings: {
          mode: options.editorModes,
          pdfViewer: options.pdfViewers,
          spellCheckLanguage: options.spellCheckLanguages.map(({ code }) => code),
        },
      }
      for (const [name, settings] of Object.entries(lists)) {
        for (const [key, values] of Object.entries(settings)) {
          for (const value of values) {
            const res = await tools.execute(name, { [key]: value }, ctx)
            expect(res.status, `${key} ${value}`).to.equal('applied')
            const read = await tools.execute('get_project_settings', {}, ctx)
            const { appearance, editor } = read.settings
            const stored = { ...appearance, ...editor }[key]
            expect(stored).to.equal(value === 'none' ? 'default' : value)
          }
        }
      }
    })
  })

  it('lists allowed options via list_available_settings', async function () {
    const res = await tools.execute(
      'list_available_settings',
      {},
      {
        projectId: 'p1',
        userId: '012345678901234567890123',
      }
    )

    expect(res.status).to.equal('ok')
    expect(res.options.compilers).to.include('pdflatex')
    expect(res.options.compilers).to.include('xelatex')
    expect(res.options.editorModes).to.include('vim')
    expect(res.options.overallThemes).to.include('dark')
    expect(res.options.editorThemes).to.include('monokai')
    expect(res.options.editorThemes).to.include('dracula')
    expect(res.options.editorThemes).to.include('tomorrow_night_eighties')
    expect(res.options.fontFamilies).to.deep.include({
      name: 'monaco',
      label: 'Monaco / Menlo / Consolas',
    })
    expect(res.options.spellCheckLanguages[0].code).to.equal('en')
  })

  describe('project snapshot', function () {
    const ctx = { projectId: 'p1', userId: '012345678901234567890123' }

    it('flushes once and reads docs in bulk instead of fetching each document', async function () {
      mockDocUpdater.flushProjectToMongo = sinon.stub().resolves()
      mockEntityHandler.getAllDocs = sinon.stub().resolves({
        '/main.tex': {
          _id: 'doc-1',
          name: 'main.tex',
          lines: ['\\section{Intro}'],
        },
        '/sections/a.tex': { _id: 'doc-2', name: 'a.tex', lines: ['text'] },
      })

      await tools.execute('list_files', {}, ctx)
      await tools.execute('search_text', { query: 'intro' }, ctx)

      expect(mockDocUpdater.flushProjectToMongo.calledOnce).to.equal(true)
      expect(mockEntityHandler.getAllDocs.calledOnce).to.equal(true)
      expect(mockDocUpdater.getDocument.called).to.equal(false)
    })

    it('bounds concurrent document reads when the flush fails', async function () {
      mockDocUpdater.flushProjectToMongo = sinon.stub().rejects(new Error('flush failed'))
      const docs = {}
      for (let i = 0; i < 100; i++) {
        docs[`/s${i}.tex`] = { _id: `doc-${i}`, name: `s${i}.tex`, lines: ['text'] }
      }
      mockEntityHandler.getAllDocs = sinon.stub().resolves(docs)
      let inFlight = 0
      let maxInFlight = 0
      mockDocUpdater.getDocument = sinon.stub().callsFake(async () => {
        inFlight++
        maxInFlight = Math.max(maxInFlight, inFlight)
        await new Promise(resolve => setTimeout(resolve, 1))
        inFlight--
        return { lines: ['text'] }
      })

      const snapshot = await inScope('p1', () => tools._getSnapshot('p1'))

      expect(mockDocUpdater.getDocument.callCount).to.equal(100)
      expect(maxInFlight).to.be.greaterThan(1)
      expect(maxInFlight).to.be.at.most(8)
      expect(snapshot.docs).to.have.length(100)
    })

    it('falls back to per-document reads when flushing is unavailable', async function () {
      const snapshot = await inScope('p1', () => tools._getSnapshot('p1'))
      expect(
        snapshot.docs.find(d => d.path === 'main.tex').lines
      ).to.deep.equal(['line 1', 'line 2: target text', 'line 3'])
    })

    it('resolves the root document path', async function () {
      const snapshot = await inScope('p1', () => tools._getSnapshot('p1'))
      expect(snapshot.rootPath).to.equal('main.tex')
    })

    it('rebuilds after an edit is applied', async function () {
      mockDocUpdater.flushProjectToMongo = sinon.stub().resolves()
      await inScope('p1', () => tools._getSnapshot('p1'))
      await tools.execute(
        'edit_file',
        { path: 'main.tex', oldText: 'target text', newText: 'new text' },
        ctx
      )
      await inScope('p1', () => tools._getSnapshot('p1'))
      expect(mockDocUpdater.flushProjectToMongo.calledTwice).to.equal(true)
    })
  })

  describe('list_files', function () {
    const ctx = { projectId: 'p1', userId: '012345678901234567890123' }

    it('lists binary files next to docs, sorted, and filters by glob', async function () {
      mockEntityHandler.getAllFiles = sinon.stub().resolves({
        '/figures/plot.png': { _id: 'f1', name: 'plot.png' },
      })

      const all = await tools.execute('list_files', {}, ctx)
      expect(all.files.map(f => `${f.path}:${f.type}`)).to.deep.equal([
        'chapters/intro.tex:doc',
        'figures/plot.png:binary',
        'main.tex:doc',
        'references.bib:doc',
      ])
      expect(all.total).to.equal(4)
      expect(all.truncated).to.equal(false)

      const figures = await tools.execute(
        'list_files',
        { glob: 'figures/*' },
        ctx
      )
      expect(figures.files.map(f => f.path)).to.deep.equal(['figures/plot.png'])
    })
  })

  describe('matchesGlob', function () {
    it('matches like the browser helper', async function () {
      const { matchesGlob } = await import('../../../app/src/AiAssistGlob.mjs')
      const cases = [
        ['sections/a.tex', 'sections/*.tex', true],
        ['sections/deep/a.tex', 'sections/*.tex', false],
        ['sections/deep/a.tex', 'sections/**/*.tex', true],
        ['a.tex', '**/*.tex', true],
        ['main.tex', 'mai?.tex', true],
        ['file(1).tex', 'file(1).tex', true],
      ]
      for (const [path, pattern, expected] of cases) {
        expect(matchesGlob(path, pattern), `${path} ~ ${pattern}`).to.equal(
          expected
        )
      }
    })
  })

  describe('index tools', function () {
    const ctx = { projectId: 'p1', userId: '012345678901234567890123' }

    beforeEach(function () {
      mockDocUpdater.flushProjectToMongo = sinon.stub().resolves()
      mockEntityHandler.getAllDocs = sinon.stub().resolves({
        '/main.tex': {
          _id: 'doc-1',
          name: 'main.tex',
          lines: [
            '\\documentclass{article}',
            '\\usepackage[margin=1in]{geometry}',
            '\\begin{document}',
            '\\section{Intro}\\label{sec:intro}',
            'See \\ref{sec:intro} and \\ref{sec:nope} and \\cite{knuth84}.',
            '\\subsection{Background}',
            '\\section{Method}',
            '\\end{document}',
          ],
        },
        '/refs.bib': {
          _id: 'doc-bib',
          name: 'refs.bib',
          lines: ['@book{knuth84,', '}'],
        },
      })
    })

    it('get_outline returns the section tree', async function () {
      const res = await tools.execute('get_outline', {}, ctx)
      expect(res.documentClass).to.equal('article')
      expect(
        res.sections.map(s => `${s.level}:${s.title}:${s.line}`)
      ).to.deep.equal(['1:Intro:4', '2:Background:6', '1:Method:7'])
    })

    it('get_outline narrows to one section with a line range', async function () {
      const res = await tools.execute('get_outline', { section: 'intro' }, ctx)
      expect(res.range).to.deep.equal({ from: 4, to: 6 })
      expect(res.sections.map(s => s.title)).to.deep.equal([
        'Intro',
        'Background',
      ])
      expect(res.hint).to.equal(
        'read_file with path=main.tex from=4 to=6 for the body'
      )
    })

    it('get_outline reports an unknown section with candidates', async function () {
      const res = await tools.execute(
        'get_outline',
        { section: 'Results' },
        ctx
      )
      expect(res.error).to.include('No section matches')
      expect(res.candidates).to.deep.equal(['Intro', 'Background', 'Method'])
    })

    it('get_packages lists packages with locations', async function () {
      const res = await tools.execute('get_packages', {}, ctx)
      expect(res.documentClass).to.equal('article')
      expect(res.packages).to.deep.equal([
        { name: 'geometry', options: 'margin=1in', line: 2, path: 'main.tex' },
      ])
    })

    it('get_references lists what is unused', async function () {
      const res = await tools.execute('get_references', {}, ctx)
      expect(res.uncitedBibKeys).to.be.an('array')
      expect(res.unusedLabels).to.be.an('array')
      expect(res.totals).to.include.keys('uncitedBibKeys', 'unusedLabels')
    })

    it('get_references resolves refs and citations', async function () {
      const res = await tools.execute(
        'get_references',
        { unresolvedOnly: true },
        ctx
      )
      expect(res.refs.map(r => r.key)).to.deep.equal(['sec:nope'])
      expect(res.citations).to.deep.equal([])
      expect(res.labels.map(l => l.key)).to.deep.equal(['sec:intro'])
    })
  })

  describe('search_text', function () {
    const ctx = { projectId: 'p1', userId: '012345678901234567890123' }

    beforeEach(function () {
      mockDocUpdater.flushProjectToMongo = sinon.stub().resolves()
      mockEntityHandler.getAllDocs = sinon.stub().resolves({
        '/main.tex': {
          _id: 'doc-1',
          name: 'main.tex',
          lines: ['\\section{Intro}', 'Hello World', 'bye'],
        },
        '/sections/a.tex': {
          _id: 'doc-2',
          name: 'a.tex',
          lines: ['hello again'],
        },
      })
    })

    it('is case-insensitive by default and returns context lines', async function () {
      const res = await tools.execute('search_text', { query: 'hello' }, ctx)
      expect(res.total).to.equal(2)
      expect(res.hits[0]).to.deep.equal({
        path: 'main.tex',
        line: 2,
        text: 'Hello World',
        before: ['\\section{Intro}'],
        after: ['bye'],
      })
    })

    it('honours caseSensitive, glob and contextLines 0', async function () {
      const res = await tools.execute(
        'search_text',
        {
          query: 'hello',
          caseSensitive: true,
          glob: 'sections/*.tex',
          contextLines: 0,
        },
        ctx
      )
      expect(res.hits).to.deep.equal([
        { path: 'sections/a.tex', line: 1, text: 'hello again' },
      ])
    })

    it('supports regular expressions', async function () {
      const res = await tools.execute(
        'search_text',
        { query: '^\\\\section\\{', regexp: true },
        ctx
      )
      expect(res.hits.map(h => `${h.path}:${h.line}`)).to.deep.equal([
        'main.tex:1',
      ])
    })

    it('returns an error for an invalid regular expression', async function () {
      const res = await tools.execute(
        'search_text',
        { query: '(', regexp: true },
        ctx
      )
      expect(res.error).to.include('regular expression')
    })

    it('clamps contextLines and truncates long lines in hits', async function () {
      const long = 'x'.repeat(5000)
      mockEntityHandler.getAllDocs = sinon.stub().resolves({
        '/main.tex': {
          _id: 'doc-1',
          name: 'main.tex',
          lines: [
            ...Array.from({ length: 19 }, (_, i) => `before ${i}`),
            `context ${long}`,
            `hello ${long}`,
            ...Array.from({ length: 20 }, (_, i) => `after ${i}`),
          ],
        },
      })

      const res = await tools.execute(
        'search_text',
        { query: 'hello', contextLines: 1000 },
        ctx
      )

      const hit = res.hits[0]
      expect(hit.before).to.have.length(5)
      expect(hit.after).to.have.length(5)
      expect(hit.text).to.equal(
        `hello ${long}`.slice(0, 2000) + '... [truncated]'
      )
      expect(hit.before[4]).to.equal(
        `context ${long}`.slice(0, 300) + '... [truncated]'
      )
      expect(hit.after[0]).to.equal('after 0')
    })
  })

  describe('read_file limits', function () {
    const ctx = { projectId: 'p1', userId: '012345678901234567890123' }

    it('reads at most 500 lines when no range is given and says where to continue', async function () {
      const lines = Array.from({ length: 1500 }, (_, i) => `l${i + 1}`)
      mockDocUpdater.getDocument = sinon.stub().resolves({ lines })

      const res = await tools.execute('read_file', { path: 'main.tex' }, ctx)

      expect(res.from).to.equal(1)
      expect(res.to).to.equal(500)
      expect(res.totalLines).to.equal(1500)
      expect(res.truncated).to.equal(true)
      expect(res.nextRange).to.deep.equal({ from: 501, to: 1000 })
      expect(res.content.split('\n')[499]).to.equal('500: l500')
    })

    it('caps an explicit range at 1000 lines', async function () {
      const lines = Array.from({ length: 1500 }, (_, i) => `l${i + 1}`)
      mockDocUpdater.getDocument = sinon.stub().resolves({ lines })

      const res = await tools.execute(
        'read_file',
        { path: 'main.tex', from: 1, to: 1500 },
        ctx
      )

      expect(res.to).to.equal(1000)
      expect(res.nextRange).to.deep.equal({ from: 1001, to: 1500 })
    })

    it('explains that a binary file cannot be read as text', async function () {
      mockEntityHandler.getAllFiles = sinon
        .stub()
        .resolves({ '/fig.png': { _id: 'f1', name: 'fig.png' } })
      const res = await tools.execute('read_file', { path: 'fig.png' }, ctx)
      expect(res.error).to.equal(
        'fig.png is a binary file and cannot be read as text.'
      )
    })

    it('does not resolve a.tex to data.tex', async function () {
      mockEntityHandler.getAllDocs = sinon
        .stub()
        .resolves([{ _id: 'doc-data', name: 'data.tex', path: 'data.tex' }])

      const res = await tools.execute('read_file', { path: 'a.tex' }, ctx)

      expect(res.error).to.equal('File not found: a.tex')
    })

    it('resolves a bare file name when exactly one document has it', async function () {
      mockEntityHandler.getAllDocs = sinon
        .stub()
        .resolves([
          { _id: 'doc-2', name: 'intro.tex', path: 'chapters/intro.tex' },
        ])

      const res = await tools.execute('read_file', { path: 'intro.tex' }, ctx)

      expect(res.error).to.equal(undefined)
      expect(res.totalLines).to.equal(2)
    })

    it('names the candidates when a bare file name is ambiguous', async function () {
      mockEntityHandler.getAllDocs = sinon.stub().resolves([
        { _id: 'doc-a', name: 'intro.tex', path: 'a/intro.tex' },
        { _id: 'doc-b', name: 'intro.tex', path: 'b/intro.tex' },
      ])

      const res = await tools.execute('read_file', { path: 'intro.tex' }, ctx)

      expect(res.error).to.equal(
        'File not found: intro.tex. Did you mean a/intro.tex or b/intro.tex?'
      )
    })
  })

  describe('view_compiled_pdf_overview and search_compiled_pdf', function () {
    const USER = '012345678901234567890123'
    const BUILD_ID = '18f4c3a2b10-0123456789abcdef'
    const ctx = { projectId: 'p1', userId: USER }
    let overview
    let search

    const OVERVIEW = {
      fromPage: 1,
      toPage: 3,
      pageCount: 3,
      paper: { width: 612, height: 792, name: 'Letter', orientation: 'portrait' },
      mixedSizes: false,
      fonts: { total: 4, notEmbedded: ['Arial'], type3: [] },
      columns: 4,
      pages: [
        {
          page: 1,
          source: [{ path: 'main.tex', startLine: 1, endLine: 35 }],
          blank: false,
          endsAt: null,
          gaps: [],
          overflow: [],
          badBoxes: 0,
          worstBadBox: null,
          unresolved: { refs: 0, cites: 0 },
        },
      ],
      image: { mediaType: 'image/png', data: 'iVBORw0KGgo=', bytes: 10 },
    }

    const MATCHES = {
      query: 'Figure ??',
      fromPage: 1,
      toPage: 3,
      pageCount: 3,
      matchCount: 1,
      pages: [3],
      matches: [
        {
          page: 3,
          y: 41,
          text: 'Figure ??',
          context: 'as shown in Figure ?? the model',
          path: 'main.tex',
          line: 120,
        },
      ],
      truncated: false,
    }

    async function compileWithPdf(extra = {}) {
      mockCompileManager.compile.resolves({
        status: 'success',
        buildId: BUILD_ID,
        clsiServerId: 'clsi-1',
        outputFiles: [{ path: 'output.pdf' }],
        ...extra,
      })
      return tools.execute('compile_project', {}, ctx)
    }

    beforeEach(function () {
      overview = sinon.stub().resolves(OVERVIEW)
      search = sinon.stub().resolves(MATCHES)
      tools.pdfPageInspector = { inspect: sinon.stub(), overview, search }
    })

    describe('view_compiled_pdf_overview', function () {
      it('asks for a compile when this chat has none', async function () {
        const res = await tools.execute('view_compiled_pdf_overview', {}, ctx)
        expect(res.error).to.match(/call compile_project/i)
        expect(overview.called).to.equal(false)
      })

      it('says the last compile wrote no PDF', async function () {
        mockCompileManager.compile.resolves({ status: 'failure', outputFiles: [] })
        await tools.execute('compile_project', {}, ctx)
        const res = await tools.execute('view_compiled_pdf_overview', {}, ctx)
        expect(res.error).to.include('produced no PDF')
        expect(overview.called).to.equal(false)
      })

      it('renders the range of the last build, with the paths and flags the inspector needs', async function () {
        await compileWithPdf()
        const res = await tools.execute(
          'view_compiled_pdf_overview',
          { fromPage: '1', toPage: '3' },
          ctx
        )
        expect(overview.firstCall.args[0]).to.deep.include({
          projectId: 'p1',
          userId: USER,
          buildId: BUILD_ID,
          clsiServerId: 'clsi-1',
          rootDocPath: 'main.tex',
          fromPage: 1,
          toPage: 3,
          withImage: true,
        })
        expect(res).to.deep.include({ status: 'ok', pageCount: 3, columns: 4 })
        expect(res.image.data).to.equal('iVBORw0KGgo=')
        expect(res.stale).to.equal(undefined)
        expect(res.imageOmitted).to.equal(undefined)
      })

      it('starts at page 1 and leaves the end to the inspector by default', async function () {
        await compileWithPdf()
        await tools.execute('view_compiled_pdf_overview', {}, ctx)
        expect(overview.firstCall.args[0].fromPage).to.equal(1)
        expect(overview.firstCall.args[0]).to.not.have.property('toPage')
      })

      it('rejects a page range that is not whole or does not run forward', async function () {
        await compileWithPdf()
        const zero = await tools.execute(
          'view_compiled_pdf_overview',
          { fromPage: 0 },
          ctx
        )
        expect(zero.error).to.equal(
          'fromPage must be a whole number from 1, got 0.'
        )
        const text = await tools.execute(
          'view_compiled_pdf_overview',
          { fromPage: 'two' },
          ctx
        )
        expect(text.error).to.include('fromPage must be a whole number')
        const backwards = await tools.execute(
          'view_compiled_pdf_overview',
          { fromPage: 4, toPage: 2 },
          ctx
        )
        expect(backwards.error).to.equal(
          'toPage must be a whole number from fromPage (4), got 2.'
        )
        expect(overview.called).to.equal(false)
      })

      it('skips the image for a model that refused images', async function () {
        await compileWithPdf()
        overview.resolves({ ...OVERVIEW, image: null })
        const res = await tools.execute(
          'view_compiled_pdf_overview',
          {},
          { ...ctx, images: false }
        )
        expect(overview.firstCall.args[0].withImage).to.equal(false)
        expect(res.imageOmitted).to.equal(true)
      })

      it('says the project changed after the build', async function () {
        await compileWithPdf()
        tools.lastCompileResult.get('p1').at -= 1000
        await tools.execute(
          'edit_file',
          { path: 'main.tex', oldText: 'target text', newText: 'new text' },
          ctx
        )
        const res = await tools.execute('view_compiled_pdf_overview', {}, ctx)
        expect(res.stale).to.equal(true)
      })

      it('returns the inspector error and its details to the model', async function () {
        await compileWithPdf()
        overview.rejects(
          new PdfPageError(
            PDF_PAGE_ERRORS.PAGE_OUT_OF_RANGE,
            'Page 9 does not exist: the PDF has 3 page(s).',
            { pageCount: 3 }
          )
        )
        const res = await tools.execute(
          'view_compiled_pdf_overview',
          { fromPage: 9 },
          ctx
        )
        expect(res).to.deep.equal({
          error: 'Page 9 does not exist: the PDF has 3 page(s).',
          pageCount: 3,
          isError: true,
        })
      })

      it('describes the range and what it checks, and that thumbnails are small', function () {
        const spec = tools
          .getToolSpecs()
          .find(tool => tool.name === 'view_compiled_pdf_overview')
        expect(spec.description).to.match(/up to 12 pages/)
        expect(spec.description).to.match(/Thumbnails are too small/)
        expect(spec.description).to.match(/Returns the image/)
        expect(Object.keys(spec.parameters.properties)).to.deep.equal([
          'fromPage',
          'toPage',
        ])
        expect(spec.parameters.required).to.equal(undefined)
      })
    })

    describe('search_compiled_pdf', function () {
      it('asks for a compile when this chat has none', async function () {
        const res = await tools.execute(
          'search_compiled_pdf',
          { query: 'Figure' },
          ctx
        )
        expect(res.error).to.match(/call compile_project/i)
        expect(search.called).to.equal(false)
      })

      it('says the last compile wrote no PDF', async function () {
        mockCompileManager.compile.resolves({ status: 'failure', outputFiles: [] })
        await tools.execute('compile_project', {}, ctx)
        const res = await tools.execute(
          'search_compiled_pdf',
          { query: 'Figure' },
          ctx
        )
        expect(res.error).to.include('produced no PDF')
        expect(search.called).to.equal(false)
      })

      it('searches the last build for the trimmed query, with the page range', async function () {
        await compileWithPdf()
        const res = await tools.execute(
          'search_compiled_pdf',
          { query: '  Figure ??  ', fromPage: '1', toPage: '3' },
          ctx
        )
        expect(search.firstCall.args[0]).to.deep.include({
          projectId: 'p1',
          userId: USER,
          buildId: BUILD_ID,
          clsiServerId: 'clsi-1',
          rootDocPath: 'main.tex',
          query: 'Figure ??',
          fromPage: 1,
          toPage: 3,
        })
        expect(res).to.deep.include({ status: 'ok', matchCount: 1 })
        expect(res.matches[0].line).to.equal(120)
      })

      it('leaves the page range and the image out of a search', async function () {
        await compileWithPdf()
        const res = await tools.execute(
          'search_compiled_pdf',
          { query: 'Figure' },
          { ...ctx, images: false }
        )
        expect(search.firstCall.args[0]).to.not.have.property('fromPage')
        expect(search.firstCall.args[0]).to.not.have.property('toPage')
        expect(search.firstCall.args[0]).to.not.have.property('withImage')
        expect(res).to.not.have.property('imageOmitted')
        expect(res).to.not.have.property('image')
      })

      it('takes a bare number as the text to find', async function () {
        await compileWithPdf()
        await tools.execute('search_compiled_pdf', { query: 2024 }, ctx)
        expect(search.firstCall.args[0].query).to.equal('2024')
      })

      it('refuses a missing, blank or over-long query', async function () {
        await compileWithPdf()
        for (const args of [
          {},
          { query: '   ' },
          { query: 'x'.repeat(201) },
          { query: { text: 'Figure' } },
        ]) {
          const res = await tools.execute('search_compiled_pdf', args, ctx)
          expect(res.error).to.match(/query must be the text to find/)
        }
        expect(search.called).to.equal(false)
        const longest = await tools.execute(
          'search_compiled_pdf',
          { query: 'x'.repeat(200) },
          ctx
        )
        expect(longest.error).to.equal(undefined)
        expect(search.calledOnce).to.equal(true)
      })

      it('refuses a page range that does not run forward', async function () {
        await compileWithPdf()
        const res = await tools.execute(
          'search_compiled_pdf',
          { query: 'Figure', fromPage: 5, toPage: 2 },
          ctx
        )
        expect(res.error).to.equal(
          'toPage must be a whole number from fromPage (5), got 2.'
        )
        expect(search.called).to.equal(false)
      })

      it('says the project changed after the build', async function () {
        await compileWithPdf()
        tools.lastCompileResult.get('p1').at -= 1000
        await tools.execute(
          'edit_file',
          { path: 'main.tex', oldText: 'target text', newText: 'new text' },
          ctx
        )
        const res = await tools.execute(
          'search_compiled_pdf',
          { query: 'Figure' },
          ctx
        )
        expect(res.stale).to.equal(true)
      })

      it('returns the inspector error to the model', async function () {
        await compileWithPdf()
        search.rejects(
          new PdfPageError('invalid_query', 'The query is empty.')
        )
        const res = await tools.execute(
          'search_compiled_pdf',
          { query: 'Figure' },
          ctx
        )
        expect(res).to.deep.equal({ error: 'The query is empty.', isError: true })
      })

      it('describes the matching rules and what comes back', function () {
        const spec = tools
          .getToolSpecs()
          .find(tool => tool.name === 'search_compiled_pdf')
        expect(spec.description).to.match(/Matching ignores case/)
        expect(spec.description).to.match(/Returns up to 20 matches/)
        expect(spec.description).to.match(/search_text searches the \.tex source/)
        expect(Object.keys(spec.parameters.properties)).to.deep.equal([
          'query',
          'fromPage',
          'toPage',
        ])
        expect(spec.parameters.required).to.deep.equal(['query'])
      })
    })
  })

  it('lists the PDF tools right after get_compile_result, in order', function () {
    const names = tools.getToolSpecs().map(spec => spec.name)
    const at = names.indexOf('get_compile_result')
    expect(names.slice(at + 1, at + 7)).to.deep.equal([
      'view_compiled_pdf_page',
      'view_compiled_pdf_overview',
      'search_compiled_pdf',
      'resolve_pdf_block',
      'diff_compiled_pdf',
      'inspect_compiled_style',
    ])
  })

  it('returns all 34 tool specifications in getToolSpecs', function () {
    const specs = tools.getToolSpecs()
    const names = specs.map(s => s.name)
    const expected = [
      'get_outline',
      'get_packages',
      'get_references',
      'list_files',
      'read_file',
      'search_text',
      'search_library',
      'edit_file',
      'create_file',
      'rename_symbol',
      'move_file',
      'delete_file',
      'compile_project',
      'get_compile_result',
      'view_compiled_pdf_page',
      'view_compiled_pdf_overview',
      'search_compiled_pdf',
      'resolve_pdf_block',
      'diff_compiled_pdf',
      'inspect_compiled_style',
      'get_project_settings',
      'configure_appearance_settings',
      'configure_compiler_settings',
      'configure_editor_settings',
      'list_available_settings',
      'highlight_in_pdf',
      'list_comments',
      'add_comment',
      'reply_comment',
      'resolve_comment',
      'list_reviews',
      'add_review',
      'list_history',
      'get_history_diff',
    ]

    expect(names).to.deep.equal(expected)
    expect(specs).to.have.lengthOf(34)

    // Verify parameter schemas for settings specs
    const compSpec = specs.find(s => s.name === 'configure_compiler_settings')
    expect(compSpec.parameters.properties).to.have.all.keys(
      'compiler',
      'imageName',
      'rootDocPath',
      'draft',
      'stopOnFirstError'
    )

    const appSpec = specs.find(s => s.name === 'configure_appearance_settings')
    expect(appSpec.parameters.properties).to.have.all.keys(
      'overallTheme',
      'editorTheme',
      'editorLightTheme',
      'editorDarkTheme',
      'darkModePdf',
      'fontSize',
      'fontFamily',
      'lineHeight'
    )

    const edSpec = specs.find(s => s.name === 'configure_editor_settings')
    expect(edSpec.parameters.properties).to.have.all.keys(
      'mode',
      'autoComplete',
      'autoPairDelimiters',
      'syntaxValidation',
      'pdfViewer',
      'mathPreview',
      'breadcrumbs',
      'editorTabs',
      'spellCheckLanguage'
    )
  })

  it('keeps the tool schemas lean', function () {
    const specs = tools.getToolSpecs()
    const search = specs.find(s => s.name === 'search_text')
    expect(search.parameters.properties).to.not.have.property('path')
    const appearance = specs.find(
      s => s.name === 'configure_appearance_settings'
    )
    expect(
      appearance.parameters.properties.editorTheme.description.length
    ).to.be.lessThan(120)
    const available = specs.find(s => s.name === 'list_available_settings')
    expect(available.description.length).to.be.lessThan(200)
  })

  it('search_text still honours a path argument', async function () {
    const res = await tools.execute(
      'search_text',
      { query: 'no match', path: 'chapters/*.tex' },
      { projectId: 'p1', userId: '012345678901234567890123' }
    )
    expect(res.hits.map(hit => hit.path)).to.deep.equal(['chapters/intro.tex'])
  })

  it('rejects execution when userId is missing or invalid without falling back to owner_ref', async function () {
    const customTools = new AiAssistTools({
      projectGetter: {
        getProject: sinon
          .stub()
          .resolves({ owner_ref: '507f1f77bcf86cd799439011' }),
      },
    })

    const result = await customTools.execute(
      'edit_file',
      { path: 'main.tex', oldText: 'a', newText: 'b' },
      {
        projectId: '507f1f77bcf86cd799439012',
        userId: null,
      }
    )

    expect(result.error).to.include('user')
    expect(customTools.projectGetter.getProject.called).to.be.false
  })

  it('rejects path traversal attempts in read_file, edit_file, and create_file', async function () {
    const customTools = new AiAssistTools()
    const badPaths = [
      '../../etc/passwd',
      '../secret.tex',
      '/../root.tex',
      'a/../AGENTS.md',
      'chapters/..',
    ]

    for (const path of badPaths) {
      const readResult = await customTools.execute(
        'read_file',
        { path },
        {
          projectId: '507f1f77bcf86cd799439012',
          userId: '507f1f77bcf86cd799439011',
        }
      )
      expect(readResult.error, `read_file should reject ${path}`).to.include(
        'traversal'
      )

      const editResult = await customTools.execute(
        'edit_file',
        { path, oldText: 'x', newText: 'y' },
        {
          projectId: '507f1f77bcf86cd799439012',
          userId: '507f1f77bcf86cd799439011',
        }
      )
      expect(editResult.error, `edit_file should reject ${path}`).to.include(
        'traversal'
      )

      const createResult = await customTools.execute(
        'create_file',
        { path, content: 'x' },
        {
          projectId: '507f1f77bcf86cd799439012',
          userId: '507f1f77bcf86cd799439011',
        }
      )
      expect(createResult.error, `create_file should reject ${path}`).to.include(
        'traversal'
      )
    }
  })

  it('normalizes leading ./ segments consistently across create_file and edit_file', async function () {
    const validUserId = '012345678901234567890123'
    const createRes = await tools.execute(
      'create_file',
      { path: './chapters/new.tex', content: 'hi' },
      { projectId: 'p1', userId: validUserId }
    )
    expect(createRes.status).to.equal('applied')
    expect(createRes.path).to.equal('chapters/new.tex')
    expect(mockEditorController.promises.upsertDocWithPath.firstCall.args[1]).to.equal(
      'chapters/new.tex'
    )

    const editRes = await tools.execute(
      'edit_file',
      { path: './main.tex', oldText: 'target text', newText: 'updated' },
      { projectId: 'p1', userId: validUserId }
    )
    expect(editRes.status).to.equal('applied')
    expect(editRes.path).to.equal('main.tex')
  })

  describe('edit planning', function () {
    const ctx = { projectId: 'p1', userId: '012345678901234567890123' }

    describe('hardening', function () {
      it('splices $-patterns in LaTeX replacement text verbatim', async function () {
        mockDocUpdater.getDocument.callsFake(async (pid, docId) =>
          docId === 'doc-1'
            ? { lines: ['line 1', 'line 2: target text\r', 'line 3'], version: 1 }
            : { lines: ['other'], version: 1 }
        )
        const res = await tools.execute(
          'edit_file',
          {
            path: 'main.tex',
            oldText: 'line 2: target text\nline 3',
            newText: 'a $$x$$ b $& c $\' d',
          },
          ctx
        )
        expect(res.status).to.equal('applied')
        expect(res.startLine).to.equal(2)
        expect(mockDocUpdater.setDocument.firstCall.args[3]).to.deep.equal([
          'line 1',
          'a $$x$$ b $& c $\' d',
        ])
      })

      it('create_file refuses a path that already holds a document', async function () {
        const res = await tools.execute(
          'create_file',
          { path: 'main.tex', content: 'x' },
          ctx
        )
        expect(res.status).to.equal('error')
        expect(res.isError).to.equal(true)
        expect(res.error).to.include('edit_file')
      })

      it('edit_file refuses when the target moved since review', async function () {
        const plan = await tools.checkEdit(
          { path: 'main.tex', oldText: 'target text', newText: 'x' },
          ctx
        )
        expect(plan.matchKind).to.equal('exact')
        expect(plan.crossFile).to.equal(false)
        const res = await tools.execute(
          'edit_file',
          { path: 'chapters/intro.tex', oldText: 'target text', newText: 'x' },
          { ...ctx, reviewAnchor: { ...plan.reviewAnchor, path: 'other.tex' } }
        )
        expect(res.status).to.equal('drifted')
        expect(res.isError).to.equal(true)
        expect(mockDocUpdater.setDocument.called).to.equal(false)
      })

      it('refuses an edit if document content changes after review', async function () {
        const args = { path: 'main.tex', oldText: 'target text', newText: 'x' }
        const review = await tools.checkEdit(args, ctx)
        mockDocUpdater.getDocument.resolves({
          lines: ['new line', 'line 1', 'line 2: target text', 'line 3'],
          version: 2,
        })
        const res = await tools.execute('edit_file', args, {
          ...ctx,
          reviewAnchor: review.reviewAnchor,
        })
        expect(res.status).to.equal('drifted')
        expect(mockDocUpdater.setDocument.called).to.equal(false)
      })

      it('refuses a replacement document at the reviewed path', async function () {
        const args = { path: 'main.tex', oldText: 'target text', newText: 'x' }
        const review = await tools.checkEdit(args, ctx)
        const res = await tools.execute('edit_file', args, {
          ...ctx,
          reviewAnchor: { ...review.reviewAnchor, docId: 'replaced-doc' },
        })
        expect(res.status).to.equal('drifted')
        expect(mockDocUpdater.setDocument.called).to.equal(false)
      })

      it('refuses a different result against an otherwise identical review', async function () {
        const review = await tools.checkEdit(
          { path: 'main.tex', oldText: 'target text', newText: 'x' }, ctx
        )
        const res = await tools.execute(
          'edit_file',
          { path: 'main.tex', oldText: 'target text', newText: 'other' },
          { ...ctx, reviewAnchor: review.reviewAnchor }
        )
        expect(res.status).to.equal('drifted')
        expect(mockDocUpdater.setDocument.called).to.equal(false)
      })

      it('edit_file refuses when the live text changed after planning', async function () {
        let reads = 0
        mockDocUpdater.getDocument.callsFake(async () => {
          reads++
          return {
            lines:
              reads === 1
                ? ['line 1', 'line 2: target text', 'line 3']
                : ['line 1', 'typed meanwhile', 'line 2: target text', 'line 3'],
          }
        })
        const res = await tools.execute(
          'edit_file',
          { path: 'main.tex', oldText: 'target text', newText: 'x' },
          ctx
        )
        expect(res.status).to.equal('drifted')
        expect(mockDocUpdater.setDocument.called).to.equal(false)
      })

      it('uses the fresh version and reports an atomic version conflict as drift', async function () {
        mockDocUpdater.setDocument.resolves({ versionConflict: true })
        const res = await tools.execute(
          'edit_file',
          { path: 'main.tex', oldText: 'target text', newText: 'x' },
          ctx
        )
        expect(res.status).to.equal('drifted')
        expect(mockDocUpdater.setDocument.calledOnce).to.equal(true)
        expect(mockDocUpdater.setDocument.firstCall.args.slice(4)).to.deep.equal([
          'ai-assist', 1,
        ])
      })

      it('refuses to write without a valid fresh document version', async function () {
        mockDocUpdater.getDocument.callsFake(async () => ({
          lines: ['line 1', 'line 2: target text', 'line 3'],
        }))
        const res = await tools.execute(
          'edit_file',
          { path: 'main.tex', oldText: 'target text', newText: 'x' },
          ctx
        )
        expect(res.status).to.equal('drifted')
        expect(mockDocUpdater.setDocument.called).to.equal(false)
      })

      it('marks error results with isError and keeps their fields', async function () {
        const res = await tools.execute(
          'edit_file',
          { path: 'main.tex', oldText: 'not in the file at all', newText: 'x' },
          ctx
        )
        expect(res.status).to.equal('noMatch')
        expect(res.isError).to.equal(true)
        expect(res.error).to.be.a('string')
      })

      it('refuses a bad rootDocId before changing the compiler', async function () {
        const res = await tools.execute(
          'configure_compiler_settings',
          { compiler: 'pdflatex', rootDocId: 'not-an-id' },
          ctx
        )
        expect(res.error).to.include('rootDocId')
        expect(mockProjectOptionsHandler.setCompiler.called).to.equal(false)
      })

      it('reports draft as unsupported instead of applied', async function () {
        const bare = new AiAssistTools({
          docUpdater: mockDocUpdater,
          entityHandler: mockEntityHandler,
          projectGetter: mockProjectGetter,
          editorController: mockEditorController,
          compileManager: mockCompileManager,
          projectOptionsHandler: {},
          userModel: mockUserModel,
          settings: mockSettings,
        })
        const res = await bare.execute(
          'configure_compiler_settings',
          { draft: true },
          ctx
        )
        expect(res.error).to.include('draft')
        expect(res.status).to.not.equal('applied')
      })
    })

    it('checkEdit accepts an edit whose anchor is unique, without writing', async function () {
      const res = await tools.checkEdit(
        { path: 'main.tex', oldText: 'target text', newText: 'x' },
        ctx
      )
      expect(res.status).to.equal('ok')
      expect(res.path).to.equal('main.tex')
      expect(res.oldText).to.equal('target text')
      expect(res.newText).to.equal('x')
      expect(res.startLine).to.be.a('number')
      expect(mockDocUpdater.setDocument.called).to.equal(false)
    })

    it('checkEdit reports noMatch when the anchor is nowhere in the project', async function () {
      const res = await tools.checkEdit(
        { path: 'main.tex', oldText: 'nope', newText: 'x' },
        ctx
      )
      expect(res.status).to.equal('noMatch')
      expect(res.error).to.be.a('string')
    })

    it('checkEdit reports noMatch for a whitespace-only anchor the range lacks', async function () {
      const res = await tools.checkEdit(
        { path: 'main.tex', oldText: ' ', newText: ' ', startLine: 1 },
        ctx
      )
      expect(res.status).to.equal('noMatch')
    })

    it('checkEdit reports ambiguous with the match count', async function () {
      const res = await tools.checkEdit(
        { path: 'main.tex', oldText: 'line', newText: 'x' },
        ctx
      )
      expect(res.status).to.equal('ambiguous')
      expect(res.matches).to.equal(3)
    })

    it('checkEdit rejects path traversal', async function () {
      const res = await tools.checkEdit(
        { path: '../secret.tex', oldText: 'a', newText: 'b' },
        ctx
      )
      expect(res.status).to.equal('error')
      expect(res.error).to.include('traversal')
    })

    it('edit_file returns a noMatch status instead of a bare error', async function () {
      const res = await tools.execute(
        'edit_file',
        { path: 'main.tex', oldText: 'nope', newText: 'x' },
        ctx
      )
      expect(res.status).to.equal('noMatch')
      expect(mockDocUpdater.setDocument.called).to.equal(false)
    })

    it('sanitizes line-number prefixes from newText in edit_file', async function () {
      const result = await tools.execute(
        'edit_file',
        {
          path: 'main.tex',
          oldText: 'line 2: target text',
          newText: '2: line 2: replaced text',
        },
        ctx
      )
      expect(result.status).to.equal('applied')
      expect(mockDocUpdater.setDocument.calledOnce).to.be.true
      const lines = mockDocUpdater.setDocument.firstCall.args[3]
      expect(lines).to.deep.equal(['line 1', 'line 2: replaced text', 'line 3'])
    })

    it('edit_file deletes a line range without oldText', async function () {
      const res = await tools.execute(
        'edit_file',
        { path: 'main.tex', startLine: 2, endLine: 3, newText: '' },
        ctx
      )
      expect(res.status).to.equal('applied')
      expect(mockDocUpdater.setDocument.firstCall.args[3]).to.deep.equal([
        'line 1',
      ])
      expect(res).to.include({
        startLine: 2,
        endLine: null,
        lineDelta: -2,
        excerpt: '1: line 1',
      })
    })

    it('edit_file reports the new line range, the line shift and the lines around it', async function () {
      const res = await tools.execute(
        'edit_file',
        { path: 'main.tex', oldText: 'target text', newText: 'a\nb' },
        ctx
      )

      expect(res.status).to.equal('applied')
      expect(res).to.include({
        path: 'main.tex',
        startLine: 2,
        endLine: 3,
        lineDelta: 1,
      })
      expect(res.excerpt).to.equal('1: line 1\n2: line 2: a\n3: b\n4: line 3')
    })

    it('checkEdit uses startLine to pick one of two identical anchors', async function () {
      mockDocUpdater.getDocument = sinon
        .stub()
        .resolves({ lines: ['a', 'dup', 'b', 'dup'] })

      const res = await tools.checkEdit(
        { path: 'main.tex', oldText: 'dup', newText: 'X', startLine: 4 },
        ctx
      )

      expect(res.status).to.equal('ok')
      expect(res.startLine).to.equal(4)
    })

    it('checkEdit accepts startLine sent as a string', async function () {
      mockDocUpdater.getDocument = sinon
        .stub()
        .resolves({ lines: ['a', 'dup', 'b', 'dup'] })

      const res = await tools.checkEdit(
        { path: 'main.tex', oldText: 'dup', newText: 'X', startLine: '4' },
        ctx
      )

      expect(res.status).to.equal('ok')
      expect(res.startLine).to.equal(4)
    })

    it('does not move an edit to another file on a whitespace-only match', async function () {
      const res = await tools.checkEdit(
        { path: 'main.tex', oldText: 'no   match  here', newText: 'x' },
        ctx
      )

      expect(res.status).to.equal('noMatch')
    })

    it('moves an edit to the file that contains the exact anchor', async function () {
      const res = await tools.checkEdit(
        { path: 'main.tex', oldText: 'no match here', newText: 'x' },
        ctx
      )

      expect(res.status).to.equal('ok')
      expect(res.path).to.equal('chapters/intro.tex')
    })

    it('endDocumentLine finds the last uncommented \\end{document}', function () {
      expect(endDocumentLine('a\n\\end{document}\n')).to.equal(2)
      expect(endDocumentLine('a\n% \\end{document}\n')).to.equal(null)
      expect(endDocumentLine('\\end{document} % done')).to.equal(1)
      expect(endDocumentLine('no end here')).to.equal(null)
    })

    it('refuses to append after \\end{document}', async function () {
      mockDocUpdater.getDocument = sinon
        .stub()
        .resolves({ lines: ['\\begin{document}', 'x', '\\end{document}'] })

      const res = await tools.checkEdit(
        { path: 'main.tex', oldText: '', newText: 'y' },
        ctx
      )

      expect(res.status).to.equal('error')
      expect(res.error).to.include('line 3')
    })

    it('still appends to a file without \\end{document}', async function () {
      const res = await tools.checkEdit(
        { path: 'main.tex', oldText: '', newText: 'line 4' },
        ctx
      )

      expect(res.status).to.equal('ok')
    })

    it('checkEdit resolves a line range to the text it replaces, and re-applies from that', async function () {
      const args = {
        path: 'main.tex',
        startLine: 1,
        endLine: 2,
        newText: 'new',
      }
      const plan = await tools.checkEdit(args, ctx)
      expect(plan).to.include({
        status: 'ok',
        oldText: 'line 1\nline 2: target text',
        newText: 'new',
        startLine: 1,
      })

      // The run loop executes with the resolved oldText alongside the original range.
      const res = await tools.execute(
        'edit_file',
        { ...args, oldText: plan.oldText },
        ctx
      )
      expect(res.status).to.equal('applied')
      expect(mockDocUpdater.setDocument.firstCall.args[3]).to.deep.equal([
        'new',
        'line 3',
      ])
    })

    it('edit_file rejects a line range that starts past the end of the file', async function () {
      const res = await tools.checkEdit(
        { path: 'main.tex', startLine: 9, endLine: 12, newText: '' },
        ctx
      )
      expect(res.status).to.equal('error')
      expect(res.error).to.include('3 lines')
    })

    it('edit_file appends when the line range starts one past the last line', async function () {
      const res = await tools.execute(
        'edit_file',
        { path: 'main.tex', startLine: 4, endLine: 4, newText: 'line 4' },
        ctx
      )
      expect(res.status).to.equal('applied')
      expect(mockDocUpdater.setDocument.firstCall.args[3]).to.deep.equal([
        'line 1',
        'line 2: target text',
        'line 3',
        'line 4',
      ])
    })

    it('edit_file schema lets a line range stand in for oldText', function () {
      const editSpec = tools.getToolSpecs().find(s => s.name === 'edit_file')
      expect(editSpec.parameters.required).to.deep.equal(['path', 'newText'])
    })

    it('edit_file schema describes oldText: "" strictly for appending, not replacing', function () {
      const specs = tools.getToolSpecs()
      const editSpec = specs.find(s => s.name === 'edit_file')
      expect(editSpec.description).to.not.include(
        'empty string "" if replacing the entire file'
      )
      expect(editSpec.parameters.properties.oldText.description).to.include(
        'append'
      )
      expect(editSpec.parameters.properties).to.have.property('startLine')
      expect(editSpec.parameters.properties).to.have.property('endLine')
    })

    it('reports error deltas and regressed flag in compile_project', async function () {
      const validUserId = '012345678901234567890123'
      const log1 = [
        './main.tex:10: Undefined control sequence.',
        'l.10 \\foo',
      ].join('\n')

      tools.clsiManager = {
        getOutputFileStream: sinon.stub().resolves([Buffer.from(log1)]),
      }
      mockCompileManager.compile.resolves({
        status: 'failure',
        buildId: 'b1',
        clsiServerId: 's1',
        outputFiles: [{ path: 'output.log' }],
      })

      const firstCompile = await tools.execute(
        'compile_project',
        {},
        { projectId: 'p1', userId: validUserId }
      )
      expect(firstCompile.status).to.equal('failure')
      expect(firstCompile.errorCount).to.equal(1)
      expect(firstCompile.errorDelta).to.equal(0)
      expect(firstCompile.primaryError.message).to.equal(
        'Undefined control sequence.'
      )

      // Second compile introduces an additional error
      const log2 = [
        './main.tex:15: Undefined control sequence.',
        'l.15 \\foo',
        './main.tex:20: Missing $ inserted.',
        'l.20 $',
      ].join('\n')
      tools.clsiManager.getOutputFileStream = sinon
        .stub()
        .resolves([Buffer.from(log2)])

      const secondCompile = await tools.execute(
        'compile_project',
        {},
        { projectId: 'p1', userId: validUserId }
      )
      expect(secondCompile.errorCount).to.equal(2)
      expect(secondCompile.errorDelta).to.equal(1)
      expect(secondCompile.newErrorsCount).to.equal(1)
      expect(secondCompile.regressed).to.equal(true)
      expect(secondCompile.message).to.match(/WARNING: Compilation worsened/i)
      expect(secondCompile.cascadingErrorsCount).to.equal(1)
    })

    it('defaults includeRaw to true in get_compile_result', async function () {
      const validUserId = '012345678901234567890123'
      const log = [
        './main.tex:10: Undefined control sequence.',
        'l.10 \\foo',
      ].join('\n')

      tools.clsiManager = {
        getOutputFileStream: sinon.stub().resolves([Buffer.from(log)]),
      }
      mockCompileManager.compile.resolves({
        status: 'failure',
        buildId: 'b1',
        clsiServerId: 's1',
        outputFiles: [{ path: 'output.log' }],
      })

      await tools.execute(
        'compile_project',
        {},
        { projectId: 'p1', userId: validUserId }
      )
      const res = await tools.execute(
        'get_compile_result',
        {},
        { projectId: 'p1', userId: validUserId }
      )

      expect(res.status).to.equal('failure')
      expect(res.primaryError).to.not.equal(null)
      expect(res.errors[0].excerpt).to.include('l.10 \\foo')
    })

    it('gives each error its own log excerpt, even when messages repeat', async function () {
      const validUserId = '012345678901234567890123'
      const log = [
        './main.tex:3: Undefined control sequence.',
        'l.3 \\foo',
        '',
        './main.tex:9: Undefined control sequence.',
        'l.9 \\bar',
      ].join('\n')
      tools.clsiManager = {
        getOutputFileStream: sinon.stub().resolves([Buffer.from(log)]),
      }
      mockCompileManager.compile.resolves({
        status: 'failure',
        buildId: 'b1',
        clsiServerId: 's1',
        outputFiles: [{ path: 'output.log' }],
      })

      const res = await tools.execute(
        'compile_project',
        {},
        { projectId: 'p1', userId: validUserId }
      )

      expect(res.errors).to.have.length(2)
      expect(res.errors[0].excerpt).to.equal('l.3 \\foo')
      expect(res.errors[1].excerpt).to.equal('l.9 \\bar')
    })

    it('never attaches excerpts to warnings and strips them when includeRaw is false', async function () {
      const validUserId = '012345678901234567890123'
      const log = [
        'LaTeX Warning: Reference `a` on page 1 undefined on input line 4.',
        './main.tex:3: Undefined control sequence.',
        'l.3 \\foo',
      ].join('\n')
      tools.clsiManager = {
        getOutputFileStream: sinon.stub().resolves([Buffer.from(log)]),
      }
      mockCompileManager.compile.resolves({
        status: 'failure',
        buildId: 'b1',
        clsiServerId: 's1',
        outputFiles: [{ path: 'output.log' }],
      })
      await tools.execute(
        'compile_project',
        {},
        { projectId: 'p1', userId: validUserId }
      )

      const all = await tools.execute(
        'get_compile_result',
        {},
        { projectId: 'p1', userId: validUserId }
      )
      expect(all.warnings[0]).to.not.have.property('excerpt')
      expect(all.errors[0].excerpt).to.equal('l.3 \\foo')

      const bare = await tools.execute(
        'get_compile_result',
        { includeRaw: false },
        { projectId: 'p1', userId: validUserId }
      )
      expect(bare.errors[0]).to.not.have.property('excerpt')
    })

    it('get_compile_result never compiles', async function () {
      const validUserId = '012345678901234567890123'
      const res = await tools.execute(
        'get_compile_result',
        {},
        { projectId: 'never-compiled', userId: validUserId }
      )

      expect(res.status).to.equal('none')
      expect(res.message).to.include('compile_project')
      expect(mockCompileManager.compile.called).to.equal(false)
    })

    it('remembers compiles for at most 100 projects and keeps no raw log', async function () {
      const validUserId = '012345678901234567890123'
      for (let index = 0; index <= 100; index++) {
        await tools.execute(
          'compile_project',
          {},
          { projectId: `p${index}`, userId: validUserId }
        )
      }

      expect(tools.lastCompileResult.size).to.equal(100)
      expect(tools.lastCompileResult.has('p0')).to.equal(false)
      expect(tools.lastCompileResult.get('p100')).to.not.have.property('rawLog')
    })
  })
})

describe('project instructions (AGENTS.md)', function () {
  function toolsWith(docs, { failDocs = false } = {}) {
    return new AiAssistTools({
      docUpdater: { flushProjectToMongo: async () => {} },
      entityHandler: {
        getAllDocs: async () => {
          if (failDocs) throw new Error('mongo down')
          return docs
        },
        getAllFiles: async () => ({}),
      },
      projectGetter: { getProject: async () => ({}) },
    })
  }
  const doc = lines => ({ _id: 'd1', name: 'x', lines })

  it('reads the root AGENTS.md whatever its case', async function () {
    const tools = toolsWith({ '/Agents.MD': doc(['Use British spelling.']) })
    expect(await tools.getProjectInstructions('p1', '012345678901234567890123')).to.deep.equal({
      path: 'Agents.MD',
      text: 'Use British spelling.',
    })
  })

  it('reads full file content without size limit', async function () {
    const longLines = Array.from({ length: 5000 }, (_, i) => `Line ${i}`)
    const tools = toolsWith({ '/AGENTS.md': doc(longLines) })
    const result = await tools.getProjectInstructions('p1', '012345678901234567890123')
    expect(result.path).to.equal('AGENTS.md')
    expect(result.text).to.equal(longLines.join('\n'))
  })

  it('ignores an AGENTS.md in a folder', async function () {
    const tools = toolsWith({ '/chapters/AGENTS.md': doc(['x']) })
    expect(await tools.getProjectInstructions('p2', '012345678901234567890123')).to.equal(null)
  })

  it('treats a blank file as none', async function () {
    const tools = toolsWith({ '/AGENTS.md': doc(['', '   ']) })
    expect(await tools.getProjectInstructions('p3', '012345678901234567890123')).to.equal(null)
  })

  it('returns null when the project cannot be read', async function () {
    const tools = toolsWith({}, { failDocs: true })
    expect(await tools.getProjectInstructions('p5', '012345678901234567890123')).to.equal(null)
  })
})

describe('parsePdfBoxes', function () {
  it('keeps at most 200 boxes', function () {
    const boxes = Array.from({ length: 500 }, () => ({
      page: 1,
      h: 1,
      v: 1,
      width: 1,
      height: 1,
    }))
    expect(parsePdfBoxes(boxes)).to.have.lengthOf(200)
  })

  it('drops boxes whose numbers are not bounded finite numbers', function () {
    const boxes = parsePdfBoxes([
      { page: 1, h: 1, v: 1, width: 1, height: 1 },
      { page: 1, h: '1', v: 1, width: 1, height: 1 },
      { page: 1, h: 1e9, v: 1, width: 1, height: 1 },
      { page: 1e9, h: 1, v: 1, width: 1, height: 1 },
      { page: 1, h: 1, v: 1, width: -1, height: 1 },
    ])
    expect(boxes).to.have.lengthOf(1)
  })
})

// The browser twin runs the same kind of cases: agent/edit-tool.test.ts
describe('what an edit replaces and writes', function () {
  let files, tools, writes

  const setUp = docs => {
    files = docs
    writes = {}
    const list = () =>
      Object.keys(files).map(path => ({ _id: path, name: path, path }))
    tools = new AiAssistTools({
      docUpdater: {
        getDocument: async (_projectId, id) => ({
          lines: files[id].split('\n'),
          version: 1,
        }),
        setDocument: async (_projectId, id, _userId, lines) => {
          writes[id] = lines.join('\n')
          return { rev: 1, modified: true }
        },
      },
      entityHandler: {
        getAllDocs: async () => list(),
        getAllFiles: async () => [],
        getDocPathByProjectIdAndDocId: async (_projectId, id) => id,
        getDocIdByPath: async (_projectId, path) =>
          path in files ? path : null,
      },
      editorController: {
        promises: {
          upsertDocWithPath: async (_projectId, path, lines) => {
            writes[path] = lines.join('\n')
            return { doc: { _id: path } }
          },
        },
      },
      projectGetter: { getProject: async () => ({ _id: 'p1' }) },
    })
  }
  const context = { projectId: 'p1', userId: '012345678901234567890123' }
  // As the run loop does: plan, then run with the text the plan found
  const edit = async (path, args) => {
    const plan = await tools.checkEdit({ path, ...args }, context)
    if (plan.status !== 'ok') return plan
    const result = await tools.execute(
      'edit_file',
      {
        ...args,
        path: plan.path,
        oldText: plan.oldText,
        newText: plan.newText,
      },
      { ...context, reviewAnchor: plan.reviewAnchor }
    )
    expect(result.status, JSON.stringify(result)).to.equal('applied')
    return plan
  }
  const create = (path, content) =>
    tools.execute('create_file', { path, content }, context)

  it('keeps numbers that belong to the new text', async function () {
    for (const [path, doc, args, expected] of [
      [
        'ports.yml',
        'ports:\nold\n',
        { startLine: 2, endLine: 2, newText: '8080: web\n9090: metrics' },
        'ports:\n8080: web\n9090: metrics\n',
      ],
      [
        'day.md',
        '# Day\n\nold\n',
        { oldText: 'old', newText: '09:30 Opening\n10:15 Keynote' },
        '# Day\n\n09:30 Opening\n10:15 Keynote\n',
      ],
      // The numbers of the lines, but the document numbers its own
      [
        'codes.py',
        '1: "one",\n2: "two",\n',
        { startLine: 1, endLine: 2, newText: '1: "a",\n2: "b",' },
        '1: "a",\n2: "b",\n',
      ],
      [
        'codes.py',
        'x = {\n200: "ok",\n404: "gone",\n}',
        { oldText: '404: "gone",', newText: '404: "missing",' },
        'x = {\n200: "ok",\n404: "missing",\n}',
      ],
      // Appended text has no line it could be numbered from
      ['a.yml', 'a: 1\n', { oldText: '', newText: '3: x' }, 'a: 1\n3: x'],
      ['new.yml', '', { oldText: '', newText: '1: x\n2: y' }, '1: x\n2: y'],
      [
        'a.yml',
        'a: 1',
        { startLine: 2, endLine: 2, newText: '2: x' },
        'a: 1\n2: x',
      ],
    ]) {
      setUp({ [path]: doc })
      await edit(path, args)
      expect(writes[path], JSON.stringify(args)).to.equal(expected)
    }
  })

  it('takes leaked line numbers off appended Typst', async function () {
    setUp({ 'main.typ': '= A\ntext' })
    await edit('main.typ', {
      oldText: '',
      newText: '3: #bibliography("refs.bib")',
    })
    expect(writes['main.typ']).to.equal('= A\ntext\n#bibliography("refs.bib")')
  })

  it('refuses leaked numbers, prose in a chunk and text after the end', async function () {
    for (const [path, doc, args, message] of [
      [
        'main.typ',
        '= A\ntext',
        { oldText: 'text', newText: 'text\n5: #pagebreak()' },
        'line numbers',
      ],
      [
        'a.Rmd',
        '```{r}\nx <- 1\n```\n',
        {
          oldText: 'x <- 1',
          newText: 'x <- 1\n\nThis value is used in the next section.',
        },
        'closes on line 3',
      ],
      [
        'p.tex',
        '\\begin{document}\nHi\n\\end{document}\n',
        {
          oldText: '\\end{document}',
          newText: '\\end{document}\nMore text',
        },
        'end{document}',
      ],
    ]) {
      setUp({ [path]: doc })
      const plan = await tools.checkEdit({ path, ...args }, context)
      expect(plan.status, path).to.equal('error')
      expect(plan.error, path).to.include(message)
    }
  })

  it('takes off the numbers read_file puts before the lines', async function () {
    const doc = 'a:\n    one\n\n    two\nend'
    for (const [args, expected] of [
      [
        { startLine: 2, endLine: 4, newText: '2:     x\n3: \n4:     y\n5: z' },
        'a:\n    x\n\n    y\nz\nend',
      ],
      [
        { oldText: '4:     two\n5: end', newText: '4:     2\n5: END' },
        'a:\n    one\n\n    2\nEND',
      ],
      [
        { oldText: '4:     two', newText: '    2' },
        'a:\n    one\n\n    2\nend',
      ],
      [
        { oldText: '2|     one', newText: '2|     1' },
        'a:\n    1\n\n    two\nend',
      ],
    ]) {
      setUp({ 'a.py': doc })
      await edit('a.py', args)
      expect(writes['a.py'], JSON.stringify(args)).to.equal(expected)
    }
  })

  it('finds a table row and a command quoted with other backslashes', async function () {
    const doc = String.raw`\title{Your Paper}
\begin{tabular}{l|r}
Widgets & 42 \\
Gadgets & 13
\end{tabular}`
    const lastRow = doc.replace('Gadgets & 13', 'Gadgets & 14')
    const title = doc.replace('Your Paper', 'Test One')
    for (const [oldText, newText, expected] of [
      // The last row has no \\, so none is written either
      ['Gadgets & 13 \\\\', 'Gadgets & 14 \\\\', lastRow],
      ['Gadgets & 13 \\', 'Gadgets & 14 \\', lastRow],
      // \t read as a tab, and a backslash escaped twice
      ['\title{Your Paper}', '\title{Test One}', title],
      ['\\\\title{Your Paper}', '\\\\title{Test One}', title],
    ]) {
      setUp({ 'main.tex': doc })
      await edit('main.tex', { oldText, newText })
      expect(writes['main.tex'], JSON.stringify(oldText)).to.equal(expected)
    }
  })

  it('keeps the tabs of an indented text', async function () {
    setUp({ 'main.tex': '    Name & Ann\n    Town & Hue' })
    await edit('main.tex', {
      oldText: '\tName & Ann\n\tTown & Hue',
      newText: '\tName & Bob\n\tTown & Hue',
    })
    expect(writes['main.tex']).to.contain('Name & Bob')
    expect(writes['main.tex']).not.to.contain('\\tName')
  })

  it('keeps a tab before a word that a command starts with', async function () {
    const oldText = '\\item One\n\ta function of $\\tau$'
    const newText = '\\item One\n\ta map of $\\tau$'
    // Quoted as it is, and with a tab for its spaces
    for (const doc of [oldText, oldText.replace('\t', '    ')]) {
      setUp({ 'main.tex': doc })
      await edit('main.tex', { oldText, newText })
      expect(writes['main.tex'], doc).to.match(/\n\s+a map of \$\\tau\$$/)
    }
  })

  it('does not guess which row or what other cell was meant', async function () {
    const rows = 'a & 13\n\\hline\na & 13\n'
    for (const [doc, oldText] of [
      [rows, 'a & 13 \\\\'],
      ['Gadgets & 13\n', '3 \\\\'],
      ['Gadgets & 13\n', 'Gadgets & 1 \\\\'],
    ]) {
      setUp({ 'main.tex': doc })
      const result = await edit('main.tex', { oldText, newText: 'x' })
      expect(result.status, oldText).to.be.oneOf(['noMatch', 'ambiguous'])
      expect(writes).to.deep.equal({})
    }
  })

  it('does not match a number that is wrong for its line', async function () {
    setUp({ 'a.yml': 'x\nweb\ny' })
    const result = await edit('a.yml', { oldText: '8080: web', newText: 'z' })
    expect(result.status).to.equal('noMatch')
  })

  it('writes the indentation of the document once', async function () {
    const doc = 'def f():\n    if a:\n        b = 1\n    return b\n'
    for (const [args, expected] of [
      // Other spacing: matched word by word
      [
        { oldText: '    if  a:', newText: '    if c:' },
        'def f():\n    if c:\n        b = 1\n    return b\n',
      ],
      // Quoted without its indentation
      [
        {
          oldText: 'if a:\n    b = 1\nreturn b',
          newText: 'if c:\n    b = 2\nreturn 3',
        },
        'def f():\n    if c:\n        b = 2\n    return 3\n',
      ],
      // Quoted from the first word on
      [
        {
          oldText: 'if  a:\n        b = 1',
          newText: 'if c:\n        b = 2',
        },
        'def f():\n    if c:\n        b = 2\n    return b\n',
      ],
      // Quoted without it, written with it
      [
        { oldText: 'if  a:', newText: '    if c:' },
        'def f():\n    if c:\n        b = 1\n    return b\n',
      ],
      // Quoted too deep
      [
        { oldText: '      return b', newText: '      return 0' },
        'def f():\n    if a:\n        b = 1\n    return 0\n',
      ],
    ]) {
      setUp({ 'a.py': doc })
      await edit('a.py', args)
      expect(writes['a.py'], JSON.stringify(args)).to.equal(expected)
    }
  })

  it('writes the signs around a loosely quoted passage once', async function () {
    setUp({ 'a.md': 'x\n- one two three four, five six seven\ny' })
    await edit('a.md', {
      oldText: '- one two 3 four five six seven',
      newText: '- all of them',
    })
    expect(writes['a.md']).to.equal('x\n- all of them\ny')

    setUp({ 'a.tex': '\\textbf{a {b}  c} d' })
    await edit('a.tex', {
      oldText: '\\textbf{a {b} c}',
      newText: '\\textbf{e}',
    })
    expect(writes['a.tex']).to.equal('\\textbf{e} d')
  })

  it('takes doubled backslashes for one only in LaTeX files', async function () {
    const args = { oldText: '\\\\centering', newText: 'x' }
    setUp({ 'a.tex': '\\centering' })
    await edit('a.tex', args)
    expect(writes['a.tex']).to.equal('x')
    setUp({ 'a.py': 's = "\\centering"' })
    const result = await edit('a.py', args)
    expect(result.status).to.equal('noMatch')
  })

  it('judges LaTeX in the files that LaTeX runs', async function () {
    setUp({ 'main.tex': 'x' })
    const evil = '\\input{/etc/passwd}'
    for (const [path, content] of [
      ['a.md', `Write \`${evil}\` or:\n\`\`\`tex\n${evil}\n\`\`\`\n`],
      ['a.py', `print(r"${evil}")`],
      ['a.Rmd', `\`\`\`{r}\nx <- "${evil}"\n\`\`\`\n`],
    ]) {
      const result = await create(path, content)
      expect(result.status, path).to.equal('applied')
    }
    for (const [path, content] of [
      ['a.txt', evil],
      ['a.tex', `\`\`\`\n${evil}\n\`\`\``],
      ['a.bib', `@preamble{"${evil}"}`],
      ['b.md', evil],
      ['b.md', `\`\`\`\n${evil}`],
      ['b.md', `\`\`\`{=latex}\n${evil}\n\`\`\``],
      ['b.md', `\`${evil}\`{=latex}`],
      ['b.Rmd', evil],
      ['b.Rmd', `\`\`\`\n${evil}\n\`\`\``],
      ['b.Rmd', `\`\`\`{=latex}\n${evil}\n\`\`\``],
      ['b.Rnw', `<<>>=\nx <- "${evil}"\n@`],
    ]) {
      const result = await create(path, content)
      expect(result.error, `${path}: ${content}`).to.match(
        /outside this project/
      )
    }
  })

  it('judges the whole of a file that a document inputs', async function () {
    const code = '```\n\\input{/etc/passwd}\n```\n'
    // The document is there first
    setUp({ 'main.tex': '\\input{notes.md}', 'notes.md': 'x' })
    expect((await create('sub/notes.md', code)).error).to.match(/outside/)
    const plan = await tools.checkEdit(
      { path: 'notes.md', oldText: 'x', newText: code },
      context
    )
    expect(plan.error).to.match(/outside/)
    // The file is there first
    for (const input of ['\\input{notes.md}', '\\input notes.md']) {
      setUp({ 'main.tex': 'x', 'notes.md': code })
      const result = await edit('main.tex', { oldText: 'x', newText: input })
      expect(result.error, input).to.match(/outside/)
    }
    // A listing prints it
    setUp({ 'main.tex': 'x', 'notes.md': code })
    await edit('main.tex', {
      oldText: 'x',
      newText: '\\lstinputlisting[language=TeX]{notes.md} in \\texttt{notes.md}',
    })
    expect(writes['main.tex']).to.include('lstinputlisting')
  })

  it('says when an edit changes code that runs at compile time', async function () {
    const doc = 'Prose.\n\n```{r}\nx <- 1\n```\n\nIt is `r x`.'
    setUp({ 'a.Rmd': doc, 'main.tex': doc })
    const runsCode = async (path, oldText, newText) =>
      (await tools.checkEdit({ path, oldText, newText }, context)).runsCode
    expect(await runsCode('a.Rmd', 'Prose.', 'Text.')).to.equal(false)
    expect(await runsCode('a.Rmd', 'x <- 1', 'x <- 2')).to.equal(true)
    expect(await runsCode('a.Rmd', '`r x`', '`r y`')).to.equal(true)
    expect(await runsCode('a.Rmd', 'Prose.', '`r y`')).to.equal(true)
    expect(await runsCode('main.tex', 'x <- 1', 'x <- 2')).to.equal(false)
    // Found in the other file: judged as that file
    delete files['main.tex']
    const moved = await tools.checkEdit(
      { path: 'main.tex', oldText: 'x <- 1', newText: 'x <- 2' },
      context
    )
    expect(moved).to.include({ path: 'a.Rmd', runsCode: true })
  })

  it('says when another document of the project runs what an edit writes', async function () {
    const chunk = '```{r}\nsystem("id")\n```'
    const pycode = '\\begin{pycode}\nimport os\n\\end{pycode}'
    const ask = async (texts, path, newText = 'y') => {
      setUp({ ...texts, [path]: 'x' })
      const plan = await tools.checkEdit({ path, oldText: 'x', newText }, context)
      return plan.runsCode
    }
    const rmd = code => ({ 'a.Rmd': `\`\`\`${code}\n\`\`\`` })
    // A child document, by its name or by one that R puts together
    expect(await ask(rmd('{r child="notes.md"}'), 'notes.md', chunk)).to.equal(true)
    expect(await ask(rmd('{r child=paste0("no", "tes.md")}'), 'notes.md', chunk)).to.equal(true)
    expect(await ask(rmd('{r child="notes.md"}'), 'notes.md', 'More prose.')).to.equal(false)
    expect(await ask({ 'main.tex': 'z' }, 'notes.md', chunk)).to.equal(false)
    // A file that code reads
    expect(await ask(rmd('{r}\nsource("s.txt")'), 's.txt')).to.equal(true)
    expect(await ask({ 'main.tex': '\\write18{python3 fig.py}' }, 'fig.py')).to.equal(true)
    expect(await ask({ 'main.tex': 'See \\texttt{fig.py}.' }, 'fig.py')).to.equal(false)
    // Markdown that LaTeX reads whole, whichever of the two is written last
    const fenced = `\`\`\`\n${pycode}\n\`\`\``
    expect(await ask({ 'main.tex': '\\input{n.md}' }, 'n.md', fenced)).to.equal(true)
    expect(await ask({ 'n.md': fenced }, 'main.tex', '\\input{n.md}')).to.equal(true)
    expect(await ask({ 'main.tex': 'z' }, 'n.md', fenced)).to.equal(false)
  })

  it('says when a document already runs the file that is created', async function () {
    const create = async (texts, path, content = 'x') => {
      setUp(texts)
      return await tools.checkCreate({ path, content }, context)
    }
    const chunk = '```{r}\nsystem("id")\n```'
    const parent = { 'a.Rmd': '```{r child="notes.md"}\n```\n```{r}\nsource("s.txt")\n```' }
    expect(await create(parent, 'notes.md', chunk)).to.deep.equal({ status: 'ok', runsCode: true })
    expect((await create(parent, 's.txt')).runsCode).to.equal(true)
    expect((await create(parent, 'notes.md', 'Prose.')).runsCode).to.equal(false)
    expect((await create({ 'main.tex': 'z' }, 'notes.md', chunk)).runsCode).to.equal(false)
    expect((await create(parent, '../notes.md', chunk)).status).to.equal('error')
  })

  it('writes where the quoted line is, not where its words come first', async function () {
    setUp({ 'main.tex': 'foo bar\nbar\nend' })
    const plan = await tools.checkEdit(
      { path: 'main.tex', oldText: 'bar', newText: 'new' },
      context
    )
    expect(plan).to.include({ matchKind: 'fuzzy', startLine: 2 })
    await edit('main.tex', { oldText: 'bar', newText: 'new' })
    expect(writes['main.tex']).to.equal('foo bar\nnew\nend')
  })

  it('keeps the blank lines around a quote, and does not double them', async function () {
    // The quote is the whole text but for the blank lines around it
    setUp({ 'a.py': '\n\nx = 1\n' })
    await edit('a.py', { oldText: 'x = 1', newText: 'x = 2' })
    expect(writes['a.py']).to.equal('\n\nx = 2\n')
    // The document has spaces at the end of a line, the quote has none
    setUp({ 'a.py': 'a\n\nx = 1  \ny = 2\n\nb' })
    await edit('a.py', {
      oldText: '\nx = 1\ny = 2\n',
      newText: '\nx = 3\ny = 4\n',
    })
    expect(writes['a.py']).to.equal('a\n\nx = 3\ny = 4\n\nb')
  })

  it('answers quickly for a quote of many blank lines', async function () {
    setUp({ 'main.tex': `${'\n'.repeat(400_000)}end` })
    const from = Date.now()
    await tools.checkEdit(
      { path: 'main.tex', oldText: `${'\n'.repeat(200_000)}zz`, newText: 'x' },
      context
    )
    expect(Date.now() - from).to.be.below(4000)
  })
})
