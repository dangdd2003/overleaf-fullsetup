import { hasShortCompileTimeout as isShortCompileTimeout } from '@/features/pdf-preview/util/short-compile-timeout'
import {
  FC,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  Dispatch,
  SetStateAction,
} from 'react'
import usePersistedState from '../hooks/use-persisted-state'
import useAbortController from '../hooks/use-abort-controller'
import DocumentCompiler, {
  WholeRun,
} from '../../features/pdf-preview/util/compiler'
import {
  send,
  sendMB,
  sendMBOnce,
  sendMBSampled,
} from '../../infrastructure/event-tracking'
import {
  buildLogEntryAnnotations,
  buildRuleCounts,
  buildRuleDeltas,
  handleLogFiles,
  handleOutputFiles,
  handlePageOutputFiles,
} from '@/features/pdf-preview/util/output-files'
import PageState, { PageRange } from '@/features/pdf-preview/util/page-state'
import { debounce } from 'lodash'
import { useTranslation } from 'react-i18next'
import { debugConsole } from '@/utils/debugging'
import { useProjectContext } from './project-context'
import { useEditorContext } from './editor-context'
import { buildFileList } from '../../features/pdf-preview/util/file-list'
import { showPhitexFallbackToast } from '@/features/pdf-preview/components/phitex-fallback-toast'
import { useLayoutContext } from './layout-context'
import { useUserContext } from './user-context'
import { useFileTreeData } from '@/shared/context/file-tree-data-context'
import { useDetachContext } from '@/shared/context/detach-context'
import { useFileTreePathContext } from '@/features/file-tree/contexts/file-tree-path'
import { useRootDoc } from '@/shared/hooks/use-root-doc'
import { useUserSettingsContext } from '@/shared/context/user-settings-context'
import { useFeatureFlag } from '@/shared/context/split-test-context'
import { useEditorManagerContext } from '@/features/ide-react/context/editor-manager-context'
import { useEditorOpenDocContext } from '@/features/ide-react/context/editor-open-doc-context'
import { getJSON } from '@/infrastructure/fetch-json'
import { CompileResponseData } from '../../../../types/compile'
import {
  PdfScrollPosition,
  usePdfScrollPosition,
} from '@/shared/hooks/use-pdf-scroll-position'
import {
  DeliveryLatencies,
  HighlightData,
  LogEntry,
  PdfFileDataList,
} from '@/features/pdf-preview/util/types'
import { PDFFile } from '@ol-types/compile'
import { captureException } from '@/infrastructure/error-reporter'
import OError from '@overleaf/o-error'
import getMeta from '@/utils/meta'
import type { Annotation } from '../../../../types/annotation'
import { useProjectSettingsContext } from '@/features/ide-settings/context/project-settings-context'
import {
  ActiveOverallTheme,
  useActiveOverallTheme,
} from '../hooks/use-active-overall-theme'
import useIsNetworkStalled from '@/features/ide-react/hooks/use-is-network-stalled'

type PdfFile = Record<string, any>

export type CompiledPages = {
  id: number
  pages: { page: number; url: string }[]
}

// Current page mode: auto compile sooner, and compile the whole document a
// while after the last edit
const PAGE_DEBOUNCE = 500
const PAGE_DEBOUNCE_MAX_WAIT = 5000
const WHOLE_DOCUMENT_DELAY = 10000

// What the server compiles in Current page mode, as getRefusal says in
// services/clsi/app/js/TexLiveContainer.js. PhiTeX needs no such mode: it
// typesets only what changed anyway
const CURRENT_PAGE_COMPILERS = ['pdflatex', 'xelatex', 'lualatex']
const CURRENT_PAGE_FIRST_TEX_LIVE = 2022
// runs replaced by page requests that a download waits for
const MAX_SUPERSEDED = 3

export type CompileContext = {
  autoCompile: boolean
  clearingCache: boolean
  clsiServerId?: string
  codeCheckFailed: boolean
  compiling: boolean
  deliveryLatencies: Record<string, any>
  draft: boolean
  png2pdf: boolean
  error?: string
  fileList?: PdfFileDataList
  hasChanges: boolean
  hasShortCompileTimeout: boolean
  highlights?: HighlightData[]
  isProjectOwner: boolean
  isTypstProject: boolean
  logEntries?: {
    all: LogEntry[]
    errors: LogEntry[]
    warnings: LogEntry[]
    typesetting: LogEntry[]
  }
  logEntryAnnotations?: Record<string, Annotation[]>
  outputFilesArchive?: string
  pdfDownloadUrl?: string
  pdfFile?: PdfFile | null
  pdfUrl?: string
  pdfViewer?: string
  position?: PdfScrollPosition
  rawLog?: string
  setAutoCompile: (value: boolean) => void
  setDraft: (value: any) => void
  setError: (value: any) => void
  setHasLintingError: (value: boolean) => void // only for storybook
  setHighlights: (value: any) => void
  setPosition: Dispatch<SetStateAction<PdfScrollPosition>>
  setShowCompileTimeWarning: (value: any) => void
  setShowLogs: (value: boolean) => void
  toggleLogs: () => void
  setStopOnFirstError: (value: boolean) => void
  setStopOnValidationError: (value: boolean) => void
  showCompileTimeWarning: boolean
  showLogs: boolean
  stopOnFirstError: boolean
  stopOnValidationError: boolean
  stoppedOnFirstError: boolean
  uncompiled: boolean
  validationIssues?: Record<string, any>
  firstRenderDone: (metrics: {
    latencyFetch: number
    latencyRender: number | undefined
    pdfCachingMetrics: { viewerId: string }
  }) => void
  cleanupCompileResult?: () => void
  animateCompileDropdownArrow: boolean
  editedSinceCompileStarted: boolean
  lastCompileOptions: any
  setAnimateCompileDropdownArrow: (value: boolean) => void
  recompileFromScratch: () => void
  setCompiling: (value: boolean) => void
  startCompile: (options?: any) => Promise<void>
  stopCompile: () => void
  setChangedAt: (value: any) => void
  clearCache: () => void
  syncToEntry: (value: any, keepCurrentView?: boolean) => void
  recordAction: (action: string) => void
  darkModePdf: boolean | undefined
  setDarkModePdf: (value: boolean) => void
  activeOverallTheme: ActiveOverallTheme
  isNetworkStalled: boolean
  // the user and the project can use Current page mode
  currentPageCompileAvailable: boolean
  currentPageMode: boolean
  setCurrentPageMode: (value: boolean) => void
  // the pages on screen, 1-based, set by the viewer
  visiblePages: PageRange | null
  setVisiblePages: (value: PageRange | null) => void
  compiledPages: CompiledPages | undefined
  // the viewer could not load the files of the answer with this id
  pagesFailed: (id: number) => void
  wholeDocumentReady: () => Promise<string | undefined>
}

