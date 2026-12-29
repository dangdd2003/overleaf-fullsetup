import { FC, useCallback, useLayoutEffect, useMemo, useRef } from 'react'
import i18next from 'i18next'
import { useTranslation } from 'react-i18next'
import { marked } from 'marked'
// Only the tooltip: all of Bootstrap would also handle the keys of the editor's menus
import Tooltip from 'bootstrap/js/dist/tooltip'
import { computePosition, flip, shift, size } from '@floating-ui/react'
import DOMPurify from 'dompurify'
import katex from 'katex'
import 'katex/dist/katex.min.css'
import { FLOATING_MARGIN } from '../../floating/editor-card'
import { placementSide } from '../../floating/use-floating-box'
import { useOpenFileInEditor } from '../../hooks/use-open-file'
import { useRevealLive, useStreamReveal } from '../../hooks/use-stream-reveal'
import { applyChunkFades, createFadeState, FadeState } from './stream-fade'
import {
  canHighlightCode,
  highlightCodeLines,
  useEditorHighlightStyle,
  useLoadedCodeLanguages,
  EDITOR_CODE_CLASS,
} from '../../hooks/use-editor-code-highlight'
import { useEditorThemeStyles } from '../../hooks/use-editor-theme-styles'
import {
  ensureTableSeparation,
  extractFootnotes,
  normalizeMarkdown,
  splitMarkdownBlocks,
  MATH_ENVIRONMENTS,
} from './markdown-repair'
import {
  faviconUrl,
  hostOf,
  siteName,
  WebSource,
  WebSources,
} from '../../agent/web-sources'

function insertSnippetIntoEditor(text: string): boolean {
  if (!text || typeof window === 'undefined') return false
  window.dispatchEvent(
    new CustomEvent('aiAssist:insertSnippet', { detail: { text } })
  )
  return true
}

