import { captureException } from '@/infrastructure/error-reporter'
import { generatePdfCachingTransportFactory } from './pdf-caching-transport'
import { PDFJS, loadPdfDocumentFromUrl, imageResourcesPath } from './pdf-js'
import {
  PDFViewer,
  EventBus,
  PDFLinkService,
  LinkTarget,
} from 'pdfjs-dist/web/pdf_viewer.mjs'
import 'pdfjs-dist/web/pdf_viewer.css'
import browser from '@/features/source-editor/extensions/browser'
import { PDFFile } from '@ol-types/compile'
import { debugConsole } from '@/utils/debugging'
import type { PDFDocumentProxy } from 'pdfjs-dist/types/src/display/api'

const DEFAULT_RANGE_CHUNK_SIZE = 128 * 1024 // 128K chunks

export default class PDFJSWrapper {
  public readonly viewer: PDFViewer
  public readonly eventBus: EventBus
  private readonly linkService: PDFLinkService
  private readonly pdfCachingTransportFactory: any
  private url?: string
  // pages swapped in by replacePages, each one from its own one-page document
  private readonly pageDocuments = new Map<number, PDFDocumentProxy>()
  private readonly latestSwaps = new Map<number, number>()
  private swapCount = 0
  private documentCount = 0
  private documentSet?: Promise<void>

  // eslint-disable-next-line no-useless-constructor
  constructor(public container: HTMLDivElement) {
    // create the event bus
    this.eventBus = new EventBus()

    // create the link service
    this.linkService = new PDFLinkService({
      eventBus: this.eventBus,
      externalLinkTarget: LinkTarget.BLANK,
      externalLinkRel: 'noopener',
    })

    // create the viewer
    this.viewer = new PDFViewer({
      container: this.container,
      eventBus: this.eventBus,
      imageResourcesPath,
      linkService: this.linkService,
      maxCanvasPixels: browser.safari ? 4096 * 4096 : 8192 * 8192, // default is 4096 * 4096, increased for better resolution at high zoom levels (but not in Safari, which struggles with large canvases)
      annotationMode: PDFJS.AnnotationMode.ENABLE, // enable annotations but not forms
      annotationEditorMode: PDFJS.AnnotationEditorType.DISABLE, // disable annotation editing
    })

    this.linkService.setViewer(this.viewer)

    this.pdfCachingTransportFactory = generatePdfCachingTransportFactory()
  }

  // load a document from a URL
  async loadDocument({
    url,
    pdfFile,
    abortController,
    handleFetchError,
  }: {
    url: string
    pdfFile: PDFFile
    abortController: AbortController
    handleFetchError: (error: any) => void
  }) {
    this.url = url
    this.documentCount++
    let markDocumentSet = () => {}
    this.documentSet = new Promise(resolve => {
      markDocumentSet = resolve
    })

    const rangeTransport = this.pdfCachingTransportFactory({
      url,
      pdfFile,
      abortController,
      handleFetchError,
    })
    let rangeChunkSize = DEFAULT_RANGE_CHUNK_SIZE
    if (rangeTransport && pdfFile.size < 2 * DEFAULT_RANGE_CHUNK_SIZE) {
      // pdf.js disables the "bulk" download optimization when providing a
      //  custom range transport. Restore it by bumping the chunk size.
      rangeChunkSize = pdfFile.size
    }

    try {
      const doc = await loadPdfDocumentFromUrl(url, {
        rangeChunkSize,
        range: rangeTransport,
      }).promise

      // check that this is still the current URL
      if (url !== this.url) {
        markDocumentSet()
        return
      }

      // Hold the .pdfViewer element's height steady across the synchronous page-clear
      // that setDocument() triggers, so the viewer doesn't visually collapse while the
      // new pages are being initialised. The min-height is released on pagesinit.
      const viewerEl = this.container.querySelector('.pdfViewer') as HTMLElement
      const currentHeight = viewerEl.getBoundingClientRect().height
      if (currentHeight > 0) {
        viewerEl.style.minHeight = `${currentHeight}px`
        const clearMinHeight = () => {
          viewerEl.style.minHeight = ''
          this.eventBus.off('pagesinit', clearMinHeight)
        }
        this.eventBus.on('pagesinit', clearMinHeight)
      }

      const setDocument = () => {
        // setDocument cancels all rendering, so swapped pages can go after it
        const swapped = [...this.pageDocuments.values()]
        this.pageDocuments.clear()
        try {
          this.viewer.setDocument(doc)
          this.linkService.setDocument(doc)
        } finally {
          swapped.forEach(destroyDocument)
          markDocumentSet()
        }
      }

      const container = this.container as typeof this.container & {
        // supported since Chrome 147
        startViewTransition?: (cb: () => void | Promise<void>) => {
          ready: Promise<void>
        }
      }

      if (
        typeof container.startViewTransition === 'function' &&
        document.visibilityState !== 'hidden'
      ) {
        const transition = container.startViewTransition(setDocument)

        transition.ready.catch(err => {
          const ignored = [
            'InvalidStateError', // the document was hidden, or the viewport was resized
            'AbortError', // another transition started
            'TimeoutError', // setDocument blocked for too long
          ]

          if (!ignored.includes(err?.name)) {
            captureException(err, {
              tags: { handler: 'pdf-preview' },
            })
          }
        })
      } else {
        setDocument()
      }

      return doc
    } catch (error: any) {
      markDocumentSet()
      if (
        !error ||
        !(error instanceof PDFJS.ResponseException && error.missing === true)
      ) {
        captureException(error, {
          tags: { handler: 'pdf-preview' },
        })
      }

      throw error
    }
  }