export const LocalCompileContext = createContext<CompileContext | undefined>(
  undefined
)

export const LocalCompileProvider: FC<React.PropsWithChildren> = ({
  children,
}) => {
  const { hasPremiumCompile, isProjectOwner } = useEditorContext()
  const { openDocWithId, openDocs } = useEditorManagerContext()
  const { currentDocument } = useEditorOpenDocContext()
  const { role } = useDetachContext()

  const { projectId, joinedOnce, project } = useProjectContext()
  const { rootDocId, imageName, compiler: compilerName } = project || {}

  const { pdfPreviewOpen } = useLayoutContext()

  const { features, alphaProgram } = useUserContext()

  const { fileTreeData } = useFileTreeData()
  const { findEntityByPath } = useFileTreePathContext()
  const getRootDocInfo = useRootDoc()
  const isNetworkStalled = useIsNetworkStalled()

  // whether a compile is in progress
  const [compiling, setCompilingState] = useState(false)
  // changes with the state, not one render later: a compile asked for in
  // between would be dropped, and "compiling" would stay on
  const compilingRef = useRef(false)
  const setCompiling = useCallback((value: boolean) => {
    compilingRef.current = value
    setCompilingState(value)
  }, [])

  // whether to show the compile time warning
  const [showCompileTimeWarning, setShowCompileTimeWarning] = useState(false)

  const [hasShortCompileTimeout, setHasShortCompileTimeout] = useState(false)

  // the log entries parsed from the compile output log
  const [logEntries, setLogEntries] = useState<CompileContext['logEntries']>()

  // annotations for display in the editor, built from the log entries
  const [logEntryAnnotations, setLogEntryAnnotations] = useState<
    undefined | Record<string, Annotation[]>
  >()

  // the PDF viewer and whether syntax validation is enabled globally
  const { userSettings } = useUserSettingsContext()
  const { pdfViewer, syntaxValidation } = userSettings

  // The active setting for dark mode PDF
  const { darkModePdf, setDarkModePdf } = useProjectSettingsContext()

  const activeOverallTheme = useActiveOverallTheme()

  // low level details for metrics
  const [pdfFile, setPdfFile] = useState<PdfFile | null | undefined>()

  // the project is considered to be "uncompiled" if a doc has changed, or finished saving, since the last compile started.
  const [uncompiled, setUncompiled] = useState(false)

  // whether a doc has been edited since the last compile started
  const [editedSinceCompileStarted, setEditedSinceCompileStarted] =
    useState(false)

  // the id of the CLSI server which ran the compile
  const [clsiServerId, setClsiServerId] = useState<string>()

  // data received in response to a compile request
  const [data, setData] = useState<CompileResponseData>()

  // the rootDocId used in the most recent compile request, which may not be the
  // same as the project rootDocId. This is used to calculate correct paths when
  // parsing the compile logs
  const lastCompileRootDocId = data ? (data.rootDocId ?? rootDocId) : null

  // callback to be invoked for PdfJsMetrics
  const [firstRenderDone, setFirstRenderDone] = useState(() => () => {})

  // latencies of compile/pdf download/rendering
  const [deliveryLatencies, setDeliveryLatencies] = useState<DeliveryLatencies>(
    {}
  )

  // whether the project has been compiled yet
  const [compiledOnce, setCompiledOnce] = useState(false)
  // fetch initial compile response from cache
  const [initialCompileFromCache, setInitialCompileFromCache] = useState(
    getMeta('ol-canUseClsiCache') &&
      // Avoid fetching the initial compile from cache in PDF detach tab
      role !== 'detached'
  )
  // fetch of initial compile from cache is pending
  const [pendingInitialCompileFromCache, setPendingInitialCompileFromCache] =
    useState(false)
  // Raw data from clsi-cache, will need post-processing and check settings
  const [dataFromCache, setDataFromCache] = useState<CompileResponseData>()

  // whether the cache is being cleared
  const [clearingCache, setClearingCache] = useState(false)

  // whether the logs should be visible
  const [showLogs, setShowLogs] = useState(false)

  // whether the compile dropdown arrow should be animated
  const [animateCompileDropdownArrow, setAnimateCompileDropdownArrow] =
    useState(false)

  const toggleLogs = useCallback(() => {
    setShowLogs(prev => {
      if (!prev) {
        sendMBOnce('ide-open-logs-once')
      }
      return !prev
    })
  }, [setShowLogs])

  // an error that occurred
  const [error, setError] = useState<string>()

  // the list of files that can be downloaded
  const [fileList, setFileList] = useState<PdfFileDataList>()

  // the raw contents of the log file
  const [rawLog, setRawLog] = useState<string>()

  // validation issues from CLSI
  const [validationIssues, setValidationIssues] = useState()

  // areas to highlight on the PDF, from synctex
  const [highlights, setHighlights] = useState()

  const [position, setPosition] = usePdfScrollPosition(lastCompileRootDocId)

  // whether autocompile is switched on
  const [autoCompile, setAutoCompile] = usePersistedState(
    `autocompile_enabled:${projectId}`,
    false,
    { listen: true }
  )

  // whether the compile should run in draft mode
  const [draft, setDraftSetting] = usePersistedState(
    `draft:${projectId}`,
    false,
    { listen: true }
  )

  // whether only the pages on screen are compiled. Off without access.
  const [currentPageSetting, setCurrentPageSetting] = usePersistedState(
    `current_page_mode:${projectId}`,
    false,
    { listen: true }
  )
  // without access to PhiTeX or Typst, the server uses the default compiler
  const usedCompiler =
    (compilerName === 'phitex' || compilerName === 'typst') &&
    !getMeta('ol-safeCompilers')?.includes(compilerName)
      ? getMeta('ol-defaultLatexCompiler')
      : compilerName
  const usesPhitex = usedCompiler === 'phitex'
  const isTypstProject = usedCompiler === 'typst'
  // an image without a year in its name counts as new enough
  const texLiveYear = Number(
    imageName?.match(/:[^/]*?\b(20\d\d)\b[^/]*$/)?.[1] ??
      CURRENT_PAGE_FIRST_TEX_LIVE
  )
  const currentPageCompileAvailable =
    Boolean(getMeta('ol-canUseCurrentPageCompile')) &&
    CURRENT_PAGE_COMPILERS.includes(usedCompiler ?? '') &&
    texLiveYear >= CURRENT_PAGE_FIRST_TEX_LIVE
  const currentPageMode = Boolean(
    currentPageCompileAvailable && currentPageSetting && !draft
  )

  // Current page and Fast [draft] cannot be combined
  const setDraft = useCallback(
    (value: boolean) => {
      if (value) setCurrentPageSetting(false)
      setDraftSetting(value)
    },
    [setDraftSetting, setCurrentPageSetting]
  )
  const setCurrentPageMode = useCallback(
    (value: boolean) => {
      if (value) setDraftSetting(false)
      setCurrentPageSetting(value)
    },
    [setDraftSetting, setCurrentPageSetting]
  )

  const [visiblePages, setVisiblePagesState] = useState<PageRange | null>(null)
  const setVisiblePages = useCallback(
    (value: PageRange | null) => {
      if (!currentPageCompileAvailable) return
      setVisiblePagesState(previous =>
        previous?.from === value?.from && previous?.to === value?.to
          ? previous
          : value
      )
    },
    [currentPageCompileAvailable]
  )

  // the newest page answer
  const [compiledPages, setCompiledPages] = useState<CompiledPages>()
  // whether the user waits for a page compile (not set for automatic ones)
  const [compilingPage, setCompilingPage] = useState(false)
  const [pageState] = useState(() => new PageState())
  const pageAbortRef = useRef(new AbortController())
  const wholeRunTimerRef = useRef<number>()
  const currentPageModeRef = useRef(currentPageMode)
  currentPageModeRef.current = currentPageMode
  const visiblePagesRef = useRef(visiblePages)
  visiblePagesRef.current = visiblePages
  const pdfViewerRef = useRef(pdfViewer)
  pdfViewerRef.current = pdfViewer
  const pdfFileRef = useRef(pdfFile)
  pdfFileRef.current = pdfFile
  const compileCurrentPagesRef = useRef<(auto: boolean) => Promise<unknown>>(
    async () => {}
  )
  const armWholeRunRef = useRef(() => {})
  // set while a download waits for a whole run that page requests replaced
  const holdPagesRef = useRef(false)

  // ol-canUsePng2Pdf is the single source of truth from the backend: it already
  // accounts for both the split-test rollout and the premium entitlement.
  const canUsePng2pdf = Boolean(getMeta('ol-canUsePng2Pdf'))

  // Optimise images is a project-wide setting, so it is read straight off the
  // project rather than persisted per user. It is on by default for anyone who
  // can use it and has not turned it off. Draft mode takes precedence: an
  // optimized compile is never requested while draft is on, but the project
  // setting is left alone so it resumes when draft is turned off again.
  const png2pdf = canUsePng2pdf && (project?.png2pdf ?? true) && !draft

  // whether compiling should stop on first error
  const [stopOnFirstErrorSetting, setStopOnFirstError] = usePersistedState(
    `stop_on_first_error:${projectId}`,
    false,
    { listen: true }
  )
  // Typst reports its errors without it
  const stopOnFirstError = stopOnFirstErrorSetting && !isTypstProject

  // whether the last compiles stopped on first error
  const [stoppedOnFirstError, setStoppedOnFirstError] = useState(false)

  // whether compiling should be prevented if there are linting errors
  const [stopOnValidationError, setStopOnValidationError] = usePersistedState(
    `stop_on_validation_error:${projectId}`,
    true,
    { listen: true }
  )

  // whether the editor linter found errors
  const [hasLintingError, setHasLintingError] = useState(false)

  // the timestamp that a doc was last changed
  const [changedAt, setChangedAtState] = useState(0)
  const setChangedAt = useCallback(
    (value: number) => {
      if (value) pageState.edited()
      setChangedAtState(value)
    },
    [pageState]
  )

  const { signal } = useAbortController()

  const cleanupCompileResult = useCallback(() => {
    setPdfFile(undefined)
    setLogEntries(undefined)
    setLogEntryAnnotations({})
  }, [setPdfFile, setLogEntries, setLogEntryAnnotations])

  const _buildLogEntryAnnotations = useCallback(
    (entries: LogEntry[]) =>
      buildLogEntryAnnotations(entries, fileTreeData, lastCompileRootDocId),
    [fileTreeData, lastCompileRootDocId]
  )

  const buildLogEntryAnnotationsRef = useRef(_buildLogEntryAnnotations)

  useEffect(() => {
    buildLogEntryAnnotationsRef.current = _buildLogEntryAnnotations
  }, [_buildLogEntryAnnotations])

  const resetPages = useCallback(() => {
    pageAbortRef.current.abort()
    pageAbortRef.current = new AbortController()
    window.clearTimeout(wholeRunTimerRef.current)
    pageState.reset()
    setCompiledPages(undefined)
    setCompilingPage(false)
  }, [pageState])

  const handleWholeRun = useCallback(
    ({ revision, data, pageMode }: WholeRun) => {
      if (data?.status === 'page-superseded') {
        // a newer edit has its own timer
        if (revision === pageState.revision) armWholeRunRef.current()
        return
      }
      const success =
        data?.status === 'success' &&
        Boolean(data.outputFiles?.some(file => file.path === 'output.pdf'))
      const newer = pageState.wholeRunFinished({
        revision,
        success,
        root: data?.options.rootResourcePath,
        unsupported: Boolean(data?.currentPageCompileReason),
        pageMode: pageMode && currentPageModeRef.current,
      })
      if (success) {
        setCompiledPages(undefined)
        // this older PDF replaces newer pages: make them again
        if (newer && currentPageModeRef.current) {
          compileCurrentPagesRef.current(true)
        }
      }
    },
    [pageState]
  )

  // the document compiler
  const [compiler] = useState(() => {
    return new DocumentCompiler({
      projectId,
      setChangedAt: setChangedAtState,
      setCompiling,
      setData,
      setFirstRenderDone,
      setDeliveryLatencies,
      setError,
      cleanupCompileResult,
      compilingRef,
      signal,
      openDocs,
      getRootDocInfo,
      getRevision: () => pageState.revision,
      onWholeRun: handleWholeRun,
      isCurrentPageMode: () => currentPageModeRef.current,
    })
  })

  // keep the root doc lookup in sync with the compiler
  useEffect(() => {
    compiler.getRootDocInfo = getRootDocInfo
  }, [compiler, getRootDocInfo])

  // PhiTeX is fast enough to compile soon after an edit
  useEffect(() => {
    compiler.isLive = () => usesPhitex
  }, [compiler, usesPhitex])

  // says when another compiler ran in place of PhiTeX
  useEffect(() => {
    if (usesPhitex && rawLog) {
      showPhitexFallbackToast(rawLog)
    }
  }, [usesPhitex, rawLog])

  // keep draft setting in sync with the compiler
  useEffect(() => {
    compiler.setOption('draft', draft)
  }, [compiler, draft])

  // keep png2pdf (optimize images) setting in sync with the compiler
  useEffect(() => {
    compiler.setOption('png2pdf', png2pdf)
  }, [compiler, png2pdf])

  // keep stop on first error setting in sync with the compiler
  useEffect(() => {
    compiler.setOption('stopOnFirstError', stopOnFirstError)
  }, [compiler, stopOnFirstError])

  useEffect(() => {
    setUncompiled(changedAt > 0)
  }, [setUncompiled, changedAt])

  useEffect(() => {
    setEditedSinceCompileStarted(changedAt > 0)
  }, [setEditedSinceCompileStarted, changedAt])

  // try to fetch the last compile result after opening the project, potentially before joining the project.
  useEffect(() => {
    if (initialCompileFromCache && !pendingInitialCompileFromCache) {
      setPendingInitialCompileFromCache(true)
      getJSON(`/project/${projectId}/output/cached/output.overleaf.json`, {
        signal: AbortSignal.timeout(5_000),
      })
        .then((data: any) => {
          // Hand data over to next effect, it will wait for project/doc loading.
          setDataFromCache(data)
        })
        .catch(() => {
          // Let the isAutoCompileOnLoad effect take over
          setInitialCompileFromCache(false)
          setPendingInitialCompileFromCache(false)
        })
    }
  }, [projectId, initialCompileFromCache, pendingInitialCompileFromCache])

  // Maybe adopt the compile from cache
  useEffect(() => {
    if (!dataFromCache) return // no compile from cache available
    if (!joinedOnce) return // wait for joinProject, it populates the file-tree.
    if (!currentDocument) return // wait for current doc to load, it affects the rootDoc override
    if (compiledOnce) return // regular compile triggered

    // Gracefully access file-tree and getRootDocOverride
    let settingsUpToDate = false
    try {
      dataFromCache.rootDocId = findEntityByPath(
        dataFromCache.options?.rootResourcePath || ''
      )?.entity?._id
      settingsUpToDate =
        getRootDocInfo().rootDocId === dataFromCache.rootDocId &&
        dataFromCache.options.draft === draft &&
        Boolean(dataFromCache.options.png2pdf) === png2pdf &&
        // Allow stopOnFirstError to be enabled in the compile from cache and disabled locally.
        // Compiles that passed with stopOnFirstError=true will also pass with stopOnFirstError=false. The inverse does not hold, and we need to recompile.
        !!dataFromCache.options.stopOnFirstError >= stopOnFirstError
    } catch (err) {
      captureException(
        OError.tag(err as unknown as Error, 'validate compile options', {
          options: dataFromCache.options,
        })
      )
    }

    if (settingsUpToDate) {
      sendMB('compile-from-cache', { projectId })
      setData(dataFromCache)
      setCompiledOnce(true)
    }
    setDataFromCache(undefined)
    setInitialCompileFromCache(false)
    setPendingInitialCompileFromCache(false)
  }, [
    projectId,
    dataFromCache,
    joinedOnce,
    currentDocument,
    compiledOnce,
    findEntityByPath,
    getRootDocInfo,
    compilerName,
    imageName,
    stopOnFirstError,
    draft,
    png2pdf,
  ])

  // always compile the PDF once after opening the project, after the doc has loaded
  useEffect(() => {
    if (
      !compiledOnce &&
      currentDocument &&
      !initialCompileFromCache &&
      !pendingInitialCompileFromCache
    ) {
      setCompiledOnce(true)
      compiler.compile({ isAutoCompileOnLoad: true })
    }
  }, [
    compiledOnce,
    currentDocument,
    initialCompileFromCache,
    pendingInitialCompileFromCache,
    compiler,
  ])

  // compile limits follow the project owner, not the editing user
  useEffect(() => {
    const { compileTimeout } = getMeta('ol-compileSettings') ?? {}
    setHasShortCompileTimeout(isShortCompileTimeout(compileTimeout))
  }, [])

  useEffect(() => {
    if (hasShortCompileTimeout && compiling && isProjectOwner) {
      const timeout = window.setTimeout(() => {
        setShowCompileTimeWarning(true)
      }, 30000)

      return () => {
        window.clearTimeout(timeout)
      }
    }
  }, [compiling, isProjectOwner, hasShortCompileTimeout])

  const hasCompileLogsEvents = useFeatureFlag('compile-log-events')

  // compare log entry counts with the previous compile, and record actions between compiles
  // these are refs rather than state so they don't trigger the effect to run
  const previousRuleCountsRef = useRef<{
    ruleCounts: Record<string, number>
    rootDocId: string | null | undefined
  } | null>(null)
  const recordedActionsRef = useRef<Record<string, boolean>>({})
  const recordAction = useCallback((action: string) => {
    recordedActionsRef.current[action] = true
  }, [])

  // handle the data returned from a compile request
  // note: this should _only_ run when `data` changes,
  // the other dependencies must all be static
  useEffect(() => {
    if (!joinedOnce) return // wait for joinProject, it populates the premium flags.
    const abortController = new AbortController()

    const recordedActions = recordedActionsRef.current
    recordedActionsRef.current = {}

    if (data) {
      if (data.clsiServerId) {
        setClsiServerId(data.clsiServerId) // set in scope, for PdfSynctexController
      }

      if (data.outputFiles) {
        const outputFiles = new Map()

        for (const outputFile of data.outputFiles) {
          // Use a shadow-copy, we will update it in place and append to .url.
          outputFiles.set(outputFile.path, { ...outputFile })
        }

        // set the PDF context
        if (data.status === 'success') {
          setPdfFile(handleOutputFiles(outputFiles, projectId, data))
        }

        setFileList(buildFileList(outputFiles, data))

        // handle log files
        // asynchronous (TODO: cancel on new compile?)
        setLogEntryAnnotations(undefined)
        setLogEntries(undefined)
        setRawLog(undefined)

        handleLogFiles(outputFiles, data, abortController.signal).then(
          (result: Record<string, any>) => {
            setRawLog(result.log)
            setLogEntries(result.logEntries)
            setLogEntryAnnotations(
              buildLogEntryAnnotationsRef.current(result.logEntries.all)
            )

            // sample compile stats for real users
            if (!alphaProgram) {
              if (['success', 'stopped-on-first-error'].includes(data.status)) {
                sendMBSampled(
                  'compile-result',
                  {
                    errors: result.logEntries.errors.length,
                    warnings: result.logEntries.warnings.length,
                    typesetting: result.logEntries.typesetting.length,
                    newPdfPreview: true, // TODO: is this useful?
                    stopOnFirstError: data.options.stopOnFirstError,
                  },
                  0.01
                )
              }

              if (hasCompileLogsEvents) {
                const ruleCounts = buildRuleCounts(
                  result.logEntries.all
                ) as Record<string, number>

                const rootDocId = data.rootDocId

                const previousRuleCounts = previousRuleCountsRef.current
                previousRuleCountsRef.current = { ruleCounts, rootDocId }

                const ruleDeltas =
                  previousRuleCounts &&
                  previousRuleCounts.rootDocId === rootDocId
                    ? buildRuleDeltas(ruleCounts, previousRuleCounts.ruleCounts)
                    : {}

                sendMB('compile-log-entries', {
                  status: data.status,
                  stopOnFirstError: data.options.stopOnFirstError,
                  isAutoCompileOnLoad: !!data.options.isAutoCompileOnLoad,
                  isAutoCompileOnChange: !!data.options.isAutoCompileOnChange,
                  rootDocId,
                  ...recordedActions,
                  ...ruleCounts,
                  ...ruleDeltas,
                })
              }
            }
          }
        )
      }

      switch (data.status) {
        case 'success':
          setError(undefined)
          setShowLogs(false)
          break

        case 'stopped-on-first-error':
          setError(undefined)
          setShowLogs(true)
          break

        case 'clsi-maintenance':
        case 'compile-in-progress':
        case 'exited':
        case 'failure':
        case 'project-too-large':
        case 'rate-limited':
        case 'resource-limit':
        case 'terminated':
        case 'too-recently-compiled':
          setError(data.status)
          break

        case 'timedout':
          setError('timedout')

          if (!hasPremiumCompile && isProjectOwner) {
            send(
              'subscription-funnel',
              'editor-click-feature',
              'compile-timeout'
            )
          }
          break

        case 'autocompile-backoff':
          if (!data.options.isAutoCompileOnLoad) {
            setError('autocompile-disabled')
            setAutoCompile(false)
          }
          break

        case 'unavailable':
          setError('clsi-unavailable')
          break

        case 'validation-problems':
          setError('validation-problems')
          setValidationIssues(data.validationProblems)
          break

        default:
          setError('error')
          break
      }

      setStoppedOnFirstError(data.status === 'stopped-on-first-error')
    }

    return () => {
      abortController.abort()
    }
  }, [
    joinedOnce,
    data,
    alphaProgram,
    features,
    hasCompileLogsEvents,
    hasPremiumCompile,
    isProjectOwner,
    projectId,
    setAutoCompile,
    setClsiServerId,
    setLogEntries,
    setLogEntryAnnotations,
    setPdfFile,
  ])

  // switch to logs if there's an error
  useEffect(() => {
    if (error) {
      setShowLogs(true)
    }
  }, [error])

  // whether there has been an autocompile linting error, if syntax validation is switched on
  const autoCompileLintingError = Boolean(
    autoCompile && syntaxValidation && hasLintingError
  )

  // the syntax check is for LaTeX: a Typst project has no switch for it
  const codeCheckFailed =
    !isTypstProject && stopOnValidationError && autoCompileLintingError

  // the project is available for auto-compiling
  // (autocompile is enabled, the PDF preview is open, and the code check (if enabled) hasn't failed)
  const canAutoCompile = Boolean(
    autoCompile && pdfPreviewOpen && !codeCheckFailed
  )

  // show that the project has pending changes
  const hasChanges = Boolean(canAutoCompile && uncompiled && compiledOnce)

  // the pages on screen, when they can be asked for by themselves
  const requestablePages = useCallback(() => {
    const range = visiblePagesRef.current
    return range &&
      pdfViewerRef.current !== 'native' &&
      pageState.canRequest(range, compiler.getRootDocInfo().rootResourcePath)
      ? range
      : null
  }, [compiler, pageState])

  // compile the pages on screen, or the whole document when that is not possible
  const compileCurrentPages = useCallback(
    async (auto: boolean) => {
      if (auto && holdPagesRef.current) return
      const options = auto ? { isAutoCompileOnChange: true } : {}
      const range = requestablePages()
      if (!range) {
        return compiler.compile(options)
      }
      const compileWhole = () => {
        // not counted while a whole run of ours is the reason
        if (!compiler.running) pageState.refused()
        return compiler.compile(options)
      }

      const { signal } = pageAbortRef.current
      let seq = 0
      if (!auto) setCompilingPage(true)
      try {
        const data = await compiler.compilePages(range, options, signal, () => {
          seq = pageState.send(range)
        })
        if (signal.aborted) return
        if (data.status === 'success' && data.currentPages) {
          pageState.served()
          if (pageState.accept(seq, data.currentPages)) {
            setCompiledPages({ id: seq, pages: handlePageOutputFiles(data) })
          }
        } else if (
          data.status !== 'page-superseded' &&
          pageState.isLatest(seq)
        ) {
          // page-unavailable, or anything unexpected
          await compileWhole()
        }
      } catch (error) {
        if (signal.aborted) return
        debugConsole.warn(error)
        if (!seq || pageState.isLatest(seq)) {
          await compileWhole()
        }
      } finally {
        pageState.finish(seq)
        if (!auto) setCompilingPage(false)
      }
    },
    [compiler, pageState, requestablePages]
  )
  compileCurrentPagesRef.current = compileCurrentPages

  // a page file that cannot be loaded leaves an old page on screen: compile the
  // whole document, once
  const pagesFailed = useCallback(
    async (id: number) => {
      const revision = pageState.failed(id)
      if (revision === undefined) return
      debugConsole.warn(
        'Current page mode: a page file could not be loaded, compiling the whole document'
      )
      setCompiledPages(undefined)
      const { signal } = pageAbortRef.current
      // a compile already running may not include these pages' edits
      while (compiler.running) {
        const run = await compiler.running
        if (run.data?.status === 'success' && run.revision >= revision) return
      }
      if (signal.aborted) return
      compiler.compile()
    },
    [compiler, pageState]
  )

  const debouncedPageCompile = useMemo(
    () =>
      debounce(() => compileCurrentPagesRef.current(true), PAGE_DEBOUNCE, {
        maxWait: PAGE_DEBOUNCE_MAX_WAIT,
      }),
    []
  )

  // call the debounced autocompile function if the project is available for auto-compiling and it has changed
  useEffect(() => {
    if (canAutoCompile) {
      if (changedAt > 0) {
        // the shorter debounce is only for page requests
        if (currentPageMode && requestablePages()) {
          compiler.debouncedAutoCompile.cancel()
          debouncedPageCompile()
        } else {
          debouncedPageCompile.cancel()
          compiler.debouncedAutoCompile()
        }
      }
    } else {
      compiler.debouncedAutoCompile.cancel()
      debouncedPageCompile.cancel()
    }
  }, [
    compiler,
    canAutoCompile,
    changedAt,
    currentPageMode,
    debouncedPageCompile,
    requestablePages,
  ])

  // Current page mode: the whole document, a while after the last edit
  const canRunWholeRef = useRef(false)
  canRunWholeRef.current = Boolean(
    currentPageMode && pdfPreviewOpen && !codeCheckFailed
  )
  const armWholeRun = useCallback(() => {
    const run = () => {
      if (!canRunWholeRef.current || !pageState.needsWholeRun) return
      if (compiler.running) {
        wholeRunTimerRef.current = window.setTimeout(run, PAGE_DEBOUNCE)
      } else {
        compiler.compile({ isAutoCompileOnChange: true })
      }
    }
    window.clearTimeout(wholeRunTimerRef.current)
    wholeRunTimerRef.current = window.setTimeout(run, WHOLE_DOCUMENT_DELAY)
  }, [compiler, pageState])
  armWholeRunRef.current = armWholeRun
  useEffect(() => {
    if (currentPageMode && changedAt) armWholeRun()
  }, [armWholeRun, currentPageMode, changedAt])

  // Current page mode: scrolling to a page that is older than the last edit
  const canAutoCompileRef = useRef(canAutoCompile)
  canAutoCompileRef.current = canAutoCompile
  useEffect(() => {
    if (!currentPageMode || !visiblePages) return
    const { revision } = pageState
    const timer = window.setTimeout(() => {
      // auto compile takes care of an edit made since the scroll, and a
      // running compile of the same edits covers every page
      const autoCompiles =
        canAutoCompileRef.current && pageState.revision !== revision
      if (
        !autoCompiles &&
        !compiler.running &&
        pageState.isStale(visiblePages)
      ) {
        compileCurrentPagesRef.current(true)
      }
    }, PAGE_DEBOUNCE)
    return () => window.clearTimeout(timer)
  }, [compiler, pageState, currentPageMode, visiblePages])

  // leaving the mode: cancel what is pending and close the server's container.
  // Then, if pages on screen are newer than the PDF, compile the whole document
  const wasCurrentPageModeRef = useRef(currentPageMode)
  useEffect(() => {
    if (wasCurrentPageModeRef.current && !currentPageMode) {
      window.clearTimeout(wholeRunTimerRef.current)
      debouncedPageCompile.cancel()
      pageAbortRef.current.abort()
      pageAbortRef.current = new AbortController()
      pageState.leaveMode()
      const stillOff = () => !currentPageModeRef.current
      compiler.closeContainer(stillOff).then(() => {
        if (stillOff() && pageState.hasNewPages && !compiler.running) {
          compiler.compile()
        }
      })
    }
    wasCurrentPageModeRef.current = currentPageMode
  }, [compiler, pageState, currentPageMode, debouncedPageCompile])

  useEffect(() => {
    resetPages()
  }, [rootDocId, resetPages])

  // cancel debounced recompile on unmount
  useEffect(() => {
    return () => {
      compiler.debouncedAutoCompile.cancel()
      debouncedPageCompile.cancel()
      window.clearTimeout(wholeRunTimerRef.current)
    }
  }, [compiler, debouncedPageCompile])

  // start a compile manually
  const startCompile = useCallback(
    async (options: any) => {
      setCompiledOnce(true)
      // wholeDocument only picks the kind of compile: it is not sent on
      const { wholeDocument, ...compileOptions } = options ?? {}
      pageState.resume()
      if (currentPageModeRef.current && !wholeDocument) {
        await compileCurrentPages(false)
      } else {
        await compiler.compile(compileOptions)
      }
    },
    [compiler, pageState, compileCurrentPages, setCompiledOnce]
  )

  // the download URL of the whole document as it is now, compiling it first
  // when needed. Undefined when that compile fails.
  const wholeDocumentReady = useCallback(async () => {
    if (!pageState.isAhead) {
      return pdfFileRef.current?.pdfDownloadUrl
    }
    const target = pageState.revision
    // a run already going may not include the last edit: then run once more.
    // A run that a page request replaced does not count, up to a limit
    let superseded = 0
    try {
      for (let attempt = 0; attempt < 2; ) {
        let running = compiler.running
        if (!running) {
          setCompiledOnce(true)
          pageState.resume()
          compiler.compile()
          running = compiler.running
        }
        if (!running) return
        const { revision, data } = await running
        if (data?.status === 'page-superseded') {
          // still replaced: give the last whole document there is
          if (++superseded > MAX_SUPERSEDED) {
            return pdfFileRef.current?.pdfDownloadUrl
          }
          holdPagesRef.current = true
          continue
        }
        attempt++
        if (revision < target) continue
        if (data?.status !== 'success') return
        const outputFiles = new Map(
          data.outputFiles.map(file => [file.path, { ...file } as PDFFile])
        )
        return handleOutputFiles(outputFiles, projectId, data)?.pdfDownloadUrl
      }
    } finally {
      holdPagesRef.current = false
    }
  }, [compiler, pageState, projectId])

  // stop a compile manually
  const stopCompile = useCallback(() => {
    debouncedPageCompile.cancel()
    resetPages()
    return compiler.stopCompile()
  }, [compiler, resetPages, debouncedPageCompile])

  // clear the compile cache
  const clearCache = useCallback(() => {
    setClearingCache(true)
    resetPages()

    return compiler
      .clearCache()
      .then(() => {
        setFileList(undefined)
        setPdfFile(undefined)
      })
      .finally(() => {
        setClearingCache(false)
      })
  }, [compiler, resetPages])

  const syncToEntry = useCallback(
    (entry: any, keepCurrentView = false) => {
      const result = findEntityByPath(entry.file)

      if (result && result.type === 'doc') {
        openDocWithId(result.entity._id, {
          gotoLine: entry.line ?? undefined,
          gotoColumn: entry.column ?? undefined,
          keepCurrentView,
        })
      }
    },
    [findEntityByPath, openDocWithId]
  )

  // clear the cache then run a compile, triggered by a menu item
  const recompileFromScratch = useCallback(() => {
    clearCache().then(() => {
      compiler.compile()
    })
  }, [clearCache, compiler])

  // After a compile, the compiler sets `data.options` to the options that were
  // used for that compile.
  const lastCompileOptions = useMemo(() => data?.options || {}, [data])

  // Current page mode: say in the logs why the whole document was compiled
  const { t } = useTranslation()
  const currentPageCompileReason = currentPageMode
    ? data?.currentPageCompileReason
    : undefined
  const shownLogEntries = useMemo(() => {
    if (!currentPageCompileReason || !logEntries) return logEntries
    const entry: LogEntry = {
      key: 'current-page-mode-unsupported',
      level: 'info',
      raw: '',
      message:
        currentPageCompileReason === 'compiler'
          ? t('current_page_mode_unsupported_compiler')
          : t('current_page_mode_unsupported_tex_live'),
    }
    return { ...logEntries, all: [entry, ...logEntries.all] }
  }, [currentPageCompileReason, logEntries, t])

  const value = useMemo(
    () => ({
      animateCompileDropdownArrow,
      autoCompile,
      clearCache,
      clearingCache,
      clsiServerId,
      codeCheckFailed,
      compiling: compiling || compilingPage,
      currentPageCompileAvailable,
      currentPageMode,
      setCurrentPageMode,
      visiblePages,
      setVisiblePages,
      compiledPages,
      pagesFailed,
      wholeDocumentReady,
      deliveryLatencies,
      draft,
      png2pdf,
      editedSinceCompileStarted,
      error,
      fileList,
      hasChanges,
      hasShortCompileTimeout,
      highlights,
      isProjectOwner,
      isTypstProject,
      lastCompileOptions,
      logEntryAnnotations,
      logEntries: shownLogEntries,
      pdfDownloadUrl: pdfFile?.pdfDownloadUrl,
      pdfFile,
      pdfUrl: pdfFile?.pdfUrl,
      pdfViewer,
      position,
      rawLog,
      recompileFromScratch,
      setAnimateCompileDropdownArrow,
      setAutoCompile,
      setCompiling,
      setDraft,
      setError,
      setHasLintingError, // only for stories
      setHighlights,
      setPosition,
      showCompileTimeWarning,
      setShowCompileTimeWarning,
      setShowLogs,
      toggleLogs,
      setStopOnFirstError,
      setStopOnValidationError,
      showLogs,
      startCompile,
      stopCompile,
      stopOnFirstError,
      stopOnValidationError,
      stoppedOnFirstError,
      uncompiled,
      validationIssues,
      firstRenderDone,
      setChangedAt,
      cleanupCompileResult,
      syncToEntry,
      recordAction,
      darkModePdf,
      setDarkModePdf,
      activeOverallTheme,
      isNetworkStalled,
    }),
    [
      animateCompileDropdownArrow,
      autoCompile,
      clearCache,
      clearingCache,
      clsiServerId,
      codeCheckFailed,
      compiling,
      compilingPage,
      currentPageCompileAvailable,
      currentPageMode,
      setCurrentPageMode,
      visiblePages,
      setVisiblePages,
      compiledPages,
      pagesFailed,
      wholeDocumentReady,
      setChangedAt,
      deliveryLatencies,
      draft,
      png2pdf,
      editedSinceCompileStarted,
      error,
      fileList,
      hasChanges,
      hasShortCompileTimeout,
      highlights,
      isProjectOwner,
      isTypstProject,
      lastCompileOptions,
      shownLogEntries,
      logEntryAnnotations,
      position,
      pdfFile,
      pdfViewer,
      rawLog,
      recompileFromScratch,
      setAnimateCompileDropdownArrow,
      setAutoCompile,
      setDraft,
      setError,
      setHasLintingError, // only for stories
      setHighlights,
      setPosition,
      setShowCompileTimeWarning,
      setStopOnFirstError,
      setStopOnValidationError,
      showCompileTimeWarning,
      showLogs,
      startCompile,
      stopCompile,
      stopOnFirstError,
      stopOnValidationError,
      stoppedOnFirstError,
      uncompiled,
      validationIssues,
      firstRenderDone,
      setChangedAt,
      cleanupCompileResult,
      setShowLogs,
      toggleLogs,
      syncToEntry,
      recordAction,
      darkModePdf,
      setDarkModePdf,
      activeOverallTheme,
      isNetworkStalled,
    ]
  )

  return (
    <LocalCompileContext.Provider value={value}>
      {children}
    </LocalCompileContext.Provider>
  )
}

export function useLocalCompileContext() {
  const context = useContext(LocalCompileContext)
  if (!context) {
    throw new Error(
      'useLocalCompileContext is only available inside LocalCompileProvider'
    )
  }
  return context
}
