import getMeta from '../../../utils/meta'
import { deleteJSON, postJSON } from '../../../infrastructure/fetch-json'
import { debounce, DebouncedFunc } from 'lodash'
import { EDITOR_SESSION_ID, trackPdfDownload } from './metrics'
import { enablePdfCaching } from './pdf-caching-flags'
import { debugConsole } from '@/utils/debugging'
import { signalWithTimeout } from '@/utils/abort-signal'
import { Dispatch, SetStateAction } from 'react'
import { OpenDocuments } from '@/features/ide-react/editor/open-documents'
import { CompileOptions, CompileResponseData } from '@ol-types/compile'
import { DeliveryLatencies } from './types'
import { RootDocInfo } from '@/shared/hooks/use-root-doc'

const AUTO_COMPILE_MAX_WAIT = 5000
// We add a 2 second debounce to sending user changes to server if they aren't
// collaborating with anyone. This needs to be higher than SINGLE_USER_FLUSH_DELAY, and allow for
// client to server latency, otherwise we compile before the op reaches the server
// and then again on ack.
const AUTO_COMPILE_DEBOUNCE = 2500
// With PhiTeX, which only typesets what an edit changes
const LIVE_COMPILE_DEBOUNCE = 250
const LIVE_COMPILE_MAX_WAIT = 1000
const LIVE_FLUSH_INTERVAL = 50

// If there is a pending op, wait for it to be saved before compiling
const PENDING_OP_MAX_WAIT = 10000
// The server refuses a compile this soon after the last one
const TOO_RECENT_WAIT = 1000

const searchParams = new URLSearchParams(window.location.search)

// A whole-document run and the edit count its request covered
export type WholeRun = {
  revision: number
  data?: CompileResponseData
  pageMode?: boolean // requested in Current page mode
}

export default class DocumentCompiler {
  compilingRef: React.MutableRefObject<boolean>
  projectId: string
  setChangedAt: Dispatch<SetStateAction<number>>
  setCompiling: (value: boolean) => void
  setData: Dispatch<SetStateAction<CompileResponseData | undefined>>
  setFirstRenderDone: Dispatch<SetStateAction<() => void>>
  setDeliveryLatencies: Dispatch<SetStateAction<DeliveryLatencies>>
  setError: Dispatch<SetStateAction<string | undefined>>
  cleanupCompileResult: () => void
  signal: AbortSignal
  openDocs: OpenDocuments
  clsiServerId: string | null
  error: Error | undefined
  timer: number
  defaultOptions: CompileOptions
  debouncedAutoCompile: (() => void) & Pick<DebouncedFunc<() => void>, 'cancel'>
  getRootDocInfo: () => RootDocInfo
  getRevision: () => number
  onWholeRun: (run: WholeRun) => void
  running: Promise<WholeRun> | null
  isCurrentPageMode: () => boolean
  isLive: () => boolean // compiles soon after an edit
  // a Current page mode request was made, so the server keeps a container
  keptContainer: boolean
  closing: Promise<unknown> | null
  stopCount: number

  constructor({
    compilingRef,
    projectId,
    setChangedAt,
    setCompiling,
    setData,
    setFirstRenderDone,
    setDeliveryLatencies,
    setError,
    cleanupCompileResult,
    signal,
    openDocs,
    getRootDocInfo,
    getRevision = () => 0,
    onWholeRun = () => {},
    isCurrentPageMode = () => false,
  }: {
    compilingRef: React.MutableRefObject<boolean>
    projectId: string
    setChangedAt: Dispatch<SetStateAction<number>>
    setCompiling: (value: boolean) => void
    setData: Dispatch<SetStateAction<CompileResponseData | undefined>>
    setFirstRenderDone: Dispatch<SetStateAction<() => void>>
    setDeliveryLatencies: Dispatch<SetStateAction<DeliveryLatencies>>
    setError: Dispatch<SetStateAction<string | undefined>>
    cleanupCompileResult: () => void
    signal: AbortSignal
    openDocs: OpenDocuments
    getRootDocInfo: () => RootDocInfo
    getRevision?: () => number
    onWholeRun?: (run: WholeRun) => void
    isCurrentPageMode?: () => boolean
  }) {
    this.compilingRef = compilingRef
    this.projectId = projectId
    this.setChangedAt = setChangedAt
    this.setCompiling = setCompiling
    this.setData = setData
    this.setFirstRenderDone = setFirstRenderDone
    this.setDeliveryLatencies = setDeliveryLatencies
    this.setError = setError
    this.cleanupCompileResult = cleanupCompileResult
    this.signal = signal
    this.openDocs = openDocs
    this.getRootDocInfo = getRootDocInfo
    this.getRevision = getRevision
    this.onWholeRun = onWholeRun
    this.running = null
    this.isCurrentPageMode = isCurrentPageMode
    this.isLive = () => false
    this.keptContainer = false
    this.closing = null
    this.stopCount = 0

    this.clsiServerId = null
    this.error = undefined
    this.timer = 0
    this.defaultOptions = {
      draft: false,
      png2pdf: false,
      stopOnFirstError: false,
    }

    const autoCompile = () => {
      this.compile({ isAutoCompileOnChange: true })
    }
    const normal = debounce(autoCompile, AUTO_COMPILE_DEBOUNCE, {
      maxWait: AUTO_COMPILE_MAX_WAIT,
    })
    const live = debounce(autoCompile, LIVE_COMPILE_DEBOUNCE, {
      maxWait: LIVE_COMPILE_MAX_WAIT,
    })
    this.debouncedAutoCompile = Object.assign(
      () => (this.isLive() ? live() : normal()),
      {
        cancel() {
          normal.cancel()
          live.cancel()
        },
      }
    )
  }