  // Swap single pages of the shown document, keeping scroll position and zoom.
  // The old canvas stays on screen until the new page is drawn.
  async replacePages(
    pages: { page: number; url: string }[],
    signal: AbortSignal
  ) {
    const documentCount = this.documentCount
    const swap = ++this.swapCount
    for (const { page } of pages) {
      this.latestSwaps.set(page, swap)
    }
    // a document that is still loading is older than these pages
    await this.documentSet
    await this.viewer.firstPagePromise

    const isCurrent = () =>
      !signal.aborted && documentCount === this.documentCount
    if (!isCurrent()) {
      return
    }

    const wanted = pages.filter(
      ({ page }) => page >= 1 && page <= this.viewer.pagesCount
    )
    const results = await Promise.allSettled(
      wanted.map(({ url }) => loadPage(url, signal))
    )

    // keep the first page on screen where it is, if a page above changes size
    const anchor = (this.viewer as any)._getVisiblePages().first?.view.div
    const anchorTop = anchor?.offsetTop
    const { scrollTop } = this.container
    const unused: PDFDocumentProxy[] = []
    let failure: unknown

    results.forEach((result, index) => {
      const { page } = wanted[index]
      if (result.status === 'rejected') {
        failure = result.reason
        return
      }
      const { doc, pdfPage } = result.value
      if (!isCurrent() || this.latestSwaps.get(page) !== swap) {
        unused.push(doc)
        return
      }
      const previous = this.pageDocuments.get(page)
      if (previous) {
        unused.push(previous)
      }
      this.pageDocuments.set(page, doc)
      swapPage(this.viewer.getPageView(page - 1), pdfPage)
    })

    if (isCurrent()) {
      if (anchor && anchor.offsetTop !== anchorTop) {
        this.container.scrollTop = scrollTop + anchor.offsetTop - anchorTop
      }
      this.viewer.update()
    }
    unused.forEach(destroyDocument)

    if (failure && isCurrent()) {
      throw failure
    }
  }

  // free the swapped pages when the viewer goes away
  destroyPageDocuments() {
    this.documentCount++
    this.pageDocuments.forEach(destroyDocument)
    this.pageDocuments.clear()
  }

  // the first and last page on screen, 1-based
  get visiblePages() {
    if (!this.isVisible() || !this.viewer.pagesCount) {
      return null
    }
    const { first, last } = (this.viewer as any)._getVisiblePages()
    return first ? { from: first.id as number, to: last.id as number } : null
  }

  async fetchAllData() {
    await this.viewer.pdfDocument?.getData()
  }

  // update the current scale value if the container size changes
  updateOnResize() {
    if (!this.isVisible()) {
      return
    }

    // Use requestAnimationFrame to prevent errors like "ResizeObserver loop
    // completed with undelivered notifications" that can occur if updating the
    // viewer causes another repaint. The cost of this is that the viewer update
    // lags one frame behind, but it's unlikely to matter.
    // Further reading: https://github.com/WICG/resize-observer/issues/38
    window.requestAnimationFrame(() => {
      const currentScaleValue = this.viewer.currentScaleValue

      if (
        currentScaleValue === 'auto' ||
        currentScaleValue === 'page-fit' ||
        currentScaleValue === 'page-height' ||
        currentScaleValue === 'page-width'
      ) {
        this.viewer.currentScaleValue = currentScaleValue
      }

      this.viewer.update()
    })
  }

