import HoverHint from '@/shared/components/hover-hint'
import { FC, useMemo, useState } from 'react'
import i18next from 'i18next'
import { useTranslation } from 'react-i18next'
import { ToolCallRecord } from '../../agent/agent-messages'
import { cleanStoredResult } from '../../agent/conversation-store'
import { useOpenFileInEditor } from '../../hooks/use-open-file'
import DiffView from './diff-view'
import CodeView from './code-view'
import { MarkdownContent } from './markdown-content'
import { hostOf, safeHttpHref } from '../../agent/web-sources'
import { describeWebFailure, webPermissionOutcome } from '../../agent/web-errors'
import { isConnectorToolName } from '../../agent/mcp-tool-output'
import { McpToolDetail } from './mcp-tool-detail'
import { WebPageRow } from './web-page-row'
import { CopyToClipboard } from '@/shared/components/copy-to-clipboard'
import { ImageLightbox } from './image-lightbox'
import {
  CompileLogEntry,
  FileLink,
  PdfDetailHeader,
  getPdfImages,
  type TranslateFn,
} from './pdf-tool-shared'
import { PdfDiffDetail } from './pdf-diff-detail'
import { PdfStyleDetail } from './pdf-style-detail'
import { PdfBlockDetail, PdfHighlightDetail } from './pdf-locate-detail'
import { CollaboratorDetail } from './collaborator-detail'
import { FileOperationDetail } from './file-operation-detail'
import { FILE_OPERATION_TOOLS, filePathError } from './file-operations'
import { COLLABORATOR_TOOLS } from '../../agent/tools/collaborator-tools'
import { formatSettingValue, getSettingLabel } from './setting-labels'

/** The file an edit touched, as Claude Code shows it above the diff. */
function DiffFileHeader({
  call,
  line,
  isRejected,
  isFeedback,
  isCancelled,
}: {
  call: ToolCallRecord
  line?: number
  isRejected: boolean
  isFeedback: boolean
  isCancelled: boolean
}) {
  const { t } = useTranslation()
  const openFile = useOpenFileInEditor()
  const path: string = (call.args as any)?.path ?? ''

  return (
    <div className="ai-assist-tool-detail-header">
      <HoverHint
        description={t('ai_assist_open_file', {
          path,
          defaultValue: `Open ${path}`,
        })}
      >
        <span
          role="button"
          tabIndex={0}
          className="ai-assist-tool-detail-path"
          onClick={() => openFile(path, line)}
          onKeyDown={e => e.key === 'Enter' && openFile(path, line)}
        >
          {path}
        </span>
      </HoverHint>
      {isFeedback && (
        <span className="ai-assist-tool-detail-badge feedback">
          {t('ai_assist_plan_decision_feedback', 'Feedback sent')}
        </span>
      )}
      {isRejected && (
        <span className="ai-assist-tool-detail-badge rejected">
          {t('ai_assist_rejected_badge', 'Rejected')}
        </span>
      )}
      {isCancelled && (
        <span className="ai-assist-tool-detail-badge cancelled">
          {t('ai_assist_cancelled_badge', 'Cancelled')}
        </span>
      )}
      {path && (
        <CopyToClipboard
          content={path}
          tooltipId={`ai-assist-copy-path-${call.id}`}
          unfilled
        />
      )}
    </div>
  )
}

function DiffResultView({
  call,
  result,
  args,
  oldText,
  newText,
  startLine,
}: {
  call: ToolCallRecord
  result: any
  args: any
  oldText: string
  newText: string
  startLine: number | null
}) {
  const { t } = useTranslation()
  const openFile = useOpenFileInEditor()
  const isFeedback = result?.status === 'rejected' && result.revise === true
  const isRejected = result?.status === 'rejected' && !isFeedback
  const isCancelled = result?.status === 'stopped'

  return (
    <div
      className={`ai-assist-tool-detail-diff ${isRejected ? 'is-rejected' : ''} ${isCancelled ? 'is-cancelled' : ''}`}
    >
      <DiffFileHeader
        call={call}
        line={startLine ?? undefined}
        isRejected={isRejected}
        isFeedback={isFeedback}
        isCancelled={isCancelled}
      />
      <DiffView
        oldText={oldText}
        newText={newText}
        startLine={startLine}
        path={args.path}
        onLineClick={line => args.path && openFile(args.path, line)}
      />
      {isRejected && (
        <div className="ai-assist-tool-detail-note">
          {rejectionText(result.message, t)}
        </div>
      )}
      {/* An applied edit's note is the tool's, not the user's */}
      {result?.status === 'rejected' && result.note && (
        <div className={isRejected ? "ai-assist-tool-detail-note ai-assist-tool-detail-rejection" : "ai-assist-tool-detail-note"}>
          <strong>{t('ai_assist_user_reason', 'User note:')}</strong>{' '}
          {result.note}
        </div>
      )}
      {result?.status === 'applied' && result.message && (
        <div className="ai-assist-tool-detail-note">{result.message}</div>
      )}
    </div>
  )
}

/**
 * One web page as a row, the way Claude.ai lists search results: the site's
 * icon, the page title, and the domain on the right, the whole row a link.
 */
/** A fetched page's address: a link when it is plain http(s), text otherwise. */
function PageAddress({ url }: { url: string }) {
  const href = safeHttpHref(url)
  if (!href) {
    return (
      <HoverHint description={url}>
          <span className="ai-assist-web-fetch-url">{url}</span>
      </HoverHint>
    )
  }
  return (
    <HoverHint description={url}>
        <a
          className="ai-assist-web-fetch-url"
          href={href}
          target="_blank"
          rel="noopener noreferrer"
        >
          {url}
        </a>
    </HoverHint>
  )
}

function WebToolError({ call, result }: { call: ToolCallRecord; result: any }) {
  const { t } = useTranslation()
  const args = (call.args ?? {}) as any
  const url = typeof result?.url === 'string' ? result.url : args.url
  const tool = call.name === 'web_search' ? 'web_search' : 'web_fetch'
  const error =
    typeof result?.error === 'string'
      ? result.error
      : typeof result === 'string'
        ? result
        : t(
          'ai_assist_web_request_failed',
          'The request failed.'
        )
  const failure = describeWebFailure(
    tool,
    // Without the closing sentences that are orders to the model
    error.replace(
      /\s*(Its search snippet is included;[^]*|Read another result instead\.|Read pages with web_fetch instead\.|Do not retry; tell the user\.)$/,
      ''
    ),
    url
  )
  return (
    <div className="ai-assist-web-detail">
      {tool === 'web_search' && typeof url === 'string' && url && (
        <WebPageRow url={url} title={result?.title} />
      )}
      {tool === 'web_fetch' && (
        <div className="ai-assist-web-fetch-header">
          {url ? (
            <PageAddress url={url} />
          ) : (
            <span className="ai-assist-web-fetch-url is-missing">
              {result?.title || t('ai_assist_web_fetch_no_url', 'Web page')}
            </span>
          )}
        </div>
      )}
      <div className="ai-assist-web-error" role="alert">
        <div className="ai-assist-web-error-head">
          <span className="ai-assist-web-error-icon" aria-hidden="true">
            ✗
          </span>
          <div className="ai-assist-web-error-text">
            <div className="ai-assist-web-error-title">{failure.title}</div>
            <div className="ai-assist-web-error-why">{failure.explanation}</div>
          </div>
        </div>
        {failure.fixes.length > 0 && (
          <ul className="ai-assist-web-error-fixes">
            {failure.fixes.map(fix => (
              <li key={fix}>{fix}</li>
            ))}
          </ul>
        )}
        {(failure.attempts.length > 0 || failure.raw !== failure.explanation) && <details className="ai-assist-web-error-details">
          <summary>
            {failure.attempts.length > 0
              ? t('ai_assist_web_error_tried', {
                  count: failure.attempts.length,
                  defaultValue: `What was tried (${failure.attempts.length})`,
                })
              : t('ai_assist_web_error_technical', 'Technical details')}
          </summary>
          {failure.attempts.length > 0 ? (
            <ul className="ai-assist-web-attempts">
              {failure.attempts.map(attempt => {
                const httpCode = attempt.raw
                  ? /HTTP \d{3}/.exec(attempt.raw)?.[0]
                  : undefined
                return (
                  <li
                    key={attempt.route}
                    className={`ai-assist-web-attempt is-${attempt.kind}`}
                  >
                    <span className="ai-assist-web-attempt-route">
                      {attempt.label}
                    </span>
                    <HoverHint description={attempt.raw}>
                        <span className="ai-assist-web-attempt-why">
                          {attempt.summary}
                          {httpCode && <code>{httpCode}</code>}
                        </span>
                    </HoverHint>
                  </li>
                )
              })}
            </ul>
          ) : (
            <pre className="ai-assist-tool-detail-text">{failure.raw}</pre>
          )}
        </details>}
      </div>
    </div>
  )
}

const VIA_LABELS: Record<string, string> = {
  browser: 'browser',
  ollama: 'Ollama',
  websearchapi: 'WebSearchAPI.ai',
  tavily: 'Tavily',
  firecrawl: 'Firecrawl',
  firecrawlSelfHosted: 'Firecrawl',
  jina: 'Jina Reader',
  exa: 'Exa',
}

// [short label, full name for the tooltip]
const ARCHIVE_LABELS: Record<string, [string, string]> = {
  wayback: ['Wayback', 'Internet Archive'],
  'archive.today': ['archive.today', 'archive.today'],
}

type WebFetchNote = { label: string; title: string }

/**
 * The notes beside a fetched page: which part, when, and how it was read.
 * Each label is kept short so the URL keeps its room; the title says it in full.
 */