  // The main "compile" function.
  // Call this directly to run a compile now, otherwise call debouncedAutoCompile.
  async compile(options: CompileOptions = {}) {
    options = { ...this.defaultOptions, ...options }

    if (options.isAutoCompileOnLoad && getMeta('ol-preventCompileOnLoad')) {
      return
    }

    // set "compiling" to true (in the React component's state), and return if it was already true
    const wasCompiling = this.compilingRef.current
    this.setCompiling(true)

    if (wasCompiling) {
      if (options.isAutoCompileOnChange) {
        this.debouncedAutoCompile()
      }
      return
    }

    this.running = this.runCompile(options)
    return this.running
  }

  private async runCompile(options: CompileOptions) {
    let revision = this.getRevision()
    let data: CompileResponseData | undefined
    let pageMode: boolean | undefined
    try {
      await this.awaitPendingOps()
      // a container being closed must not take this compile with it
      if (this.closing) await this.closing

      // reset values
      this.setChangedAt(0) // TODO: wait for doc:saved?
      revision = this.getRevision()

      const params = this.buildCompileParams(options)

      const t0 = performance.now()

      const { rootDocId, rootResourcePath } = this.getRootDocInfo()

      const body = this.buildCompileBody(options, rootDocId, rootResourcePath)
      pageMode = body.currentPageMode

      const post = async () =>
        (await postJSON(`/project/${this.projectId}/compile?${params}`, {
          body,
          signal: this.signal,
        })) as CompileResponseData

      data = await post()

      // Current page mode can start a whole run right after another one, and
      // so can PhiTeX: wait and try once more, unless the user pressed stop
      // meanwhile
      if (
        (pageMode || this.isLive()) &&
        data.status === 'too-recently-compiled'
      ) {
        const { stopCount } = this
        await new Promise(resolve =>
          window.setTimeout(resolve, TOO_RECENT_WAIT)
        )
        if (stopCount !== this.stopCount) return { revision }
        data = await post()
      }

      // replaced by a newer request: keep what is on screen
      if (data.status !== 'page-superseded') {
        this.handleResponse(data, options, t0, rootDocId, rootResourcePath)
      }
      // a refused request compiled nothing
      if (!(pageMode && data.status === 'too-recently-compiled')) {
        this.onWholeRun({ revision, data, pageMode })
      }
    } catch (error: any) {
      debugConsole.error(error)
      this.cleanupCompileResult()
      this.setError(error.info?.statusCode === 429 ? 'rate-limited' : 'error')
      this.onWholeRun({ revision })
    } finally {
      this.running = null
      this.setCompiling(false)
    }
    return { revision, data, pageMode }
  }

  // Compile only some pages. Does not wait for, or block, other compiles.
  // onSend is called once the pending edits are saved, just before the request.
  async compilePages(
    currentPages: { from: number; to: number },
    options: CompileOptions,
    signal: AbortSignal,
    onSend: () => void
  ) {
    options = { ...this.defaultOptions, ...options }
    await this.awaitPendingOps()
    if (this.closing) await this.closing
    signal.throwIfAborted()

    const params = this.buildCompileParams(options)
    const t0 = performance.now()
    const { rootDocId, rootResourcePath } = this.getRootDocInfo()
    const body = {
      ...this.buildCompileBody(options, rootDocId, rootResourcePath),
      currentPages,
    }
    const revision = this.getRevision()
    onSend()

    const data = (await postJSON(
      `/project/${this.projectId}/compile?${params}`,
      { body, signal }
    )) as CompileResponseData
    if (data.clsiServerId) {
      this.clsiServerId = data.clsiServerId
    }

    // the server answered with the whole document instead
    if (
      !data.currentPages &&
      data.outputFiles?.some(file => file.path === 'output.pdf')
    ) {
      this.handleResponse(data, options, t0, rootDocId, rootResourcePath)
      this.onWholeRun({ revision, data, pageMode: body.currentPageMode })
    }
    return data
  }

