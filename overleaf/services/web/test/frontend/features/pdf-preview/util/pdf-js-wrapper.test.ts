import path from 'path'
import { expect } from 'chai'
import sinon from 'sinon'

// pdf.js needs a real browser (workers, canvas, import.meta), so the modules the
// wrapper imports are replaced while it loads. Drawing is not covered here.
const util = path.resolve(
  __dirname,
  '../../../../../frontend/js/features/pdf-preview/util'
)

const loadingTask = () => {
  const task = { destroy: sinon.stub().resolves() } as any
  task.promise = Promise.resolve({
    loadingTask: task,
    getPage: async () => ({ rotate: 0, getViewport: () => ({}) }),
  })
  return task
}

describe('PDFJSWrapper page replacement', function () {
  let PDFJSWrapper: any
  let wrapper: any
  let tasks: any[]
  let views: any[]
  let originalFetch: typeof fetch

  before(function () {
    class Fake {
      on() {}
      setViewer() {}
    }
    const fakes: Record<string, any> = {
      [require.resolve(path.join(util, 'pdf-js'))]: {
        PDFJS: {
          PDFWorker: { fromPort: () => ({}) },
          GlobalWorkerOptions: {},
          PixelsPerInch: { PDF_TO_CSS_UNITS: 1 },
          AnnotationMode: {},
          AnnotationEditorType: {},
          setLayerDimensions: () => {},
        },
        loadPdfDocumentFromUrl: () => {
          const task = loadingTask()
          tasks.push(task)
          return task
        },
      },
      [require.resolve(path.join(util, 'pdf-caching-transport'))]: {
        generatePdfCachingTransportFactory: () => {},
      },
      [require.resolve('pdfjs-dist/web/pdf_viewer.mjs')]: {
        PDFViewer: Fake,
        EventBus: Fake,
        PDFLinkService: Fake,
        LinkTarget: {},
      },
      [require.resolve('pdfjs-dist/web/pdf_viewer.css')]: {},
    }
    const wrapperPath = require.resolve(path.join(util, 'pdf-js-wrapper'))
    const saved = Object.keys(fakes).map(id => [id, require.cache[id]] as const)
    for (const [id, exports] of Object.entries(fakes)) {
      require.cache[id] = { id, filename: id, loaded: true, exports } as any
    }
    delete require.cache[wrapperPath]
    PDFJSWrapper = require(wrapperPath).default
    delete require.cache[wrapperPath]
    for (const [id, cached] of saved) {
      if (cached) require.cache[id] = cached
      else delete require.cache[id]
    }
  })

  beforeEach(function () {
    tasks = []
    originalFetch = global.fetch
    global.fetch = sinon.stub().resolves({
      ok: true,
      arrayBuffer: async () => new ArrayBuffer(1),
    }) as any
    views = [0, 1, 2].map(() => ({
      div: document.createElement('div'),
      scale: 1,
      rotation: 0,
      reset: sinon.stub(),
    }))
    wrapper = new PDFJSWrapper(document.createElement('div'))
    Object.assign(wrapper.viewer, {
      container: document.createElement('div'),
      pagesCount: views.length,
      firstPagePromise: Promise.resolve(),
      getPageView: (index: number) => views[index],
      update: sinon.stub(),
      _getVisiblePages: () => ({ first: undefined }),
    })
  })

  afterEach(function () {
    global.fetch = originalFetch
  })

  const replace = (...pages: number[]) =>
    wrapper.replacePages(
      pages.map(page => ({ page, url: `/page-${page}.pdf` })),
      new AbortController().signal
    )

  it('replaces the pages that exist, keeping their canvas', async function () {
    await replace(0, 2, 4)

    expect(global.fetch).to.have.been.calledOnceWith('/page-2.pdf')
    expect(views[1].reset).to.have.been.calledOnceWith({
      keepCanvasWrapper: true,
    })
    expect(views[0].reset).not.to.have.been.called
    expect(wrapper.viewer.update).to.have.been.calledOnce
  })

  it('destroys a page document once a newer one replaces it', async function () {
    await replace(1)
    expect(tasks[0].destroy).not.to.have.been.called

    await replace(1)
    expect(tasks[0].destroy).to.have.been.calledOnce
    expect(tasks[1].destroy).not.to.have.been.called

    wrapper.destroyPageDocuments()
    expect(tasks[1].destroy).to.have.been.calledOnce
  })

  it('does not let an older answer replace a newer one', async function () {
    let finishOld = () => {}
    ;(global.fetch as sinon.SinonStub).onFirstCall().returns(
      new Promise(resolve => {
        finishOld = () =>
          resolve({ ok: true, arrayBuffer: async () => new ArrayBuffer(1) })
      })
    )
    const older = replace(1, 2)
    // let the older request reach its download
    await new Promise(resolve => setTimeout(resolve))
    await replace(1)
    finishOld()
    await older

    expect(views[0].reset).to.have.been.calledOnce
    expect(views[1].reset).to.have.been.calledOnce
    expect(tasks.filter(task => task.destroy.called)).to.have.length(1)
  })

  it('drops pages that are older than a newly loaded document', async function () {
    const swap = replace(1)
    wrapper.documentCount++
    await swap

    expect(global.fetch).not.to.have.been.called
    expect(views[0].reset).not.to.have.been.called
  })

  it('reports a failed download but still swaps the others', async function () {
    ;(global.fetch as sinon.SinonStub)
      .onFirstCall()
      .resolves({ ok: false, status: 404 })

    let error: Error | undefined
    await replace(1, 2).catch((e: Error) => (error = e))

    expect(error?.message).to.contain('404')
    expect(views[0].reset).not.to.have.been.called
    expect(views[1].reset).to.have.been.calledOnce
  })

  it('has no visible pages while the viewer is hidden', function () {
    // jsdom has no layout, so the container never has an offsetParent
    expect(wrapper.visiblePages).to.equal(null)
  })
})
