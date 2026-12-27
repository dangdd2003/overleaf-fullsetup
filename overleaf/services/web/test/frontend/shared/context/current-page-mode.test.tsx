import { act, cleanup, renderHook } from '@testing-library/react'
import { expect } from 'chai'
import fetchMock from 'fetch-mock'
import sinon from 'sinon'
import { EditorProviders } from '../../helpers/editor-providers'
import { useDetachCompileContext } from '@/shared/context/detach-compile-context'
import { detachChannel } from '@/shared/context/detach-context'
import localStorage from '@/infrastructure/local-storage'

const PROJECT = 'project123'
const PAGE = 'page-0123456789abcdef.pdf'

type Body = { currentPages?: { from: number; to: number } } & Record<
  string,
  unknown
>

describe('Current page mode', function () {
  let clock: sinon.SinonFakeTimers
  let bodies: Body[]
  let builds: number
  // answers for the next page requests and full requests, when set
  let pageAnswers: Array<object | Promise<object>>
  let fullAnswers: Array<object | Promise<object>>
  let stops: string[]
  let stopAnswer: number

  const outputFile = (build: number, path: string) => ({
    path,
    type: 'pdf',
    build: `build-${build}`,
    url: `/project/${PROJECT}/build/build-${build}/output/${path}`,
  })

  const pageAnswer = (...pages: number[]) => ({
    status: 'success',
    currentPages: pages,
    outputFiles: pages.map(() => outputFile(builds, PAGE)),
  })

  const fullAnswer = () => ({
    status: 'success',
    outputFiles: [outputFile(++builds, 'output.pdf')],
  })

  // as body: fetch-mock would read "status" as the HTTP status
  const respond = async (answer: object | Promise<object>) => ({
    body: await answer,
  })

  beforeEach(function () {
    window.metaAttributesCache.set('ol-canUseCurrentPageCompile', true)
    bodies = []
    builds = 0
    pageAnswers = []
    fullAnswers = []
    stops = []
    stopAnswer = 200
    // Node's AbortSignal.any does not take the signals of the test DOM
    sinon.stub(AbortSignal, 'any').callsFake(signals => signals[0])
    clock = sinon.useFakeTimers({
      now: 1_000_000, // an edit at time 0 would count as none
      toFake: ['setTimeout', 'clearTimeout', 'Date'],
    })
    // jsdom's window has timers of its own
    sinon.replace(window, 'setTimeout', ((handler: () => void, ms: number) =>
      setTimeout(handler, ms)) as any)
    sinon.replace(window, 'clearTimeout', ((timer: any) =>
      clearTimeout(timer)) as any)
    fetchMock.post(
      'express:/project/:id/compile',
      ({ options }: any) => {
        const body: Body = JSON.parse(options.body as string)
        bodies.push(body)
        if (body.currentPages) {
          const { from, to } = body.currentPages
          const pages = from === to ? [to] : [from, to]
          return respond(pageAnswers.shift() ?? pageAnswer(...pages))
        }
        return respond(fullAnswers.shift() ?? fullAnswer())
      }
    )
    fetchMock.post('express:/project/:id/compile/stop', ({ url }: any) => {
      stops.push(url)
      return stopAnswer
    })
    fetchMock.delete('express:/project/:id/output', 204)
    fetchMock.get('express:/project/:id/output/cached/*', 404)
  })

  afterEach(function () {
    cleanup()
    clock.restore()
    sinon.restore()
    fetchMock.removeRoutes().clearHistory()
    window.metaAttributesCache.clear()
    localStorage.clear()
  })

  async function tick(ms = 0) {
    await act(async () => {
      clock.tick(ms)
    })
    // let the request and response promises settle
    for (let i = 0; i < 5; i++) {
      await act(async () => {
        await new Promise(resolve => setImmediate(resolve))
        clock.tick(0)
      })
    }
  }

  async function render({ mode = true, autoCompile = true } = {}) {
    if (mode) localStorage.setItem(`current_page_mode:${PROJECT}`, true)
    if (autoCompile) {
      localStorage.setItem(`autocompile_enabled:${PROJECT}`, true)
    }
    const { result } = renderHook(() => useDetachCompileContext(), {
      wrapper: EditorProviders,
    })
    await tick()
    expect(bodies).to.have.length(1) // compile on load
    return result
  }

  type Context = Awaited<ReturnType<typeof render>>

  async function show(context: Context, from: number, to = from) {
    act(() => context.current.setVisiblePages({ from, to }))
    await tick()
  }

  async function edit(ms = 0) {
    act(() => {
      window.dispatchEvent(new CustomEvent('doc:changed'))
    })
    await tick(ms)
  }

  async function run(action: () => unknown) {
    act(() => {
      action()
    })
    await tick()
  }

  function deferred() {
    let resolve: (value: object) => void = () => {}
    const promise = new Promise<object>(r => (resolve = r))
    return { promise, resolve }
  }

  const requestedPages = () => bodies.slice(1).map(body => body.currentPages)

  it('is off without access, whatever was saved', async function () {
    window.metaAttributesCache.set('ol-canUseCurrentPageCompile', false)
    const context = await render()
    await show(context, 2)

    expect(context.current.currentPageMode).to.equal(false)
    expect(context.current.visiblePages).to.equal(null)

    await edit(500)
    expect(bodies).to.have.length(1)
    await tick(2000)
    await tick(20000)
    expect(requestedPages()).to.deep.equal([undefined])
    expect(Object.keys(bodies[1])).to.have.members(Object.keys(bodies[0]))
  })

  for (const [compiler, imageName, available] of [
    ['pdflatex', 'texlive-full:2022.1', true],
    ['xelatex', 'texlive-full:2026-r', true],
    ['lualatex', 'texlive-slim:2026', true],
    ['pdflatex', 'texlive-full:latest', true],
    ['pdflatex', undefined, true],
    ['latex', 'texlive-full:2026', false],
    ['phitex', 'texlive-full:2026-phitex', false],
    ['pdflatex', 'texlive-full:2021.1', false],
    ['pdflatex', 'texlive-full:2019-r', false],
  ] as const) {
    it(`${available ? 'has' : 'does not have'} the mode with ${compiler} on ${imageName}`, async function () {
      window.metaAttributesCache.set('ol-safeCompilers', ['phitex'])
      localStorage.setItem(`current_page_mode:${PROJECT}`, true)
      const project = { compiler, imageName }
      const { result } = renderHook(() => useDetachCompileContext(), {
        wrapper: ({ children }) => (
          <EditorProviders {...project}>{children}</EditorProviders>
        ),
      })
      await tick()

      expect(result.current.currentPageCompileAvailable).to.equal(available)
      expect(result.current.currentPageMode).to.equal(available)
      expect(bodies[0].currentPageMode).to.equal(available || undefined)
    })
  }

  it('does not send or keep wholeDocument with the mode off', async function () {
    const context = await render({ mode: false })
    await run(() => context.current.startCompile({ wholeDocument: true }))

    expect(bodies[1]).not.to.have.property('wholeDocument')
    expect(bodies[1]).not.to.have.property('currentPages')
    expect(context.current.lastCompileOptions).not.to.have.property(
      'wholeDocument'
    )
  })

  it('compiles the visible pages 0.5 s after an edit, then the whole document 10 s after it', async function () {
    const context = await render()
    await show(context, 1, 2)
    const { pdfFile, logEntries, fileList } = context.current

    await edit(499)
    expect(bodies).to.have.length(1)
    await tick(1)

    expect(requestedPages()).to.deep.equal([{ from: 1, to: 2 }])
    expect(context.current.compiledPages?.pages.map(p => p.page)).to.deep.equal([
      1, 2,
    ])
    expect(context.current.compiledPages?.pages[0].url).to.contain(PAGE)
    expect(context.current.compiling).to.equal(false)
    expect(context.current.pdfFile).to.equal(pdfFile)
    expect(context.current.logEntries).to.equal(logEntries)
    expect(context.current.fileList).to.equal(fileList)

    await tick(9500)
    expect(requestedPages()).to.deep.equal([{ from: 1, to: 2 }, undefined])
    expect(context.current.compiledPages).to.equal(undefined)
    expect(context.current.pdfUrl).to.contain('build-2')
  })

  it('compiles the pages on the button, or the whole document when asked', async function () {
    const context = await render({ autoCompile: false })
    await show(context, 3)

    await run(() => context.current.startCompile())
    await run(() => context.current.startCompile({ wholeDocument: true }))

    expect(requestedPages()).to.deep.equal([{ from: 3, to: 3 }, undefined])
  })

  it('shows the button as compiling while a manual page compile runs', async function () {
    const context = await render({ autoCompile: false })
    await show(context, 1)
    const answer = deferred()
    pageAnswers.push(answer.promise)

    await run(() => context.current.startCompile())
    expect(context.current.compiling).to.equal(true)

    answer.resolve(pageAnswer(1))
    await tick()
    expect(context.current.compiling).to.equal(false)
  })

  it('compiles a stale page on scroll, once', async function () {
    const context = await render({ autoCompile: false })
    await show(context, 1)
    await edit()
    await tick(500)
    expect(requestedPages()).to.deep.equal([{ from: 1, to: 1 }])

    await show(context, 4)
    await tick(500)
    await show(context, 1)
    await tick(500)

    expect(requestedPages()).to.deep.equal([
      { from: 1, to: 1 },
      { from: 4, to: 4 },
    ])
  })

  it('needs no request on scroll after the background run', async function () {
    const context = await render()
    await show(context, 1)
    await edit(500)
    await tick(10000)
    const count = bodies.length

    await show(context, 7)
    await tick(2000)

    expect(bodies).to.have.length(count)
  })

  it('compiles the whole document at once when the page is unavailable, and says why', async function () {
    const context = await render()
    await show(context, 1)
    pageAnswers.push({
      status: 'page-unavailable',
      currentPageCompileReason: 'compiler',
    })
    fullAnswers.push({ ...fullAnswer(), currentPageCompileReason: 'compiler' })

    await edit(500)

    expect(requestedPages()).to.deep.equal([{ from: 1, to: 1 }, undefined])
    expect(context.current.logEntries?.all[0]).to.include({ level: 'info' })
    expect(context.current.error).to.equal(undefined)

    // no more page requests while the server says it cannot make them, and the
    // usual debounce
    await edit(2499)
    expect(bodies).to.have.length(3)
    await tick(1)
    expect(requestedPages().at(-1)).to.equal(undefined)
  })

  it('does nothing when a page request is superseded', async function () {
    const context = await render()
    await show(context, 1)
    pageAnswers.push({ status: 'page-superseded' })

    await edit(500)

    expect(bodies).to.have.length(2)
    expect(context.current.compiledPages).to.equal(undefined)
    expect(context.current.error).to.equal(undefined)
  })

  it('does not let an old answer replace a newer one', async function () {
    const context = await render()
    await show(context, 1)
    const first = deferred()
    pageAnswers.push(first.promise)

    await edit(500)
    await edit(500)
    expect(requestedPages()).to.have.length(2)
    const newest = context.current.compiledPages
    expect(newest).not.to.equal(undefined)

    first.resolve(pageAnswer(1))
    await tick()

    expect(context.current.compiledPages).to.equal(newest)
  })

  describe('when a page file cannot be loaded', function () {
    async function compilePage(context: Context) {
      await edit()
      await run(() => context.current.startCompile())
      return context.current.compiledPages!.id
    }

    it('compiles the whole document once, and no page by itself', async function () {
      const context = await render({ autoCompile: false })
      await show(context, 1)
      const id = await compilePage(context)

      await run(() => context.current.pagesFailed(id))
      await run(() => context.current.pagesFailed(id))
      await show(context, 4)
      await tick(20000)

      expect(requestedPages()).to.deep.equal([{ from: 1, to: 1 }, undefined])
      expect(context.current.compiledPages).to.equal(undefined)
    })

    it('does not scroll into more page requests when that compile fails', async function () {
      const context = await render({ autoCompile: false })
      await show(context, 1)
      const id = await compilePage(context)
      fullAnswers.push({ status: 'failure', outputFiles: [] })

      await run(() => context.current.pagesFailed(id))
      await show(context, 4)
      await tick(20000)

      expect(requestedPages()).to.deep.equal([{ from: 1, to: 1 }, undefined])
    })

    it('ignores an answer that a newer one replaced', async function () {
      const context = await render({ autoCompile: false })
      await show(context, 1)
      const old = await compilePage(context)
      await compilePage(context)

      await run(() => context.current.pagesFailed(old))

      expect(bodies).to.have.length(3)
      expect(context.current.compiledPages).not.to.equal(undefined)
    })

    it('still compiles after a compile that was already running', async function () {
      const context = await render({ autoCompile: false })
      await show(context, 1)
      const older = deferred()
      fullAnswers.push(older.promise)
      await run(() => context.current.startCompile({ wholeDocument: true }))
      const id = await compilePage(context)

      await run(() => context.current.pagesFailed(id))
      expect(requestedPages()).to.deep.equal([undefined, { from: 1, to: 1 }])

      older.resolve(fullAnswer())
      await tick()

      expect(requestedPages()).to.deep.equal([
        undefined,
        { from: 1, to: 1 },
        undefined,
      ])
    })
  })

  it('finishes the whole document before a download', async function () {
    const context = await render({ autoCompile: false })
    await show(context, 1)

    let url: string | undefined
    await act(async () => {
      url = await context.current.wholeDocumentReady()
    })
    expect(url).to.contain('build-1')
    expect(bodies).to.have.length(1)

    await edit()
    await tick(500)
    let ready: Promise<string | undefined> | undefined
    await run(() => (ready = context.current.wholeDocumentReady()))

    expect(await ready).to.contain('build-2')
    expect(requestedPages()).to.deep.equal([{ from: 1, to: 1 }, undefined])
  })

  it('gives no download URL when the whole document fails', async function () {
    const context = await render({ autoCompile: false })
    await edit()
    fullAnswers.push({ status: 'failure', outputFiles: [] })
    let ready: Promise<string | undefined> | undefined
    await run(() => (ready = context.current.wholeDocumentReady()))

    expect(await ready).to.equal(undefined)
  })

  it('drops pages and answers on stop', async function () {
    const context = await render()
    await show(context, 1)
    const answer = deferred()
    pageAnswers.push(answer.promise)
    await edit(500)

    await run(() => context.current.stopCompile())
    answer.resolve(pageAnswer(1))
    await tick(20000)

    expect(context.current.compiledPages).to.equal(undefined)
    expect(bodies).to.have.length(2)
  })

  it('starts with the whole document after a recompile from scratch', async function () {
    const context = await render({ autoCompile: false })
    await show(context, 1)
    await edit()
    await tick(500)

    await run(() => context.current.recompileFromScratch())

    expect(context.current.compiledPages).to.equal(undefined)
    expect(requestedPages()).to.deep.equal([{ from: 1, to: 1 }, undefined])
  })

  it('cannot be combined with Fast [draft]', async function () {
    const context = await render()

    act(() => context.current.setDraft(true))
    expect(context.current.currentPageMode).to.equal(false)
    expect(context.current.draft).to.equal(true)

    act(() => context.current.setCurrentPageMode(true))
    expect(context.current.currentPageMode).to.equal(true)
    expect(context.current.draft).to.equal(false)
  })

  it('marks every request of the mode with currentPageMode', async function () {
    const context = await render()
    await show(context, 1)
    await edit(500)
    await tick(10000)

    expect(bodies).to.have.length(3)
    for (const body of bodies) {
      expect(body.currentPageMode).to.equal(true)
    }
  })

  it('sends exactly the usual body in Whole document mode', async function () {
    const context = await render({ mode: false })
    await run(() => context.current.startCompile())

    const { editorId, ...body } = bodies[1]
    expect(editorId).to.be.a('string')
    expect(body).to.deep.equal({
      rootDoc_id: '_root_doc_id',
      rootResourcePath: 'main.tex',
      draft: false,
      png2pdf: false,
      check: 'silent',
      incrementalCompilesEnabled: true,
      stopOnFirstError: false,
    })
  })

  describe('a project that compiles with PhiTeX', function () {
    async function renderPhitex() {
      localStorage.setItem(`autocompile_enabled:${PROJECT}`, true)
      const { result } = renderHook(() => useDetachCompileContext(), {
        wrapper: ({ children }) => (
          <EditorProviders compiler="phitex">{children}</EditorProviders>
        ),
      })
      await tick()
      expect(bodies).to.have.length(1)
      return result
    }

    it('has no Current page mode, whatever was saved', async function () {
      window.metaAttributesCache.set('ol-safeCompilers', ['phitex'])
      localStorage.setItem(`current_page_mode:${PROJECT}`, true)
      const context = await renderPhitex()
      expect(context.current.currentPageCompileAvailable).to.be.false
      expect(context.current.currentPageMode).to.be.false

      await show(context, 1)
      await edit(250)
      await tick(10_000) // the time of the whole run in the mode
      expect(bodies).to.have.length(2)
      for (const body of bodies) {
        expect(body).not.to.have.any.keys('currentPageMode', 'currentPages')
      }
    })

    it('has Current page mode when PhiTeX is turned off', async function () {
      window.metaAttributesCache.set('ol-defaultLatexCompiler', 'pdflatex')
      localStorage.setItem(`current_page_mode:${PROJECT}`, true)
      const context = await renderPhitex()
      expect(context.current.currentPageCompileAvailable).to.be.true
      expect(context.current.currentPageMode).to.be.true
    })

    it('compiles soon after an edit, and tries again when too recent', async function () {
      window.metaAttributesCache.set('ol-safeCompilers', ['phitex'])
      await renderPhitex()
      fullAnswers.push({ status: 'too-recently-compiled', outputFiles: [] })
      await edit(249)
      expect(bodies).to.have.length(1)
      await tick(1)
      expect(bodies).to.have.length(2)
      await tick(1000)
      expect(bodies).to.have.length(3)
    })

    it('compiles an edit whose time comes just as a run ends', async function () {
      window.metaAttributesCache.set('ol-safeCompilers', ['phitex'])
      await renderPhitex()
      const answer = deferred()
      fullAnswers.push(answer.promise)
      await edit(250)
      await edit(249)
      expect(bodies).to.have.length(2)

      // React renders at the end of act, so after both
      await act(async () => {
        answer.resolve(fullAnswer())
        for (let i = 0; i < 5; i++) {
          await new Promise(resolve => setImmediate(resolve))
        }
        clock.tick(1)
      })
      await tick()

      expect(bodies).to.have.length(3)
    })

    it('waits as usual when PhiTeX is turned off', async function () {
      await renderPhitex()
      await edit(2499)
      expect(bodies).to.have.length(1)
      await tick(1)
      expect(bodies).to.have.length(2)
    })
  })

  describe('a whole run that was refused or replaced', function () {
    const tooRecent = { status: 'too-recently-compiled', outputFiles: [] }
    const superseded = { status: 'page-superseded', outputFiles: [] }
    const wholeRun = (context: Context) =>
      run(() => context.current.startCompile({ wholeDocument: true }))

    it('is tried once more after 1 s when too recent', async function () {
      const context = await render({ autoCompile: false })
      fullAnswers.push(tooRecent)
      await edit()

      await wholeRun(context)
      expect(bodies).to.have.length(2)
      await tick(1000)

      expect(bodies).to.have.length(3)
      expect(context.current.error).to.equal(undefined)
      expect(context.current.pdfUrl).to.contain('build-2')
    })

    it('does not cover the edit when refused twice', async function () {
      const context = await render({ autoCompile: false })
      await show(context, 1)
      await edit()
      fullAnswers.push(tooRecent, tooRecent)
      await wholeRun(context)
      await tick(1000)

      expect(context.current.error).to.not.equal(undefined)
      // the page is still stale
      await show(context, 2)
      await tick(500)
      expect(requestedPages().at(-1)).to.deep.equal({ from: 2, to: 2 })
    })

    it('is not tried again after stop', async function () {
      const context = await render({ autoCompile: false })
      fullAnswers.push(tooRecent)
      await wholeRun(context)
      await run(() => context.current.stopCompile())
      await tick(5000)

      expect(bodies).to.have.length(2)
    })

    it('is tried again for a download', async function () {
      const context = await render({ autoCompile: false })
      await edit()
      fullAnswers.push(superseded, superseded)
      let ready: Promise<string | undefined> | undefined
      await run(() => (ready = context.current.wholeDocumentReady()))
      await tick()

      expect(await ready).to.contain('build-2')
      expect(bodies).to.have.length(4)
    })

    it('gives the last PDF when a download is replaced again and again', async function () {
      const context = await render({ autoCompile: false })
      await edit()
      fullAnswers.push(superseded, superseded, superseded, superseded)
      let ready: Promise<string | undefined> | undefined
      await run(() => (ready = context.current.wholeDocumentReady()))
      await tick()

      expect(await ready).to.contain('build-1')
      expect(bodies).to.have.length(5)
    })

    it('sends no automatic page request while a replaced download is retried', async function () {
      const context = await render()
      await show(context, 1)
      await edit()
      const second = deferred()
      fullAnswers.push(superseded, second.promise)
      await run(() => context.current.wholeDocumentReady())
      await edit(500)

      expect(requestedPages()).to.deep.equal([undefined, undefined])
      second.resolve(fullAnswer())
      await tick()
    })

    it('arms the 10 s run again', async function () {
      const context = await render({ autoCompile: false })
      await edit()
      fullAnswers.push(superseded)
      await tick(10000)
      expect(bodies).to.have.length(2)
      await tick(10000)

      expect(bodies).to.have.length(3)
      expect(context.current.pdfUrl).to.contain('build-2')
    })
  })

  describe('when page requests cannot be served', function () {
    const unavailable = { status: 'page-unavailable' }

    async function editAfter(answer?: object) {
      if (answer) pageAnswers.push(answer)
      await edit(500)
    }

    async function renderWithPage() {
      const context = await render()
      await show(context, 1)
      return context
    }

    it('asks for the next page at once after one, such as a preamble edit', async function () {
      await renderWithPage()
      await editAfter(unavailable)
      expect(requestedPages()).to.deep.equal([{ from: 1, to: 1 }, undefined])

      await editAfter()

      expect(requestedPages().at(-1)).to.deep.equal({ from: 1, to: 1 })
    })

    it('pauses after two in a row, keeping the usual pace of whole runs', async function () {
      await renderWithPage()
      await editAfter(unavailable)
      await editAfter(unavailable)
      expect(bodies).to.have.length(5)

      await edit(2499)
      expect(bodies).to.have.length(5)
      await tick(1)
      expect(requestedPages().at(-1)).to.equal(undefined)

      // pages are tried again later
      await tick(60_000)
      await editAfter()
      expect(requestedPages().at(-1)).to.deep.equal({ from: 1, to: 1 })
    })

    it('does not pause when a page was made between them', async function () {
      await renderWithPage()
      await editAfter(unavailable)
      await editAfter()
      await editAfter(unavailable)

      await editAfter()

      expect(requestedPages().at(-1)).to.deep.equal({ from: 1, to: 1 })
    })
  })

  describe('when the mode is switched off', function () {
    async function switchMode(context: Context, on: boolean) {
      await run(() => context.current.setCurrentPageMode(on))
    }

    it('closes the container once, without touching the editor state', async function () {
      const context = await render()
      const { logEntries, showLogs } = context.current
      stopAnswer = 500

      await switchMode(context, false)

      expect(stops).to.have.length(1)
      expect(context.current.error).to.equal(undefined)
      expect(context.current.compiling).to.equal(false)
      expect(context.current.showLogs).to.equal(showLogs)
      expect(context.current.logEntries).to.equal(logEntries)
      expect(bodies).to.have.length(1)

      // nothing left to close
      await switchMode(context, true)
      await switchMode(context, false)
      expect(stops).to.have.length(1)
    })

    it('closes it for Fast [draft] too', async function () {
      const context = await render()
      await run(() => context.current.setDraft(true))
      expect(stops).to.have.length(1)
    })

    it('sends the server id it got', async function () {
      fullAnswers.push({ ...fullAnswer(), clsiServerId: 'server-1' })
      const context = await render()
      await switchMode(context, false)
      expect(stops[0]).to.contain('clsiserverid=server-1')
    })

    it('waits for a running compile first', async function () {
      const context = await render()
      const answer = deferred()
      fullAnswers.push(answer.promise)
      await run(() => context.current.startCompile({ wholeDocument: true }))

      await switchMode(context, false)
      expect(stops).to.have.length(0)

      answer.resolve(fullAnswer())
      await tick()
      expect(stops).to.have.length(1)
      expect(context.current.error).to.equal(undefined)
    })

    it('does not close it when switched on again meanwhile', async function () {
      const context = await render()
      const answer = deferred()
      fullAnswers.push(answer.promise)
      await run(() => context.current.startCompile({ wholeDocument: true }))

      await switchMode(context, false)
      await switchMode(context, true)
      answer.resolve(fullAnswer())
      await tick()

      expect(stops).to.have.length(0)
    })

    it('makes no call when the page loads with the mode off, or without access', async function () {
      window.metaAttributesCache.set('ol-canUseCurrentPageCompile', false)
      const context = await render()
      await switchMode(context, false)
      await run(() => context.current.setDraft(true))
      expect(stops).to.have.length(0)
    })

    it('makes no call when no Current page compile was made', async function () {
      const context = await render({ mode: false })
      await switchMode(context, true)
      await switchMode(context, false)
      expect(stops).to.have.length(0)
    })

    it('cancels pending page requests and the 10 s run', async function () {
      const context = await render({ autoCompile: false })
      await show(context, 1)
      await edit()

      await switchMode(context, false)
      await tick(20000)

      expect(bodies).to.have.length(1)
    })

    it('compiles the whole document when the pages shown are newer than the PDF', async function () {
      const context = await render({ autoCompile: false })
      await show(context, 1)
      await edit()
      await run(() => context.current.startCompile())

      await switchMode(context, false)

      expect(stops).to.have.length(1)
      expect(requestedPages()).to.deep.equal([{ from: 1, to: 1 }, undefined])
      expect(bodies[2]).not.to.have.property('currentPageMode')
      expect(context.current.compiledPages).to.equal(undefined)
    })

    it('starts with a whole-document run when switched on again', async function () {
      const context = await render({ autoCompile: false })
      await show(context, 1)
      await switchMode(context, false)
      await switchMode(context, true)

      await run(() => context.current.startCompile())
      await run(() => context.current.startCompile())

      expect(requestedPages()).to.deep.equal([undefined, { from: 1, to: 1 }])
      expect(bodies[1].currentPageMode).to.equal(true)
    })
  })

  describe('with the PDF detached', function () {
    let post: sinon.SinonSpy
    let listeners: Array<(event: { data: unknown }) => void>

    function setRole(role: 'detacher' | 'detached') {
      window.metaAttributesCache.set('ol-detachRole', role)
      post = sinon.spy(detachChannel!, 'postMessage')
      listeners = []
      sinon
        .stub(detachChannel!, 'addEventListener')
        .callsFake((_: string, listener: any) => listeners.push(listener))
    }

    async function receive(role: string, event: string, data: object) {
      await run(() => {
        for (const listener of listeners) {
          listener({ data: { role, event, data } })
        }
      })
    }

    const sent = (event: string) =>
      post
        .getCalls()
        .map(call => call.args[0])
        .filter(message => message.event === event)

    it('takes pages, failures and download requests from the PDF tab', async function () {
      setRole('detacher')
      const context = await render({ autoCompile: false })

      await receive('detached', 'action-setVisiblePages', {
        args: [{ from: 2, to: 3 }],
      })
      await edit()
      await receive('detached', 'action-startCompile', { args: [] })
      expect(requestedPages()).to.deep.equal([{ from: 2, to: 3 }])
      const { compiledPages } = context.current
      expect(sent('state-compiledPages').at(-1).data.value).to.equal(
        compiledPages
      )

      await receive('detached', 'action-pagesFailed', {
        args: [compiledPages!.id],
      })
      expect(requestedPages()).to.deep.equal([{ from: 2, to: 3 }, undefined])

      await receive('detached', 'action-wholeDocumentReady', { args: ['abc'] })
      const reply = sent('state-wholeDocumentReply').at(-1).data.value
      expect(reply.id).to.equal('abc')
      expect(reply.url).to.contain('output.pdf')
    })

    it('asks the editor tab for the whole document', async function () {
      setRole('detached')
      const { result } = renderHook(() => useDetachCompileContext(), {
        wrapper: EditorProviders,
      })
      await tick()

      let resolved = false
      await run(() =>
        result.current.wholeDocumentReady().then(() => (resolved = true))
      )
      const [request] = sent('action-wholeDocumentReady')
      await receive('detacher', 'state-wholeDocumentReply', {
        value: { id: request.data.args[0] },
      })

      expect(resolved).to.equal(true)
    })
  })
})