  // get the page and offset of a click event
  clickPosition(event: MouseEvent, canvas: HTMLCanvasElement, page: number) {
    if (!canvas) {
      return
    }

    const { viewport } = this.viewer.getPageView(page)

    const pageRect = canvas.getBoundingClientRect()

    const dx = event.clientX - pageRect.left
    const dy = event.clientY - pageRect.top

    const [left, top] = viewport.convertToPdfPoint(dx, dy)

    return {
      page,
      offset: {
        left,
        top: viewport.viewBox[3] - top,
      },
    }
  }

  // get the current page, offset and page size
  get currentPosition() {
    const containerRect = this.container.getBoundingClientRect()

    let pageIndex = this.viewer.currentPageNumber - 1
    for (let i = pageIndex; i >= 0; i--) {
      const pageView = this.viewer.getPageView(i)
      if (!pageView?.div) continue
      const pageRect = pageView.div.getBoundingClientRect()
      if (pageRect.bottom < containerRect.top) {
        pageIndex = i + 1
        break
      }
      pageIndex = i
    }

    const pageView = this.viewer.getPageView(pageIndex)
    const pageRect = pageView.div.getBoundingClientRect()

    const dy = containerRect.top - pageRect.top
    const dx = containerRect.left - pageRect.left
    const [left, top] = pageView.viewport.convertToPdfPoint(dx, dy)
    const [, , width, height] = pageView.viewport.viewBox

    return {
      page: pageIndex,
      offset: { top, left },
      pageSize: { height, width },
    }
  }

  scrollToPosition(position: Record<string, any>, scale = null) {
    const destArray = [
      null,
      {
        name: 'XYZ', // 'XYZ' = scroll to the given coordinates
      },
      position.offset.left,
      position.offset.top,
      scale,
    ]

    this.viewer.scrollPageIntoView({
      pageNumber: position.page + 1,
      destArray,
    })

    // scrollPageIntoView aligns PDF content to the container top, ignoring the page margin.
    // For a top-of-document position this leaves scrollTop = marginTop (margin hidden).
    // Snap back to 0 so the margin is visible, but only when we are in that margin band —
    // for any real mid-document scrollTop this condition is false and we leave it untouched.
    const pageIndex = this.viewer.currentPageNumber - 1
    const pageView = this.viewer.getPageView(pageIndex)
    if (pageView) {
      const marginTop = parseFloat(getComputedStyle(pageView.div).marginTop)
      if (this.viewer.container.scrollTop <= marginTop) {
        this.viewer.container.scrollTop = 0
      }
    }
  }

  isVisible() {
    return this.viewer.container.offsetParent !== null
  }
}

// Read the whole file at once: the server removes old page files, and the page
// is drawn again after zooming or scrolling.
async function loadPage(url: string, signal: AbortSignal) {
  const response = await fetch(url, { signal })
  if (!response.ok) {
    throw new Error(`Failed to load page: ${response.status}`)
  }
  const data = new Uint8Array(await response.arrayBuffer())
  // passing the shared worker stops destroy() from shutting it down
  const worker = PDFJS.PDFWorker.fromPort({
    port: PDFJS.GlobalWorkerOptions.workerPort as any,
  })
  const loadingTask = loadPdfDocumentFromUrl(url, { data, worker })
  try {
    const doc = await loadingTask.promise
    return { doc, pdfPage: await doc.getPage(1) }
  } catch (error) {
    await loadingTask.destroy()
    throw error
  }
}

function destroyDocument(doc: PDFDocumentProxy) {
  doc.loadingTask.destroy().catch(error => debugConsole.warn(error))
}

// Like PDFPageView.setPdfPage, but keeps the canvas (and so the old page on
// screen) until the next render has finished. Written for pdfjs-dist 5.1.91.
function swapPage(pageView: any, pdfPage: any) {
  const shown = pageView.div.querySelector(
    '.canvasWrapper canvas:not([aria-hidden])'
  )
  // A replacement is being drawn off screen: cancelling it would also remove
  // the canvas on screen, so drop the cancel handler first.
  if (pageView.renderTask && shown && shown !== pageView.canvas) {
    pageView.renderTask.onError = null
    pageView.canvas.width = pageView.canvas.height = 0
    pageView.canvas = shown
  }

  pageView.pdfPage = pdfPage
  pageView.pdfPageRotate = pdfPage.rotate
  pageView.viewport = pdfPage.getViewport({
    scale: pageView.scale * PDFJS.PixelsPerInch.PDF_TO_CSS_UNITS,
    rotation: (pageView.rotation + pdfPage.rotate) % 360,
  })
  PDFJS.setLayerDimensions(pageView.div, pageView.viewport, true, false)
  pageView.outputScale = null
  pageView.reset({ keepCanvasWrapper: true })
}