export function webFetchNotes(result: any): WebFetchNote[] {
  if (!result || typeof result !== 'object') return []
  const notes: WebFetchNote[] = []
  // A find searched every page, so it names the search, not a page
  if (typeof result.find === 'string' && Array.isArray(result.matches)) {
    const total = Number.isInteger(result.totalMatches)
      ? result.totalMatches
      : result.matches.length
    const pages = Array.isArray(result.matchPages)
      ? result.matchPages.length
      : new Set(result.matches.map((match: any) => match.page)).size
    const matches = i18next.t('ai_assist_web_fetch_matches', {
      count: total,
      defaultValue: total === 1 ? '__count__ match' : '__count__ matches',
    })
    notes.push(
      total > 0
        ? {
            label:
              pages > 1
                ? i18next.t('ai_assist_web_fetch_matches_pages_short', {
                    matches,
                    pages,
                    defaultValue: '__matches__ · __pages__ pp.',
                  })
                : matches,
            title: i18next.t('ai_assist_web_fetch_matches_on_pages', {
              count: pages,
              matches,
              defaultValue:
                pages === 1
                  ? '__matches__ on __count__ page'
                  : '__matches__ on __count__ pages',
            }),
          }
        : {
            label: i18next.t('ai_assist_web_fetch_no_matches', 'No matches'),
            title: i18next.t('ai_assist_web_fetch_no_matches', 'No matches'),
          }
    )
  } else if (result.totalPages > 1) {
    const page = result.page ?? 1
    notes.push({
      label: i18next.t('ai_assist_web_fetch_page_short', 'p. __page__/__total__', {
        page,
        total: result.totalPages,
      }),
      title: i18next.t(
        'ai_assist_web_fetch_page_full',
        'Page __page__ of __total__',
        { page, total: result.totalPages }
      ),
    })
  }
  if (result.published) {
    notes.push({
      label: i18next.t('ai_assist_web_fetch_published_short', 'Pub. __date__', {
        date: result.published,
      }),
      title: i18next.t(
        'ai_assist_web_fetch_published_full',
        'Published __date__',
        { date: result.published }
      ),
    })
  }
  if (result.archived || result.archiveUrl) {
    const [short, full] = ARCHIVE_LABELS[result.via] ?? ARCHIVE_LABELS.wayback
    notes.push(
      result.archived
        ? {
            label: `${short} ${result.archived}`,
            title: i18next.t(
              'ai_assist_web_fetch_archived_date',
              'Read from the __source__ copy of __date__',
              { source: full, date: result.archived }
            ),
          }
        : {
            label: short,
            title: i18next.t(
              'ai_assist_web_fetch_archived',
              'Read from the __source__ copy',
              { source: full }
            ),
          }
    )
  } else if (VIA_LABELS[result.via]) {
    notes.push({
      label: i18next.t('ai_assist_web_fetch_via_short', 'via __via__', {
        via: VIA_LABELS[result.via],
      }),
      title: i18next.t('ai_assist_web_fetch_via_full', 'Read via __via__', {
        via: VIA_LABELS[result.via],
      }),
    })
  }
  if (result.partial) {
    notes.push({
      label: i18next.t('ai_assist_web_fetch_partial', 'Partial'),
      title: i18next.t(
        'ai_assist_web_fetch_partial_title',
        'Only part of this page could be read'
      ),
    })
  }
  return notes
}

export function badBoxesLabel(count: number, t: TranslateFn): string {
  return t('ai_assist_tool_view_pdf_page_bad_boxes', {
    count,
    defaultValue: `${count} bad box${count === 1 ? '' : 'es'}`,
  })
}

export function overviewFindings(page: any, t: TranslateFn): string[] {
  if (!page || typeof page !== 'object') return []
  const findings: string[] = []
  if (page.blank) {
    findings.push(t('ai_assist_tool_pdf_blank', 'blank'))
  }
  if (typeof page.endsAt === 'number') {
    findings.push(
      t('ai_assist_tool_pdf_ends_at', {
        endsAt: page.endsAt,
        defaultValue: `ends ${page.endsAt}% down`,
      })
    )
  }
  const gaps: any[] = Array.isArray(page.gaps) ? page.gaps : []
  for (const gap of gaps) {
    if (typeof gap?.top === 'number' && typeof gap?.bottom === 'number') {
      findings.push(
        t('ai_assist_tool_pdf_gap', {
          top: gap.top,
          bottom: gap.bottom,
          defaultValue: `empty ${gap.top}–${gap.bottom}%`,
        })
      )
    }
  }
  const overflows: any[] = Array.isArray(page.overflow) ? page.overflow : []
  for (const overflow of overflows) {
    if (typeof overflow?.mm === 'number') {
      const side = overflow.side === 'left' ? 'left' : 'right'
      findings.push(
        t('ai_assist_tool_pdf_overflow', {
          mm: Math.round(overflow.mm),
          side,
          defaultValue: `${Math.round(overflow.mm)} mm past ${side} margin`,
        })
      )
    }
  }
  if (page.badBoxes > 0) {
    findings.push(badBoxesLabel(page.badBoxes, t))
  }
  const refs = Number(page.unresolved?.refs) || 0
  const cites = Number(page.unresolved?.cites) || 0
  if (refs > 0) {
    findings.push(
      t('ai_assist_tool_pdf_unresolved_refs', {
        count: refs,
        defaultValue: `${refs} unresolved ref${refs === 1 ? '' : 's'}`,
      })
    )
  }
  if (cites > 0) {
    findings.push(
      t('ai_assist_tool_pdf_unresolved_cites', {
        count: cites,
        defaultValue: `${cites} unresolved cite${cites === 1 ? '' : 's'}`,
      })
    )
  }
  return findings
}

/** A line range as one span: `12` for a single line, `12–18` for several */
function lineSpan(startLine: number, endLine?: number): string {
  return typeof endLine === 'number' && endLine > startLine
    ? `${startLine}–${endLine}`
    : `${startLine}`
}

/** The context with the query emphasised, as text and never as markup */
function highlightQuery(text: string, query: string) {
  if (!query) return text
  const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return text
    .split(new RegExp(`(${escaped})`, 'i'))
    .map((part, idx) => (idx % 2 === 1 ? <mark key={idx}>{part}</mark> : part))
}

/** One page of an overview: its source, what it flags, and the worst bad box */
function PdfOverviewPage({
  page,
  openFile,
}: {
  page: any
  openFile: (path: string, line?: number) => void
}) {
  const { t } = useTranslation()
  const sources: any[] = Array.isArray(page?.source)
    ? page.source.filter((source: any) => typeof source?.path === 'string')
    : []
  const findings = overviewFindings(page, t)
  const worst = page?.worstBadBox
  const isClean = findings.length === 0 && !worst

  return (
    <div className={`ai-assist-pdf-page ${isClean ? 'is-clean' : 'has-findings'}`}>
      <div className="ai-assist-outline-section ai-assist-pdf-page-row">
        <span className="ai-assist-outline-line ai-assist-pdf-page-badge">
          {t('ai_assist_tool_pdf_page_badge', {
            page: page?.page,
            defaultValue: `p${page?.page}`,
          })}
        </span>
        {sources.map((source: any, idx: number) => (
          <FileLink
            key={`${source.path}:${source.startLine}:${idx}`}
            path={source.path}
            line={source.startLine}
            openFile={openFile}
          >
            {`${source.path}:${lineSpan(source.startLine, source.endLine)}`}
          </FileLink>
        ))}
        {findings.length > 0 ? (
          <span className="ai-assist-outline-findings is-flagged">
            {findings.join(' · ')}
          </span>
        ) : (
          <span className="ai-assist-pdf-page-clean">
            {t('ai_assist_tool_pdf_clean', 'No layout issues')}
          </span>
        )}
      </div>
      {worst && typeof worst === 'object' && (
        <div className="ai-assist-tool-detail-log">
          <CompileLogEntry
            entry={{
              file: worst.path,
              line: worst.line,
              message: worst.message,
            }}
            level="warning"
            openFile={openFile}
          />
        </div>
      )}
    </div>
  )
}

function PdfPreviewThumbs({
  images,
  title,
  downloadName,
}: {
  images: Array<{ src: string }>
  title: string
  downloadName: string
}) {
  const { t } = useTranslation()
  const [previewImage, setPreviewImage] = useState<{
    src: string
    title: string
  } | null>(null)

  if (images.length === 0) return null

  return (
    <>
      <div className="ai-assist-pdf-image-container">
        {images.map((img, idx) => (
          <HoverHint
            key={idx}
            description={t('ai_assist_click_to_zoom', 'Click to enlarge preview')}
          >
            <div
              className="ai-assist-pdf-image-thumb"
              role="button"
              tabIndex={0}
              onClick={() => setPreviewImage({ src: img.src, title })}
              onKeyDown={e => {
                if (e.key === 'Enter' || e.key === ' ') {
                  setPreviewImage({ src: img.src, title })
                }
              }}
            >
              <img
                src={img.src}
                alt={t('ai_assist_tool_pdf_preview_alt', {
                  count: idx + 1,
                  defaultValue: `PDF preview ${idx + 1}`,
                })}
              />
            </div>
          </HoverHint>
        ))}
      </div>
      {previewImage && (
        <ImageLightbox
          src={previewImage.src}
          title={previewImage.title}
          downloadName={downloadName}
          isOpen={Boolean(previewImage)}
          onClose={() => setPreviewImage(null)}
        />
      )}
    </>
  )
}

