// Bookkeeping for Current page mode: which pages on screen are newer or older
// than the last edit, and which page answers may still be shown.

export type PageRange = { from: number; to: number }

// The server compiles at most this many pages in one page request
const MAX_PAGES = 5

// How long no page is asked for after two page requests in a row could not be
// served, so that whole runs do not follow each other faster than usual. One
// such answer is normal, such as after a preamble edit
const REFUSED_PAUSE = 60_000

type Request = { range: PageRange; revision: number }

export default class PageState {
  revision = 0 // counts edits
  private runRevision = 0 // covered by the last finished whole-document run
  private pdfRevision = 0 // covered by the last successful one
  // the last successful run was in Current page mode, so pages can be made
  private ready = false
  private halted = false // stopped or reset: scrolling starts nothing
  private unsupported = false
  private refusals = 0 // page requests in a row that could not be served
  private refusedUntil = 0
  private root?: string
  private pages = new Map<number, number>() // page -> revision it shows
  private requests = new Map<number, Request>()
  private sent = 0
  private applied = 0

  edited() {
    this.revision++
    this.halted = false
  }

  // The user asked for a compile
  resume() {
    this.halted = false
    this.refusedUntil = 0
  }

  // A page request ended in a whole-document run instead
  refused() {
    if (++this.refusals >= 2) {
      this.refusedUntil = Date.now() + REFUSED_PAUSE
    }
  }

  // A page request was served
  served() {
    this.refusals = 0
  }

  // Forget everything about pages; answers still on their way are dropped
  reset() {
    this.pages.clear()
    this.requests.clear()
    this.ready = false
    this.halted = true
  }

  // The mode was switched off: the saved pages go, the pages on screen stay
  leaveMode() {
    this.requests.clear()
    this.ready = false
  }

  // Returns true when pages newer than this run had been shown: loading its
  // PDF puts older pages back on screen
  wholeRunFinished(run: {
    revision: number
    success: boolean
    root?: string
    unsupported?: boolean
    pageMode?: boolean
  }) {
    this.runRevision = run.revision
    if (!run.success) return false
    this.pdfRevision = run.revision
    this.ready = Boolean(run.pageMode)
    this.root = run.root
    this.unsupported = Boolean(run.unsupported)
    const newer = [...this.pages.values()].some(r => r > run.revision)
    this.pages.clear()
    for (const [seq, request] of this.requests) {
      if (request.revision <= run.revision) this.requests.delete(seq)
    }
    return newer
  }

  canRequest(range: PageRange, root?: string) {
    return (
      this.ready &&
      !this.unsupported &&
      Date.now() >= this.refusedUntil &&
      root === this.root &&
      range.to - range.from < MAX_PAGES
    )
  }

  send(range: PageRange) {
    this.requests.set(++this.sent, { range, revision: this.revision })
    return this.sent
  }

  isLatest(seq: number) {
    return seq === this.sent && this.requests.has(seq)
  }

  // Whether an answer may be shown: not after a newer one, a reset or a newer
  // whole-document run
  accept(seq: number, pages: number[]) {
    const request = this.requests.get(seq)
    if (!request || seq < this.applied) return false
    this.applied = seq
    for (const page of pages) this.pages.set(page, request.revision)
    return true
  }

  // The files of the answer `seq` could not be loaded: forget the pages shown,
  // and start nothing by itself until the next edit. Returns the edit count
  // those pages were made for, or nothing when a newer answer replaced them
  failed(seq: number) {
    if (seq !== this.applied || !this.pages.size) return
    const revision = Math.max(...this.pages.values())
    this.pages.clear()
    this.halted = true
    return revision
  }

  finish(seq: number) {
    this.requests.delete(seq)
  }

  // Scrolling: is there a page on screen that nothing has compiled, or is
  // compiling, since the last edit?
  isStale({ from, to }: PageRange) {
    if (!this.needsWholeRun) return false
    const requests = [...this.requests.values()].filter(
      request => request.revision === this.revision
    )
    for (let page = from; page <= to; page++) {
      if (
        this.pages.get(page) !== this.revision &&
        !requests.some(({ range }) => page >= range.from && page <= range.to)
      ) {
        return true
      }
    }
    return false
  }

  // Edits that no whole-document run has covered yet
  get needsWholeRun() {
    return !this.halted && this.revision > this.runRevision
  }

  // Pages on screen are newer than the PDF
  get hasNewPages() {
    return this.pages.size > 0
  }

  // The PDF is not the whole document as it is now
  get isAhead() {
    return this.revision > this.pdfRevision || this.hasNewPages
  }
}