  private async awaitPendingOps() {
    // What the user types during the wait is part of it, and would only be sent
    // SINGLE_USER_FLUSH_DELAY later
    const flushing = this.isLive()
      ? window.setInterval(() => this.openDocs.flushAll(), LIVE_FLUSH_INTERVAL)
      : undefined
    try {
      await this.openDocs.awaitBufferedOps(
        signalWithTimeout(this.signal, PENDING_OP_MAX_WAIT)
      )
    } finally {
      window.clearInterval(flushing)
    }
  }

  private buildCompileBody(
    options: CompileOptions,
    rootDocId: RootDocInfo['rootDocId'],
    rootResourcePath: RootDocInfo['rootResourcePath']
  ) {
    const currentPageMode =
      this.isCurrentPageMode() && !options.draft ? true : undefined
    if (currentPageMode) this.keptContainer = true
    return {
      rootDoc_id: rootDocId,
      rootResourcePath,
      draft: options.draft,
      png2pdf: options.png2pdf,
      check: 'silent', // NOTE: 'error' and 'validate' are possible, but unused
      // use incremental compile for all users but revert to a full compile
      // if there was previously a server error
      incrementalCompilesEnabled: !this.error,
      stopOnFirstError: options.stopOnFirstError,
      editorId: EDITOR_SESSION_ID,
      // left out of the JSON unless set
      currentPageMode,
    }
  }

  private handleResponse(
    data: CompileResponseData,
    options: CompileOptions,
    t0: number,
    rootDocId: RootDocInfo['rootDocId'],
    rootResourcePath: RootDocInfo['rootResourcePath']
  ) {
    const compileTimeClientE2E = Math.ceil(performance.now() - t0)
    const { deliveryLatencies, firstRenderDone } = trackPdfDownload(
      data,
      compileTimeClientE2E,
      t0
    )
    this.setDeliveryLatencies(() => deliveryLatencies)
    this.setFirstRenderDone(() => firstRenderDone)

    // unset the error before it's set again later, so that components are recreated and events are tracked
    this.setError(undefined)

    data.options = {
      ...options,
      rootResourcePath,
    }
    data.rootDocId = rootDocId
    if (data.clsiServerId) {
      this.clsiServerId = data.clsiServerId
    }
    this.setData(data)
  }

  // build the query parameters added to post-compile requests
  buildPostCompileParams() {
    const params = new URLSearchParams()

    // the id of the CLSI server that processed the previous compile request
    if (this.clsiServerId) {
      params.set('clsiserverid', this.clsiServerId)
    }

    return params
  }

  // build the query parameters for the compile request
  buildCompileParams(options: CompileOptions) {
    const params = new URLSearchParams()

    // note: no clsiserverid query param is set on "compile" requests,
    // as this is added in the backend by the web api

    // tell the server whether this is an automatic or manual compile request
    if (options.isAutoCompileOnLoad || options.isAutoCompileOnChange) {
      params.set('auto_compile', 'true')
    }

    // use the feature flag to enable PDF caching
    if (enablePdfCaching) {
      params.set('enable_pdf_caching', 'true')
    }

    // use the feature flag to enable "file line errors"
    if (searchParams.get('file_line_errors') === 'true') {
      params.set('file_line_errors', 'true')
    }

    return params
  }

  // send a request to stop the current compile
  stopCompile() {
    // NOTE: no stoppingCompile state, as this should happen fairly quickly
    // and doesn't matter if it runs twice.

    this.keptContainer = false
    this.stopCount++
    return this.requestStop()
      .catch(error => {
        debugConsole.error(error)
        this.setError('error')
      })
      .finally(() => {
        this.setCompiling(false)
      })
  }

  // Current page mode was left: have the server drop its container. Waits for
  // a running compile, so that it is not stopped. Nothing shows in the editor.
  async closeContainer(stillOff: () => boolean) {
    while (this.running) {
      await this.running
    }
    if (!this.keptContainer || !stillOff()) return
    this.keptContainer = false
    this.closing = this.requestStop()
      .catch(error => debugConsole.error(error))
      .finally(() => {
        this.closing = null
      })
    await this.closing
  }

  private requestStop() {
    const params = this.buildPostCompileParams()
    return postJSON(`/project/${this.projectId}/compile/stop?${params}`, {
      signal: this.signal,
    })
  }

  // send a request to clear the cache
  clearCache() {
    this.keptContainer = false
    const params = this.buildPostCompileParams()

    return deleteJSON(`/project/${this.projectId}/output?${params}`, {
      signal: this.signal,
    }).catch(error => {
      debugConsole.error(error)
      this.setError('clear-cache')
    })
  }

  setOption<Key extends keyof CompileOptions>(
    option: Key,
    value: CompileOptions[Key]
  ) {
    this.defaultOptions[option] = value
  }
}