function PdfPageDetail({
  result,
  args,
  openFile,
}: {
  result: any
  args: any
  openFile: (path: string, line?: number) => void
}) {
  const { t } = useTranslation()

  const page =
    typeof result?.page === 'number'
      ? result.page
      : typeof args?.page === 'number'
        ? args.page
        : 1
  const pageCount =
    typeof result?.pageCount === 'number'
      ? result.pageCount
      : typeof args?.pageCount === 'number'
        ? args.pageCount
        : undefined
  const pageSize = result?.pageSize
  const sizeText =
    typeof pageSize?.width === 'number' && typeof pageSize?.height === 'number'
      ? `${pageSize.width} × ${pageSize.height} pt`
      : undefined

  const region =
    result?.region && result.region !== 'full' ? result.region : args?.region
  const regionLabel = region && region !== 'full' ? `(${region})` : undefined

  const focus = result?.focus
  const zoomed =
    typeof focus?.path === 'string' && typeof focus?.line === 'number'
  const continuesOn: number[] = Array.isArray(focus?.continuesOn)
    ? focus.continuesOn
    : []
  const pagesWord = continuesOn.length === 1 ? 'page' : 'pages'

  const rows: any[] = Array.isArray(result?.sourceMap) ? result.sourceMap : []
  const sourceRanges: any[] = Array.isArray(result?.sourceRanges)
    ? result.sourceRanges
    : []
  const boxes: any[] = Array.isArray(result?.badBoxes) ? result.badBoxes : []
  const textLines: any[] = Array.isArray(result?.text?.lines)
    ? result.text.lines.filter((line: any) => typeof line?.text === 'string')
    : []

  const pdfImages = getPdfImages(result)
  const isClean = boxes.length === 0

  const pageLabel = t('ai_assist_tool_pdf_page_label', {
    page,
    defaultValue: `Page ${page}`,
  })
  const pageTitle = pageCount
    ? t('ai_assist_tool_pdf_page_of', {
        page,
        count: pageCount,
        defaultValue: `Page ${page} of ${pageCount}`,
      })
    : pageLabel

  return (
    <div className="ai-assist-tool-detail-outline ai-assist-tool-detail-pdf-page">
      <PdfDetailHeader parts={[pageTitle, regionLabel, sizeText]} />

      {zoomed && (
        <div className="ai-assist-outline-class">
          {t('ai_assist_tool_pdf_zoomed_on', 'Zoomed on')}{' '}
          <FileLink
            path={focus.path}
            line={focus.line}
            openFile={openFile}
          >
            {`${focus.path}:${lineSpan(focus.line, focus.endLine)}`}
          </FileLink>
          {continuesOn.length > 0 && (
            <>
              {' · '}
              {t('ai_assist_tool_pdf_continues_on', {
                count: continuesOn.length,
                pagesWord,
                pages: continuesOn.join(', '),
                defaultValue: `continues on ${pagesWord} ${continuesOn.join(', ')}`,
              })}
            </>
          )}
        </div>
      )}

      {result?.note && (
        <div className="ai-assist-tool-detail-note">{result.note}</div>
      )}

      <PdfPreviewThumbs
        images={pdfImages}
        title={pageLabel}
        downloadName={`pdf-page-${page}.png`}
      />

      {sourceRanges.length > 0 && (
        <div className="ai-assist-pdf-sources">
          <span className="ai-assist-pdf-sources-label">
            {t('ai_assist_tool_pdf_sources', 'Sources:')}
          </span>{' '}
          {sourceRanges.map((sr, idx) => (
            <span key={`${sr.path}:${sr.startLine}:${idx}`}>
              <FileLink
                path={sr.path}
                line={sr.startLine}
                openFile={openFile}
              >
                {`${sr.path}:${lineSpan(sr.startLine, sr.endLine)}`}
              </FileLink>
              {idx < sourceRanges.length - 1 ? ', ' : ''}
            </span>
          ))}
        </div>
      )}

      {rows.map((row: any, idx: number) => (
        <div
          key={`${row.path}:${row.line}:${idx}`}
          className="ai-assist-outline-section"
        >
          <span className="ai-assist-outline-line">
            {t('ai_assist_tool_pdf_at_percent', {
              y: row.y,
              defaultValue: `At ${row.y}%:`,
            })}
          </span>
          <FileLink path={row.path} line={row.line} openFile={openFile} />
        </div>
      ))}

      {boxes.length > 0 && (
        <div className="ai-assist-tool-detail-log">
          {boxes.map((box: any, idx: number) => (
            <CompileLogEntry
              key={`box-${box.path ?? ''}:${box.line ?? 0}:${idx}`}
              entry={{ file: box.path, line: box.line, message: box.message }}
              level="warning"
              openFile={openFile}
            />
          ))}
        </div>
      )}

      {textLines.length > 0 && (
        <>
          <div className="ai-assist-outline-class">
            {t('ai_assist_tool_pdf_text_heading', 'Text on the page')}
          </div>
          {textLines.map((line: any, idx: number) => (
            <div
              key={`text-${line.y}:${idx}`}
              className="ai-assist-outline-section"
            >
              <span className="ai-assist-outline-line">{line.y}%</span>
              <span className="ai-assist-pdf-text-line">{line.text}</span>
            </div>
          ))}
          {result?.text?.truncated && (
            <div className="ai-assist-tool-detail-note">
              {t(
                'ai_assist_tool_pdf_text_truncated',
                'Only part of the text is shown'
              )}
            </div>
          )}
        </>
      )}

      {isClean && rows.length === 0 && !zoomed && !result?.note && (
        <div className="ai-assist-tool-detail-success">
          ✓{' '}
          {t('ai_assist_tool_pdf_clean_page', {
            page,
            defaultValue: `Page ${page} rendered cleanly with no layout issues.`,
          })}
        </div>
      )}
    </div>
  )
}

function PdfOverviewDetail({
  result,
  openFile,
}: {
  result: any
  openFile: (path: string, line?: number) => void
}) {
  const { t } = useTranslation()

  const paper = result?.paper ?? {}
  const fonts = result?.fonts ?? {}
  const notEmbedded: string[] = Array.isArray(fonts.notEmbedded)
    ? fonts.notEmbedded
    : []
  const type3: string[] = Array.isArray(fonts.type3) ? fonts.type3 : []
  const size =
    typeof paper.width === 'number' && typeof paper.height === 'number'
      ? `${paper.width} × ${paper.height} mm`
      : undefined
  const pageCount =
    typeof result?.pageCount === 'number'
      ? t('ai_assist_tool_pdf_page_count', {
          count: result.pageCount,
          defaultValue: `${result.pageCount} page${result.pageCount === 1 ? '' : 's'}`,
        })
      : undefined
  const overviewTitle = t('ai_assist_tool_pdf_overview_title', 'PDF overview')
  const headerParts = [
    ...(result?.mixedSizes
      ? [t('ai_assist_tool_pdf_mixed_sizes', 'Mixed page sizes')]
      : [paper.name, paper.orientation, size]),
    pageCount,
  ].filter(Boolean)

  const overviewImages = getPdfImages(result)
  const pages: any[] = Array.isArray(result?.pages) ? result.pages : []

  return (
    <div className="ai-assist-tool-detail-outline ai-assist-tool-detail-pdf-overview">
      <PdfDetailHeader
        parts={headerParts.length > 0 ? headerParts : [overviewTitle]}
      />

      <PdfPreviewThumbs
        images={overviewImages}
        title={overviewTitle}
        downloadName="pdf-overview.png"
      />

      {notEmbedded.length > 0 && (
        <div className="ai-assist-pdf-warning">
          {t('ai_assist_tool_pdf_fonts_not_embedded', {
            fonts: notEmbedded.join(', '),
            defaultValue: `Fonts not embedded: ${notEmbedded.join(', ')}`,
          })}
        </div>
      )}
      {type3.length > 0 && (
        <div className="ai-assist-pdf-warning">
          {t('ai_assist_tool_pdf_fonts_type3', {
            fonts: type3.join(', '),
            defaultValue: `Type 3 fonts: ${type3.join(', ')}`,
          })}
        </div>
      )}

      {pages.length > 0 ? (
        <div className="ai-assist-pdf-pages-list">
          {pages.map((page: any, idx: number) => (
            <PdfOverviewPage
              key={`pdf-page-${page?.page ?? ''}:${idx}`}
              page={page}
              openFile={openFile}
            />
          ))}
        </div>
      ) : (
        <div className="ai-assist-tool-detail-success">
          ✓{' '}
          {t(
            'ai_assist_tool_pdf_all_clean',
            'All pages compiled cleanly with no layout issues detected.'
          )}
        </div>
      )}
    </div>
  )
}

// Some stored results have only the model-facing error, without an error code.
function serverToolError(error: string, t: TranslateFn) {
  if (error.startsWith('The server did not answer in time. If this call changes a file or a comment,')) {
    return t('ai_assist_tool_server_timeout')
  }
  const http = /^The server could not complete this call \(HTTP (\d{3})\)\. If this call changes a file or a comment,/.exec(error)
  if (http) return t('ai_assist_tool_server_http', { status: http[1] })
}

function fileOperationError(
  tool: string,
  status: unknown,
  error: string,
  t: TranslateFn,
  renamedFrom?: string
) {
  if (tool === 'rename_symbol' && typeof renamedFrom === 'string') {
    const prefix = `${renamedFrom} is only in files that rename_symbol does not change. Change these lines with edit_file: `
    if (error.startsWith(prefix) && error.endsWith('.')) {
      const label = t('ai_assist_rename_manual', { name: renamedFrom })
      const lines = error.slice(prefix.length, -1).replace(/, and (\d+) more$/, (_, n) =>
        ` ${t('ai_assist_tool_more_count', { count: Number(n) })}`
      )
      return `${label} ${lines}`
    }
  }
  if (status === 'drifted') return t('ai_assist_tool_file_drifted')
  if (status === 'cancelled') return t('ai_assist_tool_file_cancelled')
  if (status === 'rejected') {
    if (error.startsWith('The user declined an edit earlier in this turn')) {
      return t('ai_assist_tool_change_blocked')
    }
    if (error.startsWith('Not run: the user ')) {
      return t('ai_assist_tool_file_skipped')
    }
  }
  if (error.startsWith('The storage of the project did not answer. Nothing was changed.')) {
    return t('ai_assist_tool_storage_unavailable')
  }
  const outdated = /^(.+) cannot be changed: the editor holds an older copy of it than the server's storage,/.exec(error)
  if (outdated) {
    return t('ai_assist_tool_file_outdated', { path: outdated[1] })
  }
  const unsaved = /^The change is in (.+), but the server could not save it to storage\./.exec(error)
  if (unsaved) {
    return t('ai_assist_tool_file_unsaved', { path: unsaved[1] })
  }
  if (error.startsWith('Cannot save a restorable checkpoint.')) {
    if (error.includes('start a new chat')) {
      return t('ai_assist_tool_checkpoint_chat')
    }
    if (error.includes('document access')) {
      return t('ai_assist_tool_checkpoint_access')
    }
    return t('ai_assist_tool_checkpoint_failed')
  }
  if (error.startsWith('Renaming symbols is turned off for this account.')) {
    return t('ai_assist_rename_disabled')
  }
  if (error === 'The new name is the same as the old one.') {
    return t('ai_assist_rename_unchanged')
  }
  const afterEnd = /^That edit would put new text after (\\end\{document\}) in (.+), where LaTeX ignores it\./.exec(error)
  if (afterEnd) {
    return t('ai_assist_edit_after_document', {
      command: afterEnd[1],
      path: afterEnd[2],
    })
  }
  const chunk = /^That edit puts Markdown text inside a code chunk of (.+)\. The chunk closes on line (\d+):/.exec(error)
  if (chunk) {
    return t('ai_assist_edit_inside_code', { path: chunk[1], line: chunk[2] })
  }
  const numbered = /^newText still has the line numbers of the context \(the line "(.*)"\)\. The "N: "/.exec(error)
  if (numbered) {
    return t('ai_assist_edit_line_numbers', { example: numbered[1] })
  }
  if (error === 'This change could not be checked, so it was not made.') {
    return t('ai_assist_tool_change_unchecked')
  }
  if (/^The arguments of this \w+ call were not /.test(error)) {
    return t('ai_assist_tool_file_invalid_arguments')
  }
  if (tool === 'move_file' || tool === 'delete_file') {
    const known = filePathError(error, t)
    if (known !== error) return known
  }
}