function tableElementToLatex(tableEl: HTMLTableElement): string {
  const rows = Array.from(tableEl.querySelectorAll('tr'))
  if (rows.length === 0) return ''

  const tableData: string[][] = []
  let maxCols = 0

  for (const row of rows) {
    const cells = Array.from(row.querySelectorAll('th, td'))
    const rowData = cells.map(c => c.textContent?.trim() || '')
    if (rowData.length > maxCols) maxCols = rowData.length
    tableData.push(rowData)
  }

  if (maxCols === 0) return ''

  const colSpec = 'l'.repeat(maxCols)
  const lines: string[] = [
    '\\begin{table}[htbp]',
    '  \\centering',
    `  \\begin{tabular}{${colSpec}}`,
    '    \\toprule',
  ]

  let isFirstRow = true
  for (const row of tableData) {
    while (row.length < maxCols) row.push('')
    const escapedRow = row.map(cell => cell.replace(/([&%$#_{}])/g, '\\$1'))
    lines.push(`    ${escapedRow.join(' & ')} \\\\`)
    if (isFirstRow) {
      lines.push('    \\midrule')
      isFirstRow = false
    }
  }

  lines.push('    \\bottomrule')
  lines.push('  \\end{tabular}')
  lines.push('\\end{table}')

  return lines.join('\n')
}

function extractCodeText(block: Element | null): string {
  if (!block) return ''
  const dataCode = block.getAttribute('data-code')
  if (dataCode !== null && dataCode !== undefined) return dataCode
  const lines = block.querySelectorAll('.ai-assist-code-line-content')
  if (lines.length > 0) {
    return Array.from(lines)
      .map(line => line.textContent || '')
      .join('\n')
  }
  const codeEl = block.querySelector('pre > code') || block.querySelector('code')
  return codeEl?.textContent || ''
}

function renderCodeLinesHtml(code: string, lang: string): string {
  const lineSegments = lang ? highlightCodeLines(code, lang) : null
  const lineRows: Array<Array<{ text: string; className?: string }>> =
    lineSegments && lineSegments.length > 0
      ? lineSegments
      : code.split('\n').map(line => [{ text: line }])

  return lineRows
    .map((segments, index) => {
      const lineNo = index + 1
      const lineHtml = segments
        .map(s =>
          s.className
            ? `<span class="${s.className}">${escapeHtml(s.text)}</span>`
            : escapeHtml(s.text)
        )
        .join('')
      return `<span class="ai-assist-code-line"><span class="ai-assist-code-line-num" aria-hidden="true">${lineNo}</span><span class="ai-assist-code-line-content">${lineHtml || ' '}</span></span>`
    })
    .join('')
}

const COLUMN_RESIZER =
  '<span class="ai-assist-col-resizer" aria-hidden="true"></span>'
const ROW_RESIZER =
  '<span class="ai-assist-row-resizer" aria-hidden="true"></span>'
const TABLE_RESIZER_SELECTOR = '.ai-assist-col-resizer, .ai-assist-row-resizer'
const MIN_COLUMN_WIDTH = 48

/** Drags a column's right edge or a row's bottom edge. */
function startTableResize(handle: HTMLElement, down: PointerEvent) {
  const cell = handle.parentElement
  const table = cell?.closest('table')
  if (!(cell instanceof HTMLTableCellElement) || !table) return

  let resize: (delta: number) => void
  const isColumn = handle.classList.contains('ai-assist-col-resizer')
  if (isColumn) {
    const columns = Array.from(table.rows[0].cells)
    const index = cell.cellIndex
    if (!columns[index + 1]) return
    const widths = columns.map(column => column.getBoundingClientRect().width)
    const total = widths.reduce((sum, width) => sum + width, 0)
    if (!total) return
    const setWidth = (i: number, width: number) => {
      columns[i].style.width = `${(width / total) * 100}%`
    }
    // Preserve overflow for wide tables; fitting tables keep their fluid width.
    if (total > (table.parentElement?.clientWidth ?? total) + 1) {
      table.style.width = `${total}px`
    }
    columns.forEach((_, i) => setWidth(i, widths[i]))
    table.classList.add('is-sized')
    const left = widths[index]
    const right = widths[index + 1]
    resize = delta => {
      const shift = Math.max(
        Math.min(0, MIN_COLUMN_WIDTH - left),
        Math.min(delta, Math.max(0, right - MIN_COLUMN_WIDTH))
      )
      setWidth(index, left + shift)
      setWidth(index + 1, right - shift)
    }
  } else {
    const row = cell.parentElement as HTMLTableRowElement
    const startHeight = row.getBoundingClientRect().height
    // A row never gets shorter than its text
    resize = delta => {
      row.style.height = `${Math.max(0, startHeight + delta)}px`
    }
  }

  handle.setPointerCapture(down.pointerId)
  table.classList.add('is-resizing')
  const move = (e: PointerEvent) =>
    resize(isColumn ? e.clientX - down.clientX : e.clientY - down.clientY)
  const end = () => {
    handle.removeEventListener('pointermove', move)
    handle.removeEventListener('pointerup', end)
    handle.removeEventListener('pointercancel', end)
    table.classList.remove('is-resizing')
  }
  handle.addEventListener('pointermove', move)
  handle.addEventListener('pointerup', end)
  handle.addEventListener('pointercancel', end)
}

/** Gives the column widths, or one row's height, back to the browser. */
function resetTableSize(handle: HTMLElement) {
  const table = handle.closest('table')
  if (!table) return
  if (handle.classList.contains('ai-assist-row-resizer')) {
    handle.closest('tr')?.style.removeProperty('height')
    return
  }
  table.classList.remove('is-sized')
  table.style.removeProperty('width')
  for (const cell of Array.from(table.rows[0]?.cells ?? [])) {
    cell.style.removeProperty('width')
  }
}

function renderFileMentionHtml(filePath: string, line?: string): string {
  const cleanPath = filePath.replace(/^\.\//, '')
  const safePath = escapeHtml(cleanPath)
  const lineAttr = line ? ` data-line="${escapeHtml(line)}"` : ''
  const lineLabel = line ? `:${escapeHtml(line)}` : ''
  const title = escapeHtml(
    line
      ? i18next.t('ai_assist_open_file_at_line', 'Open __path__ at line __line__', {
          path: cleanPath,
          line,
        })
      : i18next.t('ai_assist_open_file', 'Open __path__', { path: cleanPath })
  )

  return `<button type="button" class="ai-assist-file-mention ai-assist-file-link" data-path="${safePath}"${lineAttr} title="${title}" aria-label="${title}"><span class="ai-assist-file-name">${safePath}</span>${line ? `<span class="ai-assist-file-line">${lineLabel}</span>` : ''}</button>`
}

const FILE_PATH_PATTERN =
  '(?:\\./)?[a-zA-Z0-9_.-]+(?:/[a-zA-Z0-9_.-]+)*\\.(?:tex|bib|sty|cls|bbl|bst|dtx|ins|png|jpg|jpeg|pdf|eps|svg|csv|tsv|txt|md)'

const FILE_PATH_REGEX = new RegExp(
  String.raw`(?:^|(?<=[\s("\`]))(${FILE_PATH_PATTERN})(?::(\d+))?(?=[.,;:!?")\s\`]|$)`,
  'g'
)

const CODESPAN_FILE_REGEX = new RegExp(
  `^(${FILE_PATH_PATTERN})(?::(\\d+))?$`
)

function renderTextWithFileMentions(rawText: string): string {
  if (!rawText) return ''
  return rawText.replace(FILE_PATH_REGEX, (_match, filePath, line) => {
    return renderFileMentionHtml(filePath, line)
  })
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (!text) return false

  // 1. Modern navigator.clipboard API if supported
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text)
      return true
    } catch {
      // Fall through to clipboard event and execCommand
    }
  }

  // 2. Direct copy event listener: writes directly to OS clipboard buffer
  let copied = false
  const onCopy = (e: ClipboardEvent) => {
    e.stopImmediatePropagation()
    e.preventDefault()
    if (e.clipboardData) {
      e.clipboardData.clearData()
      e.clipboardData.setData('text/plain', text)
      copied = true
    }
  }

  try {
    document.addEventListener('copy', onCopy, { capture: true, once: true })
    const result = document.execCommand('copy')
    document.removeEventListener('copy', onCopy, { capture: true })
    if (result && copied) {
      return true
    }
  } catch {
    document.removeEventListener('copy', onCopy, { capture: true })
  }

  // 3. Fallback textarea element inside DOM
  try {
    const parent = document.body
    const textArea = document.createElement('textarea')
    textArea.value = text
    textArea.style.position = 'fixed'
    textArea.style.top = '0'
    textArea.style.left = '0'
    textArea.style.width = '1px'
    textArea.style.height = '1px'
    textArea.style.padding = '0'
    textArea.style.border = 'none'
    textArea.style.outline = 'none'
    textArea.style.background = 'transparent'
    parent.appendChild(textArea)
    textArea.focus()
    textArea.select()
    const successful = document.execCommand('copy')
    parent.removeChild(textArea)
    return successful
  } catch {
    return false
  }
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

const envRegex = new RegExp(
  `^(\\\\begin\\{(${MATH_ENVIRONMENTS}\\*?)\\}[\\s\\S]+?\\\\end\\{\\2\\})`
)

// A streaming reply is re-rendered on every chunk; don't re-typeset its math
const katexCache = new Map<string, string>()
function renderKatex(text: string, displayMode: boolean): string {
  const key = `${displayMode ? 'D' : 'I'}${text}`
  const cached = katexCache.get(key)
  if (cached !== undefined) {
    // Refresh insertion order for LRU eviction
    katexCache.delete(key)
    katexCache.set(key, cached)
    return cached
  }
  const html = katex.renderToString(text, { displayMode, throwOnError: false })
  if (katexCache.size >= 500) {
    const oldest = katexCache.keys().next().value
    if (oldest !== undefined) katexCache.delete(oldest)
  }
  katexCache.set(key, html)
  return html
}

interface BlockMathToken {
  type: 'blockMath'
  raw: string
  text: string
  display: boolean
}

const blockMath = {
  name: 'blockMath',
  level: 'block' as const,
  start(src: string) {
    const m = src.match(/(\$\$|\\\[|\\begin\{)/)
    return m ? m.index : -1
  },
  tokenizer(src: string) {
    // 1. $$ ... $$
    let m = src.match(/^\$\$([\s\S]+?)\$\$/)
    if (m) {
      return { type: 'blockMath', raw: m[0], text: m[1].trim(), display: true }
    }
    // 2. \[ ... \]
    m = src.match(/^\\\[([\s\S]+?)\\\]/)
    if (m) {
      return { type: 'blockMath', raw: m[0], text: m[1].trim(), display: true }
    }
    // 3. \begin{env} ... \end{env}
    m = src.match(envRegex)
    if (m) {
      return { type: 'blockMath', raw: m[0], text: m[1].trim(), display: true }
    }
  },
  renderer(token: BlockMathToken) {
    try {
      return renderKatex(token.text, token.display)
    } catch {
      return `<div class="katex-error">${escapeHtml(token.text)}</div>`
    }
  },
}

interface InlineMathToken {
  type: 'inlineMath'
  raw: string
  text: string
  display: boolean
}

const inlineMath = {
  name: 'inlineMath',
  level: 'inline' as const,
  start(src: string) {
    const m = src.match(/(\$\$|\$|\\\(|\\\[|\\begin\{)/)
    return m ? m.index : -1
  },
  tokenizer(src: string) {
    // 1. $$ ... $$ (display math inside paragraph)
    let m = src.match(/^\$\$([\s\S]+?)\$\$/)
    if (m) {
      return { type: 'inlineMath', raw: m[0], text: m[1].trim(), display: true }
    }
    // 2. \[ ... \]
    m = src.match(/^\\\[([\s\S]+?)\\\]/)
    if (m) {
      return { type: 'inlineMath', raw: m[0], text: m[1].trim(), display: true }
    }
    // 3. \begin{env} ... \end{env}
    m = src.match(envRegex)
    if (m) {
      return { type: 'inlineMath', raw: m[0], text: m[1].trim(), display: true }
    }
    // 4. \( ... \)
    m = src.match(/^\\\(([\s\S]+?)\\\)/)
    if (m) {
      return {
        type: 'inlineMath',
        raw: m[0],
        text: m[1].trim(),
        display: false,
      }
    }
    // 5. $ ... $ (disallow leading/trailing whitespace, and currency numbers like $10)
    m = src.match(/^\$((?:\\\$|[^$\n])+?)\$/)
    if (m) {
      const rawInner = m[1]
      if (/^\s/.test(rawInner) || /\s$/.test(rawInner)) return
      if (/^\d+(?:\.\d+)?$/.test(rawInner.trim())) return
      return {
        type: 'inlineMath',
        raw: m[0],
        text: rawInner.trim(),
        display: false,
      }
    }
  },
  renderer(token: InlineMathToken) {
    try {
      return renderKatex(token.text, token.display)
    } catch {
      return `<span class="katex-error">${escapeHtml(token.text)}</span>`
    }
  },
}

const MATHML_TAGS = [
  'math',
  'semantics',
  'annotation',
  'annotation-xml',
  'mrow',
  'mo',
  'mi',
  'mn',
  'msup',
  'msub',
  'msubsup',
  'mfrac',
  'mtable',
  'mtr',
  'mtd',
  'mstyle',
  'msqrt',
  'mroot',
  'mspace',
  'mtext',
  'mpadded',
  'mphantom',
  'menclose',
  'munder',
  'mover',
  'munderover',
]

/**
 * Web citations. The model cites a source by the number the web tools gave
 * it, `[2]` or `[2][5]`. Models trained on OpenAI's browsing tool write
 * `【2†L4-L9】` instead, whatever they are told, so that spelling is read too.
 * The reply is rendered Claude.ai-style: one pill naming the site after the
 * claim, "+N" when several sources back it, and a card listing them on hover.
 */
const CITATION_UNIT = String.raw`(?:\[\d+(?:\s*,\s*\d+)*\](?![(:])|【\d+(?:†[^】\n]*)?】)`
const CITATION_RUN = new RegExp(`^${CITATION_UNIT}(?:[ \t]?${CITATION_UNIT})*`)

// Set only for the duration of one synchronous renderMarkdown call
let activeSources: WebSources | null = null
let activeBaseUrl: string | null = null
let activeIsThinking = false
// Token-colour scope for highlighted code: the editor's, or the system theme's on popups
let activeCodeClass = EDITOR_CODE_CLASS

/** The card's padding above (or below) its pill, which bridges the pointer. */
const CITATION_CARD_BRIDGE_PX = 4

function renderCitation(sources: WebSource[]): string {
  const [first] = sources
  const more =
    sources.length > 1
      ? `<span class="ai-assist-citation-more">+${sources.length - 1}</span>`
      : ''
  // Laid out like the mode menu's rows: an icon, then a title over a detail
  // line. The icon is a background image, so a site without one shows the
  // plain tile rather than a broken image.
  const rows = sources
    .map(source => {
      const icon = faviconUrl(source.url)
      return (
        `<a class="ai-assist-citation-source" href="${escapeHtml(source.url)}">` +
        `<span class="ai-assist-citation-icon" aria-hidden="true"${icon ? ` style="background-image: url('${escapeHtml(icon)}')"` : ''}></span>` +
        '<span class="ai-assist-citation-text">' +
        `<span class="ai-assist-citation-title">${escapeHtml(source.title || source.url)}</span>` +
        `<span class="ai-assist-citation-site">${escapeHtml(hostOf(source.url))}${source.published ? ` · ${escapeHtml(source.published)}` : ''}</span>` +
        '</span>' +
        '</a>'
      )
    })
    .join('')
  const header = escapeHtml(
    sources.length === 1
      ? i18next.t('source', 'Source')
      : i18next.t('ai_assist_citation_sources', '__number__ sources', {
          number: sources.length,
        })
  )
  return (
    '<span class="ai-assist-citation">' +
    `<a class="ai-assist-citation-chip" href="${escapeHtml(first.url)}">${escapeHtml(siteName(first.url))}${more}</a>` +
    '<span class="ai-assist-citation-card" role="tooltip"><span class="ai-assist-citation-card-inner">' +
    `<span class="ai-assist-citation-header">${header}</span>${rows}` +
    '</span></span>' +
    '</span>'
  )
}

interface CitationToken {
  type: 'citation'
  raw: string
  sources: WebSource[]
}

const citation = {
  name: 'citation',
  level: 'inline' as const,
  start(src: string) {
    const m = src.match(/\[\d|【\d/)
    return m ? m.index : -1
  },
  tokenizer(src: string) {
    const m = src.match(CITATION_RUN)
    if (!m) return
    const numbers = [...m[0].matchAll(/\d+(?![^【]*】)|【(\d+)/g)].map(n =>
      Number(n[1] ?? n[0])
    )
    const seen = new Set<number>()
    const sources: WebSource[] = []
    for (const n of numbers) {
      const source = activeSources?.get(n)
      if (source && !seen.has(n)) {
        seen.add(n)
        sources.push(source)
      }
    }
    // A bracketed number that names no source is ordinary text, "[3]" in a
    // sentence about arrays, say. The 【†】 spelling is never ordinary text.
    if (sources.length === 0 && !m[0].includes('【')) return
    return { type: 'citation', raw: m[0], sources }
  },
  renderer(token: CitationToken) {
    return token.sources.length > 0 ? renderCitation(token.sources) : ''
  },
}

const PURIFY_CONFIG = {
  ALLOWED_TAGS: [
    'h1',
    'h2',
    'h3',
    'h4',
    'h5',
    'h6',
    'p',
    'span',
    'div',
    'strong',
    'b',
    'em',
    'i',
    'del',
    's',
    'sub',
    'sup',
    'br',
    'hr',
    'ul',
    'ol',
    'li',
    'pre',
    'code',
    'a',
    'blockquote',
    'table',
    'thead',
    'tbody',
    'tr',
    'th',
    'td',
    'button',
    'svg',
    'path',
    'input',
    'kbd',
    'mark',
    'details',
    'summary',
    'ins',
    'u',
    'small',
    'abbr',
    ...MATHML_TAGS,
  ],
  ALLOWED_ATTR: [
    'href',
    'title',
    'class',
    'align',
    'type',
    'aria-label',
    'aria-hidden',
    'viewBox',
    'xmlns',
    'width',
    'height',
    'fill',
    'stroke',
    'd',
    'style',
    'checked',
    'disabled',
    'mathvariant',
    'encoding',
    'display',
    'rowspacing',
    'columnspacing',
    'columnalign',
    'data-path',
    'data-line',
    'data-code',
    'role',
    'tabindex',
    'start',
    'open',
  ],
}

// Raw HTML in a reply passes only when every tag in it is one the chat renders.
// Anything else is text the model meant literally, like `<tabular>` or `<name>`.
const RAW_HTML_TAGS = new Set(
  PURIFY_CONFIG.ALLOWED_TAGS.filter(
    tag => !['button', 'svg', 'path', 'input', ...MATHML_TAGS].includes(tag)
  )
)

// What raw HTML keeps of its attributes. No style, class, role or data-*: those
// are how the app draws and wires its own controls, so with them a reply could
// lay a box over the page or pass for a button of the editor.
const RAW_HTML_ATTRS = new Set([
  'href',
  'title',
  'align',
  'start',
  'type',
  'open',
  'width',
  'height',
])
const RAW_ATTR = String.raw`\s+[^\s"'<>/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>\x60]+))?`
// A comment, a closing tag, a whole opening tag, or a stray "<"
const RAW_HTML_PIECE = new RegExp(
  String.raw`<!--[\s\S]*?(?:-->|$)|<\/([a-zA-Z][a-zA-Z0-9-]*)\s*>|<([a-zA-Z][a-zA-Z0-9-]*)((?:${RAW_ATTR})*)\s*\/?>|<`,
  'g'
)

/**
 * Raw HTML written anew from its whole tags and their plain attributes. A tag
 * that is not finished here is text: left open, it would take what is rendered
 * after it as its attributes.
 */
function rebuildRawHtml(html: string): string {
  return html.replace(
    RAW_HTML_PIECE,
    (piece, closing?: string, opening?: string, attrs?: string) => {
      if (closing) return `</${closing}>`
      if (!opening) return piece === '<' ? '&lt;' : ''
      const kept = [
        ...(attrs ?? '').matchAll(
          /\s+([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g
        ),
      ]
        .filter(([, name]) => RAW_HTML_ATTRS.has(name.toLowerCase()))
        .map(([, name, double, single, bare]) => {
          const value = double ?? single ?? bare ?? ''
          return ` ${name}="${value.replace(/"/g, '&quot;')}"`
        })
      return `<${opening}${kept.join('')}>`
    }
  )
}

// Footnotes, the way GitHub shows them: `[^id]` becomes a small number, and
// the `[^id]: note` lines are listed under the reply
let activeFootnotes: { notes: Map<string, string>; order: string[] } | null =
  null

interface FootnoteRefToken {
  type: 'footnoteRef'
  raw: string
  n: number
  note: string
}

const footnoteRef = {
  name: 'footnoteRef',
  level: 'inline' as const,
  start(src: string) {
    return src.indexOf('[^')
  },
  tokenizer(src: string) {
    const m = src.match(/^\[\^([^\]\s]+)\]/)
    const note = m && activeFootnotes?.notes.get(m[1])
    if (!m || note === undefined || !activeFootnotes) return
    const { order } = activeFootnotes
    if (!order.includes(m[1])) order.push(m[1])
    return { type: 'footnoteRef', raw: m[0], n: order.indexOf(m[1]) + 1, note }
  },
  renderer(token: FootnoteRefToken) {
    return `<sup class="ai-assist-footnote-ref" title="${escapeHtml(token.note)}">${token.n}</sup>`
  },
}

function renderFootnotes(): string {
  if (!activeFootnotes?.notes.size) return ''
  const { notes, order } = activeFootnotes
  const ids = [...order, ...[...notes.keys()].filter(id => !order.includes(id))]
  const items = ids.map(id => `<li>${marked.parseInline(notes.get(id)!)}</li>`)
  return `<ol class="ai-assist-footnotes">${items.join('')}</ol>`
}

// Titles for the tables of the reply being rendered, in document order; the
// table renderer takes the next one for each table it draws
let activeTableTitles: string[] | null = null

interface MarkdownToken {
  type: string
  raw?: string
  text?: string
  tokens?: MarkdownToken[]
  items?: Array<{ tokens?: MarkdownToken[] }>
  header?: Array<{ tokens?: MarkdownToken[]; text?: string }>
  [key: string]: unknown
}

const TABLE_CAPTION = /^table(?:\s+\d+[a-z]?)?\s*[:.]\s*(\S.*)$/i

/** The text of inline tokens, still HTML-escaped as the lexer left it. */
function inlinePlainText(tokens: MarkdownToken[] = []): string {
  return tokens
    .map(token => {
      if (['citation', 'footnoteRef', 'html', 'image'].includes(token.type)) {
        return ''
      }
      if (token.type === 'br') return ' '
      if (token.tokens) return inlinePlainText(token.tokens)
      if (token.type === 'inlineMath' && token.raw) return escapeHtml(token.raw)
      return token.text ?? ''
    })
    .join('')
}

/** Cleaned like a chat title: one line, no "Table:" label, no end punctuation. */
function cleanTableTitle(escaped: string): string {
  const text = escaped
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim()
  return text
    .replace(TABLE_CAPTION, '$1')
    .replace(/^["'`“”‘’]+|["'`“”‘’]+$/g, '')
    .replace(/[.,:;!?]+$/, '')
    .trim()
}

/** A single-line paragraph, as its inline tokens. */
function singleLine(token: MarkdownToken | undefined): MarkdownToken[] | null {
  if (token?.type !== 'paragraph' || !token.text || token.text.includes('\n')) return null
  return token.tokens ?? null
}

/** A "Table: …" or "Table 2. …" caption line. */
function captionTitle(token: MarkdownToken | undefined): string {
  const inline = singleLine(token)
  const text = inline ? inlinePlainText(inline).trim() : ''
  return TABLE_CAPTION.test(text) ? cleanTableTitle(text) : ''
}

/** A heading, a bold line or a caption written right above a table. */
function leadInTitle(token: MarkdownToken | undefined): string {
  if (token?.type === 'heading' && token.tokens) {
    return cleanTableTitle(inlinePlainText(token.tokens))
  }
  const inline = singleLine(token)?.filter(
    t => !(t.type === 'text' && t.text && /^[\s:]*$/.test(t.text))
  )
  if (inline?.length === 1 && inline[0].type === 'strong' && inline[0].tokens) {
    return cleanTableTitle(inlinePlainText(inline[0].tokens))
  }
  return captionTitle(token)
}

/** Index of the nearest block before or after `from`, skipping blank lines. */
function neighbourBlock(tokens: MarkdownToken[], from: number, step: 1 | -1): number {
  let at = from + step
  while (tokens[at]?.type === 'space') at += step
  return tokens[at] ? at : -1
}

/**
 * Titles every table from what the model wrote, the way a chat is titled from
 * its first prompt. The heading, bold line or caption right above a table
 * becomes its title and leaves the prose; failing that a caption right below
 * it; failing that its column names.
 */
function titleTables(tokens: MarkdownToken[], titles: string[]) {
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]
    if (token.type === 'blockquote' && token.tokens) titleTables(token.tokens, titles)
    if (token.type === 'list' && token.items) {
      for (const item of token.items) {
        if (item.tokens) titleTables(item.tokens, titles)
      }
    }
    if (token.type !== 'table' || !token.header) continue

    const before = neighbourBlock(tokens, i, -1)
    const after = neighbourBlock(tokens, i, 1)
    let title = before >= 0 ? leadInTitle(tokens[before]) : ''
    if (title) {
      tokens.splice(before, 1)
      i--
    } else if (after >= 0 && (title = captionTitle(tokens[after]))) {
      tokens.splice(after, 1)
    } else {
      title = token.header
        .map(cell => cleanTableTitle(inlinePlainText(cell.tokens)))
        .filter(Boolean)
        .join(' · ')
    }
    titles.push(title)
  }
}

// A list item with nothing in it, and a list left with no items
const EMPTY_LIST_ITEM =
  /<li>(?:\s|<p>\s*(?:<br\s*\/?>)?\s*<\/p>|<br\s*\/?>)*<\/li>\s*/gi
const EMPTY_LIST = /<(ul|ol)(?:\s[^>]*)?>\s*<\/\1>\s*/gi

marked.setOptions({
  gfm: true,
  breaks: true,
})

marked.use({
  extensions: [blockMath, inlineMath, citation, footnoteRef],
  renderer: {
    table(header: string, body: string) {
      const title = escapeHtml(activeTableTitles?.shift() ?? '')
      const insertTableLabel = escapeHtml(
        i18next.t('ai_assist_insert_as_latex_table', 'Insert as LaTeX table')
      )
      const insertLabel = escapeHtml(i18next.t('insert', 'Insert'))
      return `<div class="ai-assist-table-wrapper">
  <div class="ai-assist-table-header">
    <span class="ai-assist-table-label" title="${title}">${title}</span>
    <div class="ai-assist-table-actions">
      <button type="button" class="ai-assist-table-insert-btn" aria-label="${insertTableLabel}" title="${insertTableLabel}">
        <svg class="ai-assist-icon-insert" xmlns="http://www.w3.org/2000/svg" width="12" height="12" fill="currentColor" viewBox="0 0 256 256" aria-hidden="true"><path d="M224,128a8,8,0,0,1-8,8H136v80a8,8,0,0,1-16,0V136H40a8,8,0,0,1,0-16h80V40a8,8,0,0,1,16,0v80h80A8,8,0,0,1,224,128Z"></path></svg>
        <svg class="ai-assist-icon-check" xmlns="http://www.w3.org/2000/svg" width="12" height="12" fill="currentColor" viewBox="0 0 256 256" aria-hidden="true"><path d="M229.66,77.66l-128,128a8,8,0,0,1-11.32,0l-56-56a8,8,0,0,1,11.32-11.32L96,188.69,218.34,66.34a8,8,0,0,1,11.32,11.32Z"></path></svg>
        <span class="ai-assist-insert-text">${insertLabel}</span>
      </button>
    </div>
  </div>
  <div class="ai-assist-table-scroll"><table class="ai-assist-table"><thead>${header}</thead><tbody>${body}</tbody></table></div>
</div>`
    },
    // Each cell carries drag handles for its column's right edge and, in the
    // body, its row's bottom edge
    tablecell(
      content: string,
      flags: { header: boolean; align: 'center' | 'left' | 'right' | null }
    ) {
      const tag = flags.header ? 'th' : 'td'
      const align = flags.align ? ` align="${flags.align}"` : ''
      const rowHandle = flags.header ? '' : ROW_RESIZER
      return `<${tag}${align}>${content}${COLUMN_RESIZER}${rowHandle}</${tag}>\n`
    },
    code(code: string, infostring: string | undefined) {
      const lang = (infostring || '').match(/\S*/)?.[0] || ''
      const codeLinesHtml = renderCodeLinesHtml(code, lang)
      const editorCodeClass =
        lang && canHighlightCode(lang) ? ` ${activeCodeClass}` : ''

      if (activeIsThinking) {
        return `<pre class="ai-assist-thinking-code-block${editorCodeClass}"><code class="${lang ? `language-${escapeHtml(lang)}` : ''}">${codeLinesHtml}</code></pre>`
      }

      const langLabel = `<span class="ai-assist-code-lang">${escapeHtml(lang || 'code')}</span>`
      const insertAtCursorLabel = escapeHtml(
        i18next.t('ai_assist_insert_at_cursor', 'Insert at cursor')
      )
      const insertLabel = escapeHtml(i18next.t('insert', 'Insert'))
      const copyCodeLabel = escapeHtml(
        i18next.t('ai_assist_copy_code', 'Copy code')
      )
      const copyLabel = escapeHtml(i18next.t('copy', 'Copy'))
      return `<div class="ai-assist-code-block" data-code="${escapeHtml(code)}">
  <div class="ai-assist-code-header">
    ${langLabel}
    <div class="ai-assist-code-actions">
      <button type="button" class="ai-assist-code-insert-btn" aria-label="${insertAtCursorLabel}" title="${insertAtCursorLabel}">
        <svg class="ai-assist-icon-insert" xmlns="http://www.w3.org/2000/svg" width="12" height="12" fill="currentColor" viewBox="0 0 256 256" aria-hidden="true"><path d="M224,128a8,8,0,0,1-8,8H136v80a8,8,0,0,1-16,0V136H40a8,8,0,0,1,0-16h80V40a8,8,0,0,1,16,0v80h80A8,8,0,0,1,224,128Z"></path></svg>
        <svg class="ai-assist-icon-check" xmlns="http://www.w3.org/2000/svg" width="12" height="12" fill="currentColor" viewBox="0 0 256 256" aria-hidden="true"><path d="M229.66,77.66l-128,128a8,8,0,0,1-11.32,0l-56-56a8,8,0,0,1,11.32-11.32L96,188.69,218.34,66.34a8,8,0,0,1,11.32,11.32Z"></path></svg>
        <span class="ai-assist-insert-text">${insertLabel}</span>
      </button>
      <button type="button" class="ai-assist-code-copy-btn" aria-label="${copyCodeLabel}" title="${copyCodeLabel}">
        <svg class="ai-assist-icon-copy" xmlns="http://www.w3.org/2000/svg" width="12" height="12" fill="currentColor" viewBox="0 0 256 256" aria-hidden="true"><path d="M216,32H88a8,8,0,0,0-8,8V80H40a8,8,0,0,0-8,8V216a8,8,0,0,0,8,8H168a8,8,0,0,0,8-8V176h40a8,8,0,0,0,8-8V40A8,8,0,0,0,216,32ZM160,208H48V96H160Zm48-48H176V88a8,8,0,0,0-8-8H96V48H208Z"></path></svg>
        <svg class="ai-assist-icon-check" xmlns="http://www.w3.org/2000/svg" width="12" height="12" fill="currentColor" viewBox="0 0 256 256" aria-hidden="true"><path d="M229.66,77.66l-128,128a8,8,0,0,1-11.32,0l-56-56a8,8,0,0,1,11.32-11.32L96,188.69,218.34,66.34a8,8,0,0,1,11.32,11.32Z"></path></svg>
        <span class="ai-assist-copy-text">${copyLabel}</span>
      </button>
    </div>
  </div>
  <pre class="${editorCodeClass}"><code class="${lang ? `language-${escapeHtml(lang)}` : ''}">${codeLinesHtml}</code></pre>
</div>`
    },
    codespan(code: string) {
      const fileMatch = code.match(CODESPAN_FILE_REGEX)
      if (fileMatch) {
        return renderFileMentionHtml(fileMatch[1], fileMatch[2])
      }
      // marked has already escaped it
      return `<code>${code}</code>`
    },
    text(text: string) {
      return renderTextWithFileMentions(text)
    },
    link(
      href: string | null | undefined,
      title: string | null | undefined,
      text: string
    ) {
      const cleanText = (text || '').replace(
        /<button[^>]*>([\s\S]*?)<\/button>/gi,
        '$1'
      )
      let targetHref = href || ''
      if (activeBaseUrl && targetHref) {
        try {
          const resolved = new URL(targetHref, activeBaseUrl)
          if (resolved.protocol === 'http:' || resolved.protocol === 'https:') {
            targetHref = resolved.toString()
          }
        } catch {}
      } else if (targetHref && targetHref.startsWith('//')) {
        targetHref = `https:${targetHref}`
      }
      return `<a href="${escapeHtml(targetHref)}"${title ? ` title="${escapeHtml(title)}"` : ''}>${cleanText}</a>`
    },
    // Remote images are not loaded into the chat; the image is a link to it
    image(
      href: string | null | undefined,
      title: string | null | undefined,
      text: string
    ) {
      if (!href) return text || ''
      let targetHref = href
      if (activeBaseUrl && targetHref) {
        try {
          const resolved = new URL(targetHref, activeBaseUrl)
          if (resolved.protocol === 'http:' || resolved.protocol === 'https:') {
            targetHref = resolved.toString()
          }
        } catch {}
      } else if (targetHref && targetHref.startsWith('//')) {
        targetHref = `https:${targetHref}`
      }
      return `<a href="${escapeHtml(targetHref)}"${title ? ` title="${escapeHtml(title)}"` : ''}>${text || escapeHtml(targetHref)}</a>`
    },
    html(html: string) {
      const tags = [...html.matchAll(/<\/?([a-zA-Z][a-zA-Z0-9-]*)/g)]
      // Inline style is how raw HTML could fetch a remote background image
      // (CSS url()) or lay a page-sized box over the chat. Such markup shows as
      // text, the way remote images do.
      const styled = /style\s*=/i.test(html)
      return !styled && tags.every(([, tag]) => RAW_HTML_TAGS.has(tag.toLowerCase()))
        ? rebuildRawHtml(html)
        : escapeHtml(html)
    },
  },
})

/** The reply as the renderer reads it: look-alike marks fixed, tables set apart. */
function prepareMarkdown(content: string): string {
  // A citation still streaming in shows up once it is complete
  return ensureTableSeparation(
    normalizeMarkdown(content.replace(/【[^】\n]*$/, ''))
  )
}

export function renderMarkdown(
  content: string,
  sources?: WebSources,
  baseUrl?: string,
  opts?: { isThinking?: boolean; codeClass?: string }
): string {
  if (!content) {
    return ''
  }
  return renderPreparedMarkdown(
    prepareMarkdown(content),
    content,
    sources,
    baseUrl,
    opts
  )
}

/**
 * renderMarkdown for a reply that is still streaming in. The reply is cut into
 * blocks (see splitMarkdownBlocks), and a block already drawn is taken from
 * `cache` instead of being parsed again, so each chunk only draws the block
 * being written. Joined together the blocks give the HTML renderMarkdown gives
 * for the whole reply. `cache` is left holding just the blocks of this reply.
 */
export function renderMarkdownStreaming(
  content: string,
  sources: WebSources | undefined,
  baseUrl: string | undefined,
  cache: Map<string, string>
): string {
  if (!content) {
    cache.clear()
    return ''
  }
  const { stable, tail } = splitMarkdownBlocks(prepareMarkdown(content))
  const used = new Map<string, string>()
  let html = ''
  for (const block of [...stable, tail]) {
    if (!block.trim()) continue
    const blockHtml =
      cache.get(block) ??
      renderPreparedMarkdown(block, block, sources, baseUrl)
    used.set(block, blockHtml)
    html += blockHtml
  }
  cache.clear()
  used.forEach((blockHtml, block) => cache.set(block, blockHtml))
  return html
}

function renderPreparedMarkdown(
  text: string,
  content: string,
  sources: WebSources | undefined,
  baseUrl: string | undefined,
  opts?: { isThinking?: boolean; codeClass?: string }
): string {
  const footnotes = extractFootnotes(text)

  const sanitizeAttributesHook = (node: Element) => {
    if (node.nodeName === 'A') {
      const rawHref = node.getAttribute('href') || ''
      if (rawHref) {
        if (baseUrl) {
          try {
            const resolved = new URL(rawHref, baseUrl)
            if (
              resolved.protocol === 'http:' ||
              resolved.protocol === 'https:'
            ) {
              node.setAttribute('href', resolved.toString())
            }
          } catch {}
        } else if (rawHref.startsWith('//')) {
          node.setAttribute('href', `https:${rawHref}`)
        }
      }
      node.setAttribute('rel', 'noreferrer noopener')
      node.setAttribute('target', '_blank')
    }
  }

  DOMPurify.addHook('afterSanitizeAttributes', sanitizeAttributesHook)

  activeSources = sources ?? null
  activeFootnotes = { notes: footnotes.notes, order: [] }
  activeBaseUrl = baseUrl ?? null
  activeIsThinking = Boolean(opts?.isThinking)
  activeCodeClass = opts?.codeClass ?? EDITOR_CODE_CLASS
  try {
    let rawHtml = ''
    try {
      const tokens = marked.lexer(footnotes.text)
      const titles: string[] = []
      titleTables(tokens, titles)
      activeTableTitles = titles
      rawHtml = marked.parser(tokens) + renderFootnotes()
    } catch {
      rawHtml = escapeHtml(content)
    }
    return DOMPurify.sanitize(rawHtml, PURIFY_CONFIG)
      .replace(EMPTY_LIST_ITEM, '')
      .replace(EMPTY_LIST, '')
  } catch {
    return escapeHtml(content)
  } finally {
    activeSources = null
    activeFootnotes = null
    activeBaseUrl = null
    activeTableTitles = null
    activeIsThinking = false
    activeCodeClass = EDITOR_CODE_CLASS
    DOMPurify.removeHook('afterSanitizeAttributes', sanitizeAttributesHook)
  }
}

// Latest hover-position request per citation card, so a slow stale
// computePosition cannot overwrite a newer one
const latestPositionRequest = new WeakMap<HTMLElement, number>()

/**
 * The HTML of an element without what a hover card sets on itself when it
 * opens (its position and side), so an open card is not mistaken for new
 * content.
 */
function staticHtml(el: HTMLElement): string {
  // Strip transient card positioning and tooltip descriptions before comparing.
  let html: string
  if (
    el.querySelector('.ai-assist-citation-card, [data-bs-title][aria-describedby]')
  ) {
    const copy = el.cloneNode(true) as HTMLElement
    copy.querySelectorAll('.ai-assist-citation-card').forEach(card => {
      card.removeAttribute('style')
      card.removeAttribute('data-placement')
    })
    copy.querySelectorAll('[data-bs-title][aria-describedby]').forEach(element => {
      element.removeAttribute('aria-describedby')
    })
    html = copy.innerHTML
  } else {
    html = el.innerHTML
  }
  return html.replace(/\b(is-inserted|is-copied)\b/g, '').trim()
}

/**
 * Checks if two DOM nodes represent the same static content, ignoring
 * transient state like the position of an open citation card.
 */
function nodesMatch(a: Node, b: Node): boolean {
  if (a.isEqualNode(b)) return true
  if (a.nodeType !== b.nodeType) return false
  if (a instanceof HTMLElement && b instanceof HTMLElement) {
    if (a.tagName !== b.tagName) return false
    if (a.textContent === b.textContent && a.children.length === b.children.length) {
      if (staticHtml(a) === staticHtml(b)) return true
    }
  }
  return false
}

function disposeMarkdownTooltips(node: Node) {
  if (!(node instanceof Element)) return
  const elements = [node, ...Array.from(node.querySelectorAll('[data-bs-title]'))]
  elements.forEach(element => {
    if (!element.matches('[data-bs-title]')) return
    const instance = Tooltip.getInstance(element)
    if (instance) {
      element.dispatchEvent(
        new Event('ai-markdown-tooltip-dispose', { bubbles: true })
      )
      instance.dispose()
    }
  })
}

const visibleMarkdownTooltips = new Set<Element>()

function handleMarkdownTooltipEscape(event: KeyboardEvent) {
  if (event.key !== 'Escape' || visibleMarkdownTooltips.size === 0) return
  visibleMarkdownTooltips.forEach(element => Tooltip.getInstance(element)?.hide())
  event.stopPropagation()
}

function showMarkdownTooltip(event: Event) {
  if (visibleMarkdownTooltips.size === 0) {
    document.addEventListener('keydown', handleMarkdownTooltipEscape, true)
  }
  visibleMarkdownTooltips.add(event.target as Element)
}

function hideMarkdownTooltip(event: Event) {
  visibleMarkdownTooltips.delete(event.target as Element)
  if (visibleMarkdownTooltips.size === 0) {
    document.removeEventListener('keydown', handleMarkdownTooltipEscape, true)
  }
}

// Markdown is reconciled as HTML, so a single delegated tooltip handles both
// existing nodes and nodes added while the reply is streaming.
export function useMarkdownTooltips(
  ref: React.RefObject<HTMLDivElement>,
  mounted: boolean
) {
  useLayoutEffect(() => {
    const container = ref.current
    if (!container || !mounted) return

    const tooltip = new Tooltip(container, {
      selector: '[data-bs-title]',
      trigger: 'hover focus',
      delay: { show: 300, hide: 290 },
      container: 'body',
    })
    container.addEventListener('show.bs.tooltip', showMarkdownTooltip)
    container.addEventListener('hide.bs.tooltip', hideMarkdownTooltip)
    container.addEventListener('ai-markdown-tooltip-dispose', hideMarkdownTooltip)
    return () => {
      disposeMarkdownTooltips(container)
      container.removeEventListener('show.bs.tooltip', showMarkdownTooltip)
      container.removeEventListener('hide.bs.tooltip', hideMarkdownTooltip)
      container.removeEventListener(
        'ai-markdown-tooltip-dispose',
        hideMarkdownTooltip
      )
      tooltip.dispose()
    }
  }, [ref, mounted])
}

/**
 * Reconciles the container's top-level child elements with new HTML,
 * preserving unchanged leading blocks so earlier text, citations, and tables
 * never get destroyed or re-rendered while streaming continues below them.
 */
export function reconcileContainerHtml(container: HTMLElement, newHtml: string) {
  const template = document.createElement('template')
  template.innerHTML = newHtml
  template.content.querySelectorAll('*').forEach(element => {
    // Do not allow authored HTML to configure Bootstrap's tooltip behavior.
    Array.from(element.attributes).forEach(attribute => {
      if (attribute.name.startsWith('data-bs-')) {
        element.removeAttribute(attribute.name)
      }
    })
    const title = element.getAttribute('title')
    if (title === null) return
    element.removeAttribute('title')
    if (title) element.setAttribute('data-bs-title', title)
    if (title && element.classList.contains('ai-assist-footnote-ref')) {
      element.setAttribute('tabindex', '0')
    }
  })
  const newNodes = Array.from(template.content.childNodes)
  const currentNodes = Array.from(container.childNodes)

  let i = 0
  const maxCommon = Math.min(currentNodes.length, newNodes.length)

  // Fast skip for all leading static blocks that are already identical
  while (i < maxCommon && nodesMatch(currentNodes[i], newNodes[i])) {
    i++
  }

  // Update or append only the modified/new blocks from index i onwards (sliding window)
  for (let j = i; j < newNodes.length; j++) {
    if (j < container.childNodes.length) {
      const current = container.childNodes[j]
      const next = newNodes[j]
      if (!nodesMatch(current, next)) {
        disposeMarkdownTooltips(current)
        container.replaceChild(next, current)
      }
    } else {
      container.appendChild(newNodes[j])
    }
  }

  // Clean up any extra trailing nodes if content shrank
  while (container.childNodes.length > newNodes.length) {
    disposeMarkdownTooltips(container.lastChild!)
    container.removeChild(container.lastChild!)
  }
}

const buttonTimers = new WeakMap<HTMLElement, number>()

interface FlashButtonOptions {
  activeClass: string
  labelSelector: string
  activeLabel: string
  idleLabel: string
  activeTitle: string
  idleTitle: string
  timeoutMs?: number
}

function flashButton(btn: HTMLElement, options: FlashButtonOptions): void {
  const existingTimer = buttonTimers.get(btn)
  if (existingTimer !== undefined) {
    window.clearTimeout(existingTimer)
  }

  btn.classList.add(options.activeClass)
  const label = btn.querySelector(options.labelSelector)
  if (label) {
    label.textContent = options.activeLabel
  }
  btn.setAttribute('data-bs-title', options.activeTitle)
  Tooltip.getInstance(btn)?.setContent({ '.tooltip-inner': options.activeTitle })

  const timer = window.setTimeout(() => {
    btn.classList.remove(options.activeClass)
    if (label) {
      label.textContent = options.idleLabel
    }
    btn.setAttribute('data-bs-title', options.idleTitle)
    Tooltip.getInstance(btn)?.setContent({ '.tooltip-inner': options.idleTitle })
    buttonTimers.delete(btn)
  }, options.timeoutMs ?? 2000)

  buttonTimers.set(btn, timer)
}

function openFileLink(
  el: HTMLElement,
  openFile: (path: string, line?: number) => void
): void {
  const path =
    el.getAttribute('data-path') ||
    el.textContent?.trim() ||
    ''
  const lineStr = el.getAttribute('data-line')
  const line = lineStr ? parseInt(lineStr, 10) : undefined
  if (path) {
    openFile(path, line)
  }
}

export const MarkdownContent: FC<{
  content: string
  onOpenFile?: (path: string, line?: number) => void
  isLive?: boolean
  /** Web pages the model may cite by number. */
  sources?: WebSources
  baseUrl?: string
  style?: React.CSSProperties
}> = ({ content, onOpenFile, isLive = false, sources, baseUrl, style }) => {
  const { t } = useTranslation()
  const defaultOpenFile = useOpenFileInEditor()
  const openFile = onOpenFile ?? defaultOpenFile
  const { editorTheme, editorVars } = useEditorThemeStyles()
  useEditorHighlightStyle(editorTheme)

  const revealLive = useRevealLive(isLive)
  const { text, animating } = useStreamReveal(content, revealLive)
  // Blocks already drawn are kept across chunks; a new source list or base URL
  // changes how citations and links draw, so they start over
  const loaded = useLoadedCodeLanguages()
  const blockCache = useRef<{
    loaded?: number
    sources?: WebSources
    baseUrl?: string
    blocks: Map<string, string>
  }>({ blocks: new Map() })
  const html = useMemo(() => {
    const cache = blockCache.current
    if (
      cache.sources !== sources ||
      cache.baseUrl !== baseUrl ||
      cache.loaded !== loaded
    ) {
      cache.loaded = loaded
      cache.sources = sources
      cache.baseUrl = baseUrl
      cache.blocks.clear()
    }
    return renderMarkdownStreaming(text, sources, baseUrl, cache.blocks)
  }, [text, sources, baseUrl, loaded])

  const containerRef = useRef<HTMLDivElement>(null)
  const fadeState = useRef<FadeState | null>(null)
  const didInitFade = useRef(false)
  if (!didInitFade.current) {
    didInitFade.current = true
    if (revealLive) {
      fadeState.current = createFadeState()
    }
  }

  // Runs after React renders and before browser paint to incrementally update DOM
  useLayoutEffect(() => {
    const container = containerRef.current
    if (!container) return

    reconcileContainerHtml(container, html)

    if (animating) {
      fadeState.current ??= createFadeState(container)
      applyChunkFades(container, fadeState.current)
      window.dispatchEvent(new CustomEvent('aiAssist:stickToBottom'))
    } else {
      fadeState.current = null
    }
  }, [html, animating])

  useMarkdownTooltips(containerRef, Boolean(html))

  const handleClick = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      const target = e.target as HTMLElement

      // 1. Insert code button
      const insertBtn = target.closest<HTMLButtonElement>(
        '.ai-assist-code-insert-btn'
      )
      if (insertBtn) {
        e.preventDefault()
        e.stopPropagation()

        const block = insertBtn.closest('.ai-assist-code-block')
        const textToInsert = extractCodeText(block)

        if (!textToInsert) return

        insertSnippetIntoEditor(textToInsert)

        flashButton(insertBtn, {
          activeClass: 'is-inserted',
          labelSelector: '.ai-assist-insert-text',
          activeLabel: t('ai_assist_inserted', 'Inserted!'),
          idleLabel: t('insert', 'Insert'),
          activeTitle: t('ai_assist_inserted', 'Inserted!'),
          idleTitle: t('ai_assist_insert_at_cursor', 'Insert at cursor'),
        })
        return
      }

      // 2. Insert table button
      const tableInsertBtn = target.closest<HTMLButtonElement>(
        '.ai-assist-table-insert-btn'
      )
      if (tableInsertBtn) {
        e.preventDefault()
        e.stopPropagation()

        const wrapper = tableInsertBtn.closest('.ai-assist-table-wrapper')
        const tableEl = wrapper?.querySelector('table')
        if (!tableEl) return

        const latex = tableElementToLatex(tableEl)
        if (!latex) return

        insertSnippetIntoEditor(latex)

        flashButton(tableInsertBtn, {
          activeClass: 'is-inserted',
          labelSelector: '.ai-assist-insert-text',
          activeLabel: t('ai_assist_inserted', 'Inserted!'),
          idleLabel: t('insert', 'Insert'),
          activeTitle: t('ai_assist_inserted', 'Inserted!'),
          idleTitle: t(
            'ai_assist_insert_as_latex_table',
            'Insert as LaTeX table'
          ),
        })
        return
      }

      // 3. Copy button
      const copyBtn = target.closest<HTMLButtonElement>(
        '.ai-assist-code-copy-btn'
      )
      if (copyBtn) {
        e.preventDefault()
        e.stopPropagation()

        const block = copyBtn.closest('.ai-assist-code-block')
        const textToCopy = extractCodeText(block)

        if (!textToCopy) return

        copyTextToClipboard(textToCopy).then(() => {
          flashButton(copyBtn, {
            activeClass: 'is-copied',
            labelSelector: '.ai-assist-copy-text',
            activeLabel: t('ai_assist_copied', 'Copied!'),
            idleLabel: t('copy', 'Copy'),
            activeTitle: t('ai_assist_copied', 'Copied!'),
            idleTitle: t('ai_assist_copy_code', 'Copy code'),
          })
        })
        return
      }

      // 4. File mention / link
      const fileLink = target.closest<HTMLElement>(
        '.ai-assist-file-link, .ai-assist-file-mention'
      )
      if (fileLink) {
        e.preventDefault()
        e.stopPropagation()
        openFileLink(fileLink, openFile)
      }
    },
    [openFile]
  )

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      if (e.key === 'Enter') {
        const target = e.target as HTMLElement
        const fileLink = target.closest<HTMLElement>(
          '.ai-assist-file-link, .ai-assist-file-mention'
        )
        if (fileLink) {
          e.preventDefault()
          e.stopPropagation()
          openFileLink(fileLink, openFile)
        }
      }
    },
    [openFile]
  )

  const handlePointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const handle = (e.target as HTMLElement).closest<HTMLElement>(
        TABLE_RESIZER_SELECTOR
      )
      if (!handle || e.button !== 0) return
      e.preventDefault()
      startTableResize(handle, e.nativeEvent)
    },
    []
  )

  const handleDoubleClick = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      const handle = (e.target as HTMLElement).closest<HTMLElement>(
        TABLE_RESIZER_SELECTOR
      )
      if (handle) resetTableSize(handle)
    },
    []
  )

  // A citation card opens under its pill, or above it when there is no room
  // below, and slides in from the edges of the panel and transcript. It is
  // fixed to the viewport, so it is placed on each hover.
  const handleMouseOver = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    const citation = (e.target as HTMLElement).closest<HTMLElement>(
      '.ai-assist-citation'
    )
    const card = citation?.querySelector<HTMLElement>(
      '.ai-assist-citation-card'
    )
    if (!citation || !card) return
    // Each hover starts a new computation; only the latest one may write
    const request = (latestPositionRequest.get(card) ?? 0) + 1
    latestPositionRequest.set(card, request)
    void computePosition(citation, card, {
      strategy: 'fixed',
      placement: 'bottom-start',
      middleware: [
        flip({ padding: FLOATING_MARGIN }),
        shift({ padding: FLOATING_MARGIN, crossAxis: true }),
        size({
          padding: FLOATING_MARGIN,
          apply({ availableHeight }) {
            // The card's top padding bridges the pointer; the list is the rest
            card.style.setProperty(
              '--ai-floating-max-height',
              `${Math.max(0, availableHeight - CITATION_CARD_BRIDGE_PX)}px`
            )
          },
        }),
      ],
    }).then(({ x, y, placement }) => {
      if (latestPositionRequest.get(card) !== request) return
      card.style.left = `${x}px`
      card.style.top = `${y}px`
      card.dataset.placement = placementSide(placement)
    })
  }, [])

  if (!html) return null

  return (
    /* eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions, jsx-a11y/mouse-events-have-key-events */
    <div
      ref={containerRef}
      className={
        animating ? 'ai-assist-markdown is-streaming' : 'ai-assist-markdown'
      }
      style={{
        ...editorVars,
        ...style,
      }}
      onClick={handleClick}
      onDoubleClick={handleDoubleClick}
      onPointerDown={handlePointerDown}
      onKeyDown={handleKeyDown}
      onMouseOver={handleMouseOver}
    />
  )
}