/** What a declined change says to the user, not what the model was told. */
function rejectionText(message: unknown, t: TranslateFn) {
  if (typeof message === 'string' && message.startsWith('Not proposed: ')) {
    return message.startsWith('Not proposed: the user rejected')
      ? t('ai_assist_tool_change_blocked')
      : t('ai_assist_tool_file_skipped')
  }
  return t('ai_assist_tool_change_declined')
}

/**
 * A failed call, in the user's words. A tool's error text is written for the
 * model, so one that is not known here is never shown.
 */
function failureText(call: ToolCallRecord, result: any, t: TranslateFn) {
  const args = (call.args ?? {}) as any
  const error: string =
    typeof result?.error === 'string'
      ? result.error
      : typeof result === 'string'
        ? result
        : ''
  if (
    FILE_OPERATION_TOOLS.has(call.name) ||
    ['edit_file', 'create_file', 'add_review'].includes(call.name)
  ) {
    const known = fileOperationError(call.name, result?.status, error, t, args.from)
    if (known) return known
  }
  if (call.name === 'search_library') {
    if (error === "Parameter 'query' is required.") {
      return t('ai_assist_library_query_required')
    }
    if (
      result?.status === 'denied' &&
      error === 'The user has no Library of references on this site. Do not search it again.'
    ) {
      return t('ai_assist_library_unavailable')
    }
  }
  if (result?.status === 'drifted') return t('ai_assist_tool_file_drifted')
  if (result?.status === 'noMatch' || error.startsWith('Could not find target text in ')) {
    return t('ai_assist_tool_edit_not_found', { path: args.path })
  }
  if (result?.status === 'ambiguous') {
    return t('ai_assist_tool_edit_ambiguous', { path: args.path })
  }
  const missing = /^File not found: (.+?)\. Use /.exec(error)
  if (missing) return t('ai_assist_file_missing', { path: missing[1] })
  const exists = /^(.+?) already exists[.,]/.exec(error)
  if (exists) return t('ai_assist_file_path_exists', { path: exists[1] })
  if (result?.status === 'denied') return t('ai_assist_tool_unavailable')
  return t('ai_assist_tool_execution_failed', 'The tool execution failed.')
}

export const ToolCallDetailView: FC<{ call: ToolCallRecord }> = ({ call }) => {
  const { t } = useTranslation()
  const args = (call.args ?? {}) as any
  const rawResult = useMemo(() => cleanStoredResult(call.result), [call.result])
  const result = rawResult as any
  const openFile = useOpenFileInEditor()

  if (result?.status === 'rejected' && result.revise === true &&
      call.name !== 'edit_file' && call.name !== 'create_file') {
    return <div className="ai-assist-tool-detail-note">
      <strong>{t('ai_assist_user_reason', 'User note:')}</strong>{' '}{result.note}
    </div>
  }

  if (call.name === 'web_fetch') {
    const outcome = webPermissionOutcome(result)
    if (outcome) return (
      <div className="ai-assist-web-detail">
        {args.url && <PageAddress url={args.url} />}
        <div>{outcome === 'stopped'
          ? t('ai_assist_web_fetch_stopped_detail', 'The run stopped before the page was opened.')
          : t('ai_assist_web_fetch_declined_detail', 'Permission to open this page was declined.')}</div>
      </div>
    )
  }

  if (result?.status === 'keepPlanning') {
    return (
      <div className="ai-assist-tool-detail-note">
        {result.note ? (
          <>
            <strong>{t('ai_assist_user_reason', 'User note:')}</strong>{' '}
            {result.note}
          </>
        ) : (
          t('ai_assist_plan_keep_planning', 'No, keep planning')
        )}
      </div>
    )
  }

  // Never asked about: another call of the same step was declined
  if (
    result?.status === 'rejected' &&
    typeof result.error === 'string' &&
    result.error.startsWith('Not run: the user ') &&
    !FILE_OPERATION_TOOLS.has(call.name) &&
    !['edit_file', 'create_file', 'add_review'].includes(call.name)
  ) {
    return (
      <div className="ai-assist-tool-detail-note">
        {t(
          'ai_assist_tool_call_skipped',
          'This step was skipped because you responded to an earlier request.'
        )}
      </div>
    )
  }

  // A declined call. A file change shows its diff instead, below
  if (
    result?.status === 'rejected' &&
    result.revise !== true &&
    !['edit_file', 'create_file', 'add_review'].includes(call.name) &&
    (!result.error || isConnectorToolName(call.name))
  ) {
    return (
      <div className="ai-assist-tool-detail-note">
        {rejectionText(result.message, t)}
        {result.note && (
          <div>
            <strong>{t('ai_assist_user_reason', 'User note:')}</strong>{' '}
            {result.note}
          </div>
        )}
      </div>
    )
  }

  if (typeof result?.error === 'string') {
    const message = serverToolError(result.error, t)
    if (message) {
      return (
        <div className="ai-assist-tool-detail-error" role="alert">
          ✗ {message}
        </div>
      )
    }
  }

  if (
    (call.name === 'web_search' || call.name === 'web_fetch') &&
    (call.isError || result?.error)
  ) {
    return <WebToolError call={call} result={result} />
  }

  // A connector's tool, and the reader for its long results
  if (isConnectorToolName(call.name)) {
    return <McpToolDetail call={call} result={rawResult} />
  }

  const isFileOperation = FILE_OPERATION_TOOLS.has(call.name)
  // The editor's own tools report a failure as a status with a message
  const failedInEditor =
    typeof result?.message === 'string' &&
    ['error', 'drifted', 'timeout'].includes(result.status)

  if (call.isError || result?.error || failedInEditor) {
    return (
      <div className="ai-assist-tool-detail-error" role="alert">
        ✗ {failureText(call, result, t)}
      </div>
    )
  }

  if (
    (isFileOperation && result?.status === FILE_OPERATION_TOOLS.get(call.name)) ||
    (call.name === 'search_library' && result?.status === 'ok')
  ) {
    return <FileOperationDetail call={call} result={result} />
  }

  // 1. read_file
  if (call.name === 'read_file') {
    const rawLines = Array.isArray(result?.lines)
      ? result.lines
      : typeof result?.content === 'string'
        ? result.content.split('\n')
        : null

    if (rawLines && rawLines.length > 0) {
      const startLine =
        typeof result?.from === 'number'
          ? result.from
          : typeof args?.from === 'number'
            ? args.from
            : 1
      return (
        <div className="ai-assist-tool-detail-code">
          <CodeView
            lines={rawLines}
            startLine={startLine}
            onLineClick={line => args.path && openFile(args.path, line)}
          />
          {result?.truncated && (
            <div className="ai-assist-tool-detail-note">
              {t('ai_assist_tool_read_lines_of', {
                from: result.from ?? 1,
                to: result.to ?? '',
                total: result.totalLines ?? '',
              })}
            </div>
          )}
        </div>
      )
    }

    if (args.path) {
      return (
        <div className="ai-assist-tool-detail-code">
          <div className="ai-assist-tool-detail-note">
            {t('ai_assist_tool_file_label')}{' '}
            <span
              role="button"
              tabIndex={0}
              className="ai-assist-file-link"
              onClick={() => openFile(args.path, args.from)}
              onKeyDown={e =>
                e.key === 'Enter' && openFile(args.path, args.from)
              }
            >
              {args.path}
            </span>{' '}
            {args.from
              ? t('ai_assist_tool_line_range', {
                  from: args.from,
                  to: args.to ?? '',
                })
              : ''}
          </div>
        </div>
      )
    }
  }

  // 2. edit_file, and add_review: the same change, saved as a tracked one
  if (call.name === 'edit_file' || call.name === 'add_review') {
    const oldText = args.oldText ?? args.old_text ?? args.old_string ?? ''
    const newText = args.newText ?? args.new_text ?? args.new_string ?? ''
    // Unknown for a declined edit that quoted its text: no number is shown
    const line = Number(result?.startLine ?? args?.from ?? args?.startLine)
    const startLine = line > 0 ? line : null

    if (oldText || newText) {
      return (
        <DiffResultView
          call={call}
          result={result}
          args={args}
          oldText={oldText}
          newText={newText}
          startLine={startLine}
        />
      )
    }
  }

  // 3. create_file
  if (call.name === 'create_file') {
    return (
      <DiffResultView
        call={call}
        result={result}
        args={args}
        oldText=""
        newText={args.content ?? ''}
        startLine={1}
      />
    )
  }

  // 4. list_files: clean list of project files with lines/size
  if (call.name === 'list_files') {
    const files: any[] = Array.isArray(result)
      ? result
      : Array.isArray(result?.files)
        ? result.files
        : []

    if (files.length > 0) {
      return (
        <div className="ai-assist-tool-detail-files">
          {files.map((file: any, idx: number) => (
            <div key={file.path || idx} className="ai-assist-file-row">
              <FileLink path={file.path} openFile={openFile}>
                {file.path}
              </FileLink>
              <span className="ai-assist-file-meta">
                {file.lines != null
                  ? t('ai_assist_rewind_line_count', { count: file.lines })
                  : file.size != null
                    ? `${Math.max(1, Math.round(file.size / 1024))} KB`
                    : file.type}
              </span>
            </div>
          ))}
        </div>
      )
    }
  }

  // 5. get_outline: clean section hierarchy with line numbers
  if (call.name === 'get_outline' || call.name === 'outline_project') {
    const sections: any[] = Array.isArray(result?.sections)
      ? result.sections
      : []
    const packages: string[] = Array.isArray(result?.packages)
      ? result.packages
      : []

    if (sections.length > 0 || packages.length > 0) {
      return (
        <div className="ai-assist-tool-detail-outline">
          {result?.documentClass && (
            <div className="ai-assist-outline-class">
              {t('ai_assist_tool_document_class', 'Document class:')}{' '}
              <code>{result.documentClass}</code>
            </div>
          )}
          {sections.map((sec: any, idx: number) => (
            <div
              key={`${sec.path ?? ''}:${sec.line ?? 0}:${idx}`}
              className="ai-assist-outline-section"
              style={{
                paddingLeft: `${Math.max(0, (sec.level ?? 1) - 1) * 12}px`,
              }}
            >
              <span className="ai-assist-outline-line">
                {t('ai_assist_tool_line_prefix', 'Line __line__:', {
                  line: sec.line,
                })}
              </span>
              <span
                role="button"
                tabIndex={0}
                className="ai-assist-file-link"
                onClick={() => openFile(sec.path, sec.line)}
                onKeyDown={e =>
                  (e.key === 'Enter' || e.key === ' ') &&
                  openFile(sec.path, sec.line)
                }
              >
                {sec.title}
              </span>
            </div>
          ))}
          {packages.length > 0 && (
            <div className="ai-assist-outline-packages">
              {t('ai_assist_tool_packages_prefix', 'Packages:')}{' '}
              {packages.slice(0, 10).join(', ')}
              {packages.length > 10
                ? ` ${t('ai_assist_tool_more_count', '+__count__ more', {
                    count: packages.length - 10,
                  })}`
                : ''}
            </div>
          )}
        </div>
      )
    }
  }

  // 6. compile_project & get_compile_result
  if (
    call.name === 'compile_project' ||
    call.name === 'get_compile_result' ||
    call.name === 'get_compile_log'
  ) {
    const errors = Array.isArray(result?.errors) ? result.errors : []
    const warnings = Array.isArray(result?.warnings) ? result.warnings : []

    if (errors.length > 0 || warnings.length > 0) {
      return (
        <div className="ai-assist-tool-detail-log">
          {errors.map((err: any, idx: number) => (
            <CompileLogEntry
              key={`err-${err.file ?? ''}:${err.line ?? 0}:${idx}`}
              entry={err}
              level="error"
              openFile={openFile}
            />
          ))}
          {warnings.slice(0, 5).map((warn: any, idx: number) => (
            <CompileLogEntry
              key={`warn-${warn.file ?? ''}:${warn.line ?? 0}:${idx}`}
              entry={warn}
              level="warning"
              openFile={openFile}
            />
          ))}
        </div>
      )
    }

    if (result?.status === 'still-building') {
      return (
        <div className="ai-assist-tool-detail-note">
          {t('ai_assist_tool_build_wait_ended', 'Stopped waiting; the build may still be running. Check the editor later.')}
        </div>
      )
    }

    if (result?.status === 'success') {
      return (
        <div className="ai-assist-tool-detail-success">
          ✓{' '}
          {t(
            'ai_assist_tool_compiled_cleanly',
            'Compiled successfully with 0 errors and 0 warnings.'
          )}
        </div>
      )
    }

    if (result?.status === 'none') {
      return (
        <div className="ai-assist-tool-detail-note">
          {t(
            'ai_assist_tool_no_compile_log',
            'No previous compile log available.'
          )}
        </div>
      )
    }
  }

  // 6b. view_compiled_pdf_page: which source lines the page shows, thumbnail preview,
  // the block it was zoomed on, its bad boxes, and any text read from it.
  if (
    call.name === 'view_compiled_pdf_page' &&
    (typeof result?.page === 'number' ||
      typeof args?.page === 'number' ||
      typeof args?.line === 'number' ||
      typeof args?.path === 'string')
  ) {
    return (
      <PdfPageDetail
        result={result}
        args={args}
        openFile={openFile}
      />
    )
  }

  // 6c. view_compiled_pdf_overview: overview thumbnails, the paper and any font problems,
  // then each page's source and what it flags
  if (
    call.name === 'view_compiled_pdf_overview' &&
    (Array.isArray(result?.pages) ||
      result?.pageCount != null ||
      args?.fromPage != null)
  ) {
    return (
      <PdfOverviewDetail
        result={result}
        openFile={openFile}
      />
    )
  }

  // 6d. search_compiled_pdf: each match, where it sits, and its source
  if (call.name === 'search_compiled_pdf' && Array.isArray(result?.matches)) {
    const matches: any[] = result.matches
    const query: string =
      typeof result.query === 'string'
        ? result.query
        : typeof args.query === 'string'
          ? args.query
          : ''
    if (matches.length === 0) {
      return (
        <div className="ai-assist-tool-detail-outline">
          <PdfDetailHeader
            parts={[
              t('ai_assist_tool_pdf_search_none', {
                query,
                defaultValue: `No matches for "${query}"`,
              }),
            ]}
          />
        </div>
      )
    }
    const total =
      typeof result.matchCount === 'number' ? result.matchCount : matches.length
    // The pages the shown matches fall on, as one range
    let firstPage = Infinity
    let lastPage = -Infinity
    let n = 0
    for (const match of matches) {
      if (typeof match?.page === 'number') {
        if (match.page < firstPage) firstPage = match.page
        if (match.page > lastPage) lastPage = match.page
        n++
      }
    }
    const pagesLabel =
      n === 0
        ? undefined
        : firstPage === lastPage
          ? t('ai_assist_tool_pdf_search_page', {
              page: firstPage,
              defaultValue: `page ${firstPage}`,
            })
          : t('ai_assist_tool_pdf_search_pages', {
              first: firstPage,
              last: lastPage,
              defaultValue: `pages ${firstPage}–${lastPage}`,
            })
    return (
      <div className="ai-assist-tool-detail-outline">
        <PdfDetailHeader
          parts={[
            t('ai_assist_tool_pdf_search_matches', {
              count: total,
              query,
              defaultValue: `${total} ${total === 1 ? 'match' : 'matches'} for "${query}"`,
            }),
            pagesLabel,
          ]}
        />
        <div className="ai-assist-tool-detail-search">
          {matches.map((match: any, idx: number) => {
            const context =
              typeof match?.context === 'string'
                ? match.context
                : typeof match?.text === 'string'
                  ? match.text
                  : ''
            const line = match?.line ?? undefined
            return (
              <div
                key={`pdf-match-${match?.page}:${match?.y}:${idx}`}
                className="ai-assist-search-hit"
              >
                <span className="ai-assist-search-loc">
                  {t('ai_assist_tool_pdf_page_badge', {
                    page: match?.page,
                    defaultValue: `p${match?.page}`,
                  })}
                  {typeof match?.y === 'number' ? ` · ${match.y}%` : ''}
                </span>
                {typeof match?.path === 'string' && (
                  <FileLink
                    path={match.path}
                    line={line}
                    openFile={openFile}
                  />
                )}
                <span className="ai-assist-search-text">
                  {highlightQuery(context, query)}
                </span>
              </div>
            )
          })}
          {result.truncated && (
            <div className="ai-assist-tool-detail-note">
              {t('ai_assist_tool_pdf_search_showing', {
                count: total,
                shown: matches.length,
                defaultValue: `showing ${matches.length} of ${total}`,
              })}
            </div>
          )}
        </div>
      </div>
    )
  }

  // 6e. resolve_pdf_block: the block's page and the source lines it came from
  if (call.name === 'resolve_pdf_block') {
    return <PdfBlockDetail result={result} args={args} openFile={openFile} />
  }

  // 6f. diff_compiled_pdf: what each page changed since the build before
  if (call.name === 'diff_compiled_pdf') {
    return <PdfDiffDetail result={result} />
  }

  // 6g. inspect_compiled_style: the measured style, and how it differs
  if (
    call.name === 'inspect_compiled_style' &&
    result?.style &&
    typeof result.style === 'object'
  ) {
    return <PdfStyleDetail result={result} />
  }

  // 6h. highlight_in_pdf: what was highlighted in the user's viewer
  if (call.name === 'highlight_in_pdf') {
    return (
      <PdfHighlightDetail result={result} args={args} openFile={openFile} />
    )
  }

  // 7. search_text
  if (call.name === 'search_text' || call.name === 'search_project') {
    const hits = Array.isArray(result?.hits) ? result.hits : []
    if (hits.length > 0) {
      return (
        <div className="ai-assist-tool-detail-search">
          {hits.map((hit: any, idx: number) => {
            if (typeof hit === 'string') {
              return (
                <div key={idx} className="ai-assist-search-hit">
                  {hit}
                </div>
              )
            }
            return (
              <div key={idx} className="ai-assist-search-hit">
                <span
                  role="button"
                  tabIndex={0}
                  className="ai-assist-file-link"
                  onClick={() => openFile(hit.path, hit.line)}
                  onKeyDown={e =>
                    e.key === 'Enter' && openFile(hit.path, hit.line)
                  }
                >
                  {hit.path}:{hit.line ?? '?'}
                </span>
                <span className="ai-assist-search-text">{hit.text}</span>
              </div>
            )
          })}
        </div>
      )
    }
    return (
      <div className="ai-assist-tool-detail-note">
        {t(
          'ai_assist_tool_no_matches_for_query',
          'No matches found for "__query__".',
          { query: args.query }
        )}
      </div>
    )
  }

  // 8. get_references
  if (
    (call.name === 'get_references' || call.name === 'list_references') &&
    result
  ) {
    return <ReferencesDetail result={result} openFile={openFile} />
  }

  // 9. web_search: the results as rows, like Claude.ai's search card
  if (call.name === 'web_search' && Array.isArray(result?.results)) {
    return (
      <div className="ai-assist-web-detail">
        {result.relaxed && (
          <div className="ai-assist-web-note">
            {t(
              'ai_assist_web_search_relaxed',
              'Nothing matched the date or news filter, so these are unfiltered results.'
            )}
          </div>
        )}
        {result.liveSearchFailed && (
          <div className="ai-assist-web-note">
            {t(
              'ai_assist_web_search_live_failed',
              'The live search failed. These are pages read earlier.'
            )}
          </div>
        )}
        {result.results.length === 0 ? (
          !result.liveSearchFailed && (
            <div className="ai-assist-web-note">
              {t('ai_assist_web_search_empty', 'No results.')}
            </div>
          )
        ) : (
          result.results.map((entry: any, idx: number) => (
            <WebPageRow
              key={`${entry.url}-${idx}`}
              url={entry.url}
              title={entry.title}
              hint={
                [entry.title, entry.published].filter(Boolean).join(' · ') ||
                undefined
              }
            />
          ))
        )}
      </div>
    )
  }

  // 10. web_fetch: the page read, and which part of it
  if (call.name === 'web_fetch') {
    const url =
      (typeof result?.url === 'string'
        ? result.url
        : typeof args?.url === 'string'
          ? args.url
          : '') || ''
    const notes = result ? webFetchNotes(result) : []
    const hasMatches =
      Array.isArray(result?.matches) && result.matches.length > 0
    const hasContent =
      typeof result?.content === 'string' && result.content.trim().length > 0
    const hasText =
      typeof result?.text === 'string' && result.text.trim().length > 0
    const outputText = hasContent
      ? result.content
      : hasText
        ? result.text
        : typeof result === 'string'
          ? result
          : null

    return (
      <div className="ai-assist-web-fetch-detail">
        <div className="ai-assist-web-fetch-header">
          {url ? (
            <PageAddress url={url} />
          ) : (
            <span className="ai-assist-web-fetch-url is-missing">
              {result?.title || t('ai_assist_web_fetch_no_url', 'Web page')}
            </span>
          )}
          {notes.length > 0 && (
            <HoverHint description={notes.map(note => note.title).join('\n')}>
              <span className="ai-assist-web-fetch-notes">
                {notes.map(note => (
                  <span key={note.label} className="ai-assist-web-fetch-note">
                    {note.label}
                  </span>
                ))}
              </span>
            </HoverHint>
          )}
        </div>
        <div className="ai-assist-web-fetch-box">
          {hasMatches ? (
            <div className="ai-assist-web-fetch-content">
              {result.matches.map((match: any, idx: number) => (
                <div key={`${match.heading ?? 'passage'}:${match.page ?? 0}:${idx}`} className="ai-assist-web-fetch-passage">
                  {(match.heading ||
                    (typeof match.page === 'number' &&
                      result?.totalPages > 1)) && (
                    <div className="ai-assist-web-fetch-heading">
                      {match.heading ||
                        t('ai_assist_web_fetch_passage', 'Passage')}
                      {typeof match.page === 'number' && result?.totalPages > 1
                        ? ` (${t('ai_assist_activity_connector_page', { page: match.page })})`
                        : ''}
                    </div>
                  )}
                  <MarkdownContent content={match.text || ''} baseUrl={url} />
                </div>
              ))}
            </div>
          ) : typeof result?.find === 'string' ? (
            <div className="ai-assist-web-note">
              {t(
                'ai_assist_tool_no_passages_mentioning',
                'No passages found mentioning "__query__".',
                { query: result.find }
              )}
            </div>
          ) : outputText ? (
            <div className="ai-assist-web-fetch-content">
              <MarkdownContent content={outputText} baseUrl={url} />
            </div>
          ) : (
            <div className="ai-assist-web-note">
              {t('ai_assist_web_no_content', 'No content available.')}
            </div>
          )}
        </div>
      </div>
    )
  }

  // 11. list_available_settings
  if (call.name === 'list_available_settings') {
    const options = result?.options ?? (typeof result === 'object' ? result : null)
    if (options) {
      return <ListAvailableSettingsDetail options={options} />
    }
  }

  // 12. get_project_settings
  if (call.name === 'get_project_settings') {
    const settings = result?.settings ?? (typeof result === 'object' ? result : null)
    if (settings) {
      return <GetProjectSettingsDetail settings={settings} openFile={openFile} />
    }
  }

  // 12b. comments, tracked changes and version history
  if (COLLABORATOR_TOOLS.has(call.name) && result) {
    return <CollaboratorDetail result={result} openFile={openFile} />
  }

  // 13. configure settings tools
  if (
    call.name === 'configure_appearance_settings' ||
    call.name === 'configure_editor_settings' ||
    call.name === 'configure_compiler_settings' ||
    call.name === 'configure_project_settings'
  ) {
    return <ConfigureSettingsDetail call={call} result={result} />
  }

  // Generic / fallback tool: show formatted key-values rather than an unstyled pre
  return <GenericToolDetail call={call} result={result} />
}

function ReferencesDetail({
  result,
  openFile,
}: {
  result: any
  openFile: (path: string, line?: number) => void
}) {
  const { t } = useTranslation()
  if (!result || typeof result !== 'object') return null
  const labels = Array.isArray(result.labels) ? result.labels : []
  const duplicateLabels = Array.isArray(result.duplicateLabels)
    ? result.duplicateLabels
    : []
  const duplicateBibKeys = Array.isArray(result.duplicateBibKeys)
    ? result.duplicateBibKeys
    : []
  const incompleteBibEntries = Array.isArray(result.incompleteBibEntries)
    ? result.incompleteBibEntries
    : []
  const refs = Array.isArray(result.refs) ? result.refs : []
  const citations = Array.isArray(result.citations) ? result.citations : []
  const bibKeys = Array.isArray(result.bibKeys) ? result.bibKeys : []

  const totalItems =
    labels.length +
    duplicateLabels.length +
    duplicateBibKeys.length +
    incompleteBibEntries.length +
    refs.length +
    citations.length +
    bibKeys.length

  if (totalItems === 0) {
    return (
      <div className="ai-assist-tool-detail-note">
        {t(
          'ai_assist_tool_no_refs_found',
          'No labels, references, or citations found in project.'
        )}
      </div>
    )
  }

  return (
    <div className="ai-assist-tool-detail-refs">
      {duplicateLabels.length > 0 && (
        <div className="ai-assist-refs-warning">
          <strong>{t('ai_assist_tool_duplicate_labels', 'Duplicate labels:')}</strong>{' '}
          {duplicateLabels.join(', ')}
        </div>
      )}

      {duplicateBibKeys.length > 0 && (
        <div className="ai-assist-refs-warning">
          <strong>
            {t('ai_assist_tool_duplicate_bib_keys', 'Duplicate bib keys:')}
          </strong>{' '}
          {duplicateBibKeys.join(', ')}
        </div>
      )}

      {incompleteBibEntries.length > 0 && (
        <div className="ai-assist-refs-section">
          <div className="ai-assist-refs-section-title">
            {t(
              'ai_assist_tool_incomplete_bib_entries',
              'Incomplete Bib Entries (__count__)',
              { count: incompleteBibEntries.length }
            )}
          </div>
          <div className="ai-assist-refs-list">
            {incompleteBibEntries.map((entry: any, idx: number) => (
              <div key={`inc-bib-${idx}`} className="ai-assist-ref-item is-unresolved">
                <span className="ai-assist-ref-cmd">@{entry.key}</span>
                <span
                  role="button"
                  tabIndex={0}
                  className="ai-assist-file-link"
                  onClick={() => entry.path && openFile(entry.path, entry.line)}
                  onKeyDown={e =>
                    e.key === 'Enter' &&
                    entry.path &&
                    openFile(entry.path, entry.line)
                  }
                >
                  {entry.path}:{entry.line ?? '?'}
                </span>
                {Array.isArray(entry.missing) && entry.missing.length > 0 && (
                  <span className="ai-assist-ref-badge unresolved">
                    {t('ai_assist_tool_missing_refs', {
                      refs: entry.missing.join(', '),
                    })}
                  </span>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {refs.length > 0 && (
        <div className="ai-assist-refs-section">
          <div className="ai-assist-refs-section-title">
            {t(
              'ai_assist_tool_cross_references',
              'Cross-References (__count__)',
              { count: refs.length }
            )}
          </div>
          <div className="ai-assist-refs-list">
            {refs.map((r: any, idx: number) => (
              <div
                key={`ref-${idx}`}
                className={`ai-assist-ref-item ${r.resolved ? 'is-resolved' : 'is-unresolved'}`}
              >
                <span className="ai-assist-ref-cmd">
                  \{r.command || 'ref'}&#123;{r.key}&#125;
                </span>
                <span
                  role="button"
                  tabIndex={0}
                  className="ai-assist-file-link"
                  onClick={() => r.path && openFile(r.path, r.line)}
                  onKeyDown={e =>
                    e.key === 'Enter' && r.path && openFile(r.path, r.line)
                  }
                >
                  {r.path}:{r.line ?? '?'}
                </span>
                <span
                  className={`ai-assist-ref-badge ${r.resolved ? 'resolved' : 'unresolved'}`}
                >
                  {r.resolved
                    ? t('ai_assist_tool_ref_ok', '✓ OK')
                    : t('ai_assist_tool_ref_unresolved', '✗ Unresolved')}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {citations.length > 0 && (
        <div className="ai-assist-refs-section">
          <div className="ai-assist-refs-section-title">
            {t('ai_assist_tool_citations', 'Citations (__count__)', {
              count: citations.length,
            })}
          </div>
          <div className="ai-assist-refs-list">
            {citations.map((c: any, idx: number) => (
              <div
                key={`cite-${idx}`}
                className={`ai-assist-ref-item ${c.resolved ? 'is-resolved' : 'is-unresolved'}`}
              >
                <span className="ai-assist-ref-cmd">
                  \{c.command || 'cite'}&#123;{c.key}&#125;
                </span>
                <span
                  role="button"
                  tabIndex={0}
                  className="ai-assist-file-link"
                  onClick={() => c.path && openFile(c.path, c.line)}
                  onKeyDown={e =>
                    e.key === 'Enter' && c.path && openFile(c.path, c.line)
                  }
                >
                  {c.path}:{c.line ?? '?'}
                </span>
                <span
                  className={`ai-assist-ref-badge ${c.resolved ? 'resolved' : 'unresolved'}`}
                >
                  {c.resolved
                    ? t('ai_assist_tool_ref_ok', '✓ OK')
                    : t('ai_assist_tool_ref_missing', '✗ Missing')}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {labels.length > 0 && (
        <div className="ai-assist-refs-section">
          <div className="ai-assist-refs-section-title">
            {t('ai_assist_tool_labels', 'Labels (__count__)', {
              count: labels.length,
            })}
          </div>
          <div className="ai-assist-refs-list">
            {labels.slice(0, 30).map((l: any, idx: number) => (
              <div key={`lbl-${idx}`} className="ai-assist-ref-item">
                <span className="ai-assist-ref-cmd">
                  \label&#123;{l.key}&#125;
                </span>
                <span
                  role="button"
                  tabIndex={0}
                  className="ai-assist-file-link"
                  onClick={() => l.path && openFile(l.path, l.line)}
                  onKeyDown={e =>
                    e.key === 'Enter' && l.path && openFile(l.path, l.line)
                  }
                >
                  {l.path}:{l.line ?? '?'}
                </span>
              </div>
            ))}
            {labels.length > 30 && (
              <div className="ai-assist-tool-detail-note">
                {t(
                  'ai_assist_tool_more_labels',
                  '+__count__ more labels',
                  { count: labels.length - 30 }
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {bibKeys.length > 0 && (
        <div className="ai-assist-refs-section">
          <div className="ai-assist-refs-section-title">
            {t(
              'ai_assist_tool_bibliography_entries',
              'Bibliography Entries (__count__)',
              { count: bibKeys.length }
            )}
          </div>
          <div className="ai-assist-refs-list">
            {bibKeys.slice(0, 30).map((b: any, idx: number) => (
              <div key={`bib-${idx}`} className="ai-assist-ref-item">
                <span className="ai-assist-ref-cmd">@{b.key}</span>
                <span
                  role="button"
                  tabIndex={0}
                  className="ai-assist-file-link"
                  onClick={() => b.path && openFile(b.path, b.line)}
                  onKeyDown={e =>
                    e.key === 'Enter' && b.path && openFile(b.path, b.line)
                  }
                >
                  {b.path}:{b.line ?? '?'}
                </span>
              </div>
            ))}
            {bibKeys.length > 30 && (
              <div className="ai-assist-tool-detail-note">
                {t('ai_assist_tool_more_entries', {
                  count: bibKeys.length - 30,
                })}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

function list<T = any>(val: unknown): T[] {
  return Array.isArray(val) ? (val as T[]) : []
}

function ListAvailableSettingsDetail({ options }: { options: any }) {
  const { t } = useTranslation()
  if (!options || typeof options !== 'object') return null
  const compilers: string[] = list(options.compilers)
  const imageNames: any[] = list(options.imageNames)
  const overallThemes: string[] = list(options.overallThemes)
  const editorThemes: string[] = Array.isArray(options.editorThemes)
    ? options.editorThemes.map((t: any) =>
        typeof t === 'string' ? t : t.name
      )
    : []
  const fontFamilies: any[] = list(options.fontFamilies)
  const editorModes: string[] = list(options.editorModes)
  const lineHeights: string[] = list(options.lineHeights)
  const spellCheckLanguages: any[] = list(options.spellCheckLanguages)
  const pdfViewers: string[] = options.pdfViewers || ['pdfjs', 'native']

  return (
    <div className="ai-assist-settings-detail">
      {compilers.length > 0 && (
        <div className="ai-assist-settings-group">
          <span className="ai-assist-settings-group-label">
            {t('ai_assist_settings_latex_compilers', 'LaTeX Compilers')}
          </span>
          <div className="ai-assist-settings-chips">
            {compilers.map(c => (
              <span key={c} className="ai-assist-settings-chip">
                {formatSettingValue('compiler', c, t)}
              </span>
            ))}
          </div>
        </div>
      )}

      {imageNames.length > 0 && (
        <div className="ai-assist-settings-group">
          <span className="ai-assist-settings-group-label">
            {t('ai_assist_settings_tex_live_versions', 'TeX Live Versions')}
          </span>
          <div className="ai-assist-settings-chips">
            {imageNames.map((img: any) => (
              <HoverHint key={img.imageName || img} description={img.imageDesc}>
                  <span className="ai-assist-settings-chip">
                    {img.imageDesc ||
                      formatSettingValue('imageName', img.imageName || img, t)}
                  </span>
              </HoverHint>
            ))}
          </div>
        </div>
      )}

      {editorThemes.length > 0 && (
        <div className="ai-assist-settings-group">
          <span className="ai-assist-settings-group-label">
            {t('ai_assist_settings_editor_syntax_themes', 'Editor Syntax Themes')}
          </span>
          <div className="ai-assist-settings-chips">
            {editorThemes.map(theme => (
              <span key={theme} className="ai-assist-settings-chip">
                {formatSettingValue('editorTheme', theme, t)}
              </span>
            ))}
          </div>
        </div>
      )}

      {overallThemes.length > 0 && (
        <div className="ai-assist-settings-group">
          <span className="ai-assist-settings-group-label">
            {t('ai_assist_settings_overall_themes', 'Overall Themes')}
          </span>
          <div className="ai-assist-settings-chips">
            {overallThemes.map(theme => (
              <span key={theme} className="ai-assist-settings-chip">
                {formatSettingValue('overallTheme', theme, t)}
              </span>
            ))}
          </div>
        </div>
      )}

      {editorModes.length > 0 && (
        <div className="ai-assist-settings-group">
          <span className="ai-assist-settings-group-label">
            {t('ai_assist_settings_keybinding_modes', 'Keybinding Modes')}
          </span>
          <div className="ai-assist-settings-chips">
            {editorModes.map(m => (
              <span key={m} className="ai-assist-settings-chip">
                {formatSettingValue('mode', m, t)}
              </span>
            ))}
          </div>
        </div>
      )}

      {fontFamilies.length > 0 && (
        <div className="ai-assist-settings-group">
          <span className="ai-assist-settings-group-label">
            {t('ai_assist_settings_code_fonts', 'Code Fonts')}
          </span>
          <div className="ai-assist-settings-chips">
            {fontFamilies.map((f: any) => (
              <HoverHint key={f.name || f} description={f.label}>
                  <span className="ai-assist-settings-chip">
                    {f.label || formatSettingValue('fontFamily', f.name || f, t)}
                  </span>
              </HoverHint>
            ))}
          </div>
        </div>
      )}

      {lineHeights.length > 0 && (
        <div className="ai-assist-settings-group">
          <span className="ai-assist-settings-group-label">
            {t('ai_assist_settings_line_spacing', 'Line Spacing')}
          </span>
          <div className="ai-assist-settings-chips">
            {lineHeights.map(lh => (
              <span key={lh} className="ai-assist-settings-chip">
                {formatSettingValue('lineHeight', lh, t)}
              </span>
            ))}
          </div>
        </div>
      )}

      {spellCheckLanguages.length > 0 && (
        <div className="ai-assist-settings-group">
          <span className="ai-assist-settings-group-label">
            {t('ai_assist_settings_spellcheck_languages', 'Spellcheck Languages')}
          </span>
          <div className="ai-assist-settings-chips">
            {spellCheckLanguages.slice(0, 14).map((lang: any) => (
              <span
                key={lang.code || lang}
                className="ai-assist-settings-chip"
              >
                {lang.name
                  ? `${lang.name} (${lang.code})`
                  : lang.code || lang}
              </span>
            ))}
            {spellCheckLanguages.length > 14 && (
              <span className="ai-assist-settings-chip-more">
                {t('ai_assist_tool_more_count', '+__count__ more', {
                  count: spellCheckLanguages.length - 14,
                })}
              </span>
            )}
          </div>
        </div>
      )}

      {pdfViewers.length > 0 && (
        <div className="ai-assist-settings-group">
          <span className="ai-assist-settings-group-label">
            {t('ai_assist_setting_pdf_viewer', 'PDF Viewer')}
          </span>
          <div className="ai-assist-settings-chips">
            {pdfViewers.map(v => (
              <span key={v} className="ai-assist-settings-chip">
                {formatSettingValue('pdfViewer', v, t)}
              </span>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}

function GetProjectSettingsDetail({
  settings,
  openFile,
}: {
  settings: any
  openFile: (path: string) => void
}) {
  const { t } = useTranslation()
  if (!settings || typeof settings !== 'object') return null
  const { compiler, appearance, editor, spelling, name, description } =
    settings

  return (
    <div className="ai-assist-settings-detail">
      {name && (
        <div className="ai-assist-settings-section-header">
          <strong>{t('ai_assist_settings_project_label', 'Project:')}</strong>{' '}
          {name}
          {description ? ` — ${description}` : ''}
        </div>
      )}

      {compiler && (
        <div className="ai-assist-settings-group">
          <span className="ai-assist-settings-group-label">
            {t('compiler', 'Compiler')}
          </span>
          <div className="ai-assist-settings-rows">
            <div className="ai-assist-settings-row">
              <span className="ai-assist-settings-key">
                {t('ai_assist_settings_compiler_label', 'Compiler:')}
              </span>
              <span className="ai-assist-settings-val">
                {formatSettingValue('compiler', compiler.compiler || 'pdflatex', t)}
              </span>
            </div>
            <div className="ai-assist-settings-row">
              <span className="ai-assist-settings-key">
                {t('ai_assist_settings_tex_live_label', 'TeX Live:')}
              </span>
              <span className="ai-assist-settings-val">
                {compiler.imageName
                  ? formatSettingValue('imageName', compiler.imageName, t)
                  : t('default', 'Default')}
              </span>
            </div>
            {compiler.rootDocPath && (
              <div className="ai-assist-settings-row">
                <span className="ai-assist-settings-key">
                  {t('ai_assist_settings_root_doc_label', 'Root Doc:')}
                </span>
                <span
                  role="button"
                  tabIndex={0}
                  className="ai-assist-file-link"
                  onClick={() => openFile(compiler.rootDocPath)}
                  onKeyDown={e =>
                    e.key === 'Enter' && openFile(compiler.rootDocPath)
                  }
                >
                  {compiler.rootDocPath}
                </span>
              </div>
            )}
            <div className="ai-assist-settings-row">
              <span className="ai-assist-settings-key">
                {t('ai_assist_settings_draft_mode_label', 'Draft Mode:')}
              </span>
              <span className="ai-assist-settings-val">
                {compiler.draft
                  ? t('enabled', 'Enabled')
                  : t('disabled', 'Disabled')}
              </span>
            </div>
            <div className="ai-assist-settings-row">
              <span className="ai-assist-settings-key">
                {t('ai_assist_settings_stop_on_error_label', 'Stop on Error:')}
              </span>
              <span className="ai-assist-settings-val">
                {compiler.stopOnFirstError
                  ? t('enabled', 'Enabled')
                  : t('disabled', 'Disabled')}
              </span>
            </div>
          </div>
        </div>
      )}

      {appearance && (
        <div className="ai-assist-settings-group">
          <span className="ai-assist-settings-group-label">
            {t('appearance', 'Appearance')}
          </span>
          <div className="ai-assist-settings-rows">
            <div className="ai-assist-settings-row">
              <span className="ai-assist-settings-key">
                {t('ai_assist_settings_overall_theme_label', 'Overall Theme:')}
              </span>
              <span className="ai-assist-settings-val">
                {formatSettingValue(
                  'overallTheme',
                  appearance.overallTheme || 'system',
                  t
                )}
              </span>
            </div>
            <div className="ai-assist-settings-row">
              <span className="ai-assist-settings-key">
                {t('ai_assist_settings_editor_theme_label', 'Editor Theme:')}
              </span>
              <span className="ai-assist-settings-val">
                {formatSettingValue(
                  'editorTheme',
                  appearance.editorTheme || 'textmate',
                  t
                )}
              </span>
            </div>
            <div className="ai-assist-settings-row">
              <span className="ai-assist-settings-key">
                {t('ai_assist_settings_font_size_label', 'Font Size:')}
              </span>
              <span className="ai-assist-settings-val">
                {appearance.fontSize ?? 12}px
              </span>
            </div>
            {appearance.fontFamily && (
              <div className="ai-assist-settings-row">
                <span className="ai-assist-settings-key">
                  {t('ai_assist_settings_font_family_label', 'Font Family:')}
                </span>
                <span className="ai-assist-settings-val">
                  {formatSettingValue('fontFamily', appearance.fontFamily, t)}
                </span>
              </div>
            )}
            {appearance.lineHeight && (
              <div className="ai-assist-settings-row">
                <span className="ai-assist-settings-key">
                  {t('ai_assist_settings_line_spacing_label', 'Line Spacing:')}
                </span>
                <span className="ai-assist-settings-val">
                  {formatSettingValue('lineHeight', appearance.lineHeight, t)}
                </span>
              </div>
            )}
            <div className="ai-assist-settings-row">
              <span className="ai-assist-settings-key">
                {t('ai_assist_settings_dark_mode_pdf_label', 'Dark Mode PDF:')}
              </span>
              <span className="ai-assist-settings-val">
                {appearance.darkModePdf
                  ? t('enabled', 'Enabled')
                  : t('disabled', 'Disabled')}
              </span>
            </div>
          </div>
        </div>
      )}

      {editor && (
        <div className="ai-assist-settings-group">
          <span className="ai-assist-settings-group-label">
            {t('ai_assist_settings_editor_behavior', 'Editor Behavior')}
          </span>
          <div className="ai-assist-settings-rows">
            <div className="ai-assist-settings-row">
              <span className="ai-assist-settings-key">
                {t('ai_assist_settings_keybindings_label', 'Keybindings:')}
              </span>
              <span className="ai-assist-settings-val">
                {formatSettingValue('mode', editor.mode || 'none', t)}
              </span>
            </div>
            <div className="ai-assist-settings-row">
              <span className="ai-assist-settings-key">
                {t('ai_assist_settings_auto_complete_label', 'Auto-complete:')}
              </span>
              <span className="ai-assist-settings-val">
                {editor.autoComplete ? t('on', 'On') : t('off', 'Off')}
              </span>
            </div>
            <div className="ai-assist-settings-row">
              <span className="ai-assist-settings-key">
                {t(
                  'ai_assist_settings_auto_close_brackets_label',
                  'Auto-close Brackets:'
                )}
              </span>
              <span className="ai-assist-settings-val">
                {editor.autoPairDelimiters ? t('on', 'On') : t('off', 'Off')}
              </span>
            </div>
            <div className="ai-assist-settings-row">
              <span className="ai-assist-settings-key">
                {t(
                  'ai_assist_settings_syntax_validation_label',
                  'Syntax Validation:'
                )}
              </span>
              <span className="ai-assist-settings-val">
                {editor.syntaxValidation ? t('on', 'On') : t('off', 'Off')}
              </span>
            </div>
            <div className="ai-assist-settings-row">
              <span className="ai-assist-settings-key">
                {t('ai_assist_settings_pdf_viewer_label', 'PDF Viewer:')}
              </span>
              <span className="ai-assist-settings-val">
                {formatSettingValue('pdfViewer', editor.pdfViewer || 'pdfjs', t)}
              </span>
            </div>
            <div className="ai-assist-settings-row">
              <span className="ai-assist-settings-key">
                {t('ai_assist_settings_math_preview_label', 'Math Preview:')}
              </span>
              <span className="ai-assist-settings-val">
                {editor.mathPreview ? t('on', 'On') : t('off', 'Off')}
              </span>
            </div>
          </div>
        </div>
      )}

      {spelling?.spellCheckLanguage && (
        <div className="ai-assist-settings-group">
          <span className="ai-assist-settings-group-label">
            {t('ai_assist_settings_spelling', 'Spelling')}
          </span>
          <div className="ai-assist-settings-rows">
            <div className="ai-assist-settings-row">
              <span className="ai-assist-settings-key">
                {t('ai_assist_settings_language_label', 'Language:')}
              </span>
              <span className="ai-assist-settings-val">
                {formatSettingValue(
                  'spellCheckLanguage',
                  spelling.spellCheckLanguage,
                  t
                )}
              </span>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

function ConfigureSettingsDetail({
  call,
  result,
}: {
  call: ToolCallRecord
  result: any
}) {
  const { t } = useTranslation()
  const args = (call.args ?? {}) as Record<string, any>
  const updated = (result?.updatedSettings ?? args) as Record<string, any>
  const keys = Object.keys(updated).filter(
    k =>
      k !== 'status' &&
      k !== 'message' &&
      !(k === 'rootDocId' && updated.rootDocPath)
  )
  // The result's own message is English, written for the model
  const message = t(
    'ai_assist_settings_updated',
    'Settings updated successfully.'
  )

  return (
    <div className="ai-assist-settings-detail">
      <div className="ai-assist-tool-detail-success">✓ {message}</div>
      {keys.length > 0 && (
        <div className="ai-assist-settings-rows">
          {keys.map(key => (
            <div key={key} className="ai-assist-settings-row">
              <span className="ai-assist-settings-key">
                {getSettingLabel(key, t)}:
              </span>
              <span className="ai-assist-settings-val">
                {formatSettingValue(key, updated[key], t)}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

function GenericToolDetail({
  call,
  result,
}: {
  call: ToolCallRecord
  result: any
}) {
  const { t } = useTranslation()
  const callArgsObj =
    call.args && typeof call.args === 'object' && !Array.isArray(call.args)
      ? (call.args as Record<string, unknown>)
      : null
  const hasArgs = Boolean(callArgsObj && Object.keys(callArgsObj).length > 0)
  const resultObj =
    result && typeof result === 'object' && !Array.isArray(result)
      ? (result as Record<string, unknown>)
      : null
  const hasResult = Boolean(resultObj && Object.keys(resultObj).length > 0)

  if (!hasArgs && !hasResult) {
    if (typeof result === 'string' && result.trim()) {
      return <div className="ai-assist-tool-detail-text">{result}</div>
    }
    return (
      <div className="ai-assist-tool-detail-note">
        {t('ai_assist_tool_no_additional_params', 'No additional parameters.')}
      </div>
    )
  }

  return (
    <div className="ai-assist-tool-detail-generic">
      {hasArgs && callArgsObj && (
        <div className="ai-assist-settings-rows">
          {Object.entries(callArgsObj).map(([k, v]) => (
            <div key={`arg-${k}`} className="ai-assist-settings-row">
              <span className="ai-assist-settings-key">{k}:</span>
              <span className="ai-assist-settings-val">
                {typeof v === 'object' ? JSON.stringify(v) : String(v)}
              </span>
            </div>
          ))}
        </div>
      )}
      {typeof result === 'string' && result.trim() && hasArgs && (
        <div className="ai-assist-tool-detail-text">{result}</div>
      )}
      {hasResult && resultObj && (
        <div className="ai-assist-settings-rows">
          {Object.entries(resultObj).map(([k, v]) => (
            <div key={`res-${k}`} className="ai-assist-settings-row">
              <span className="ai-assist-settings-key">{k}:</span>
              <span className="ai-assist-settings-val">
                {typeof v === 'object' ? JSON.stringify(v) : String(v)}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
