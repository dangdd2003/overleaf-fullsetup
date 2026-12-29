import { useEffect, useSyncExternalStore } from 'react'
import { highlightTree } from '@lezer/highlight'
import { LanguageDescription } from '@codemirror/language'
import type { Parser } from '@lezer/common'
import { languages } from '@/features/source-editor/languages'
import { LaTeXLanguage } from '@/features/source-editor/languages/latex/latex-language'
import { classHighlighter } from '@/features/source-editor/extensions/class-highlighter'
import {
  EDITOR_THEME_PALETTES,
  isEditorThemeName,
  useEditorThemeStyles,
} from './use-editor-theme-styles'

/** Code blocks in these languages are highlighted the way the editor does it. */
const LATEX_LANGS = new Set(['latex', 'tex', 'ltx', 'sty', 'cls'])

// The names code fences and file extensions give the editor's other languages
const OTHER_LANGS = new Map([
  ['typst', 'typst'],
  ['typ', 'typst'],
  ['bibtex', 'bibtex'],
  ['bib', 'bibtex'],
  ['markdown', 'markdown'],
  ['md', 'markdown'],
  ['rmd', 'markdown'],
  ['qmd', 'markdown'],
  ['python', 'python'],
  ['py', 'python'],
])

/** The editor's name for a language it highlights, else null. */
function languageName(lang: string) {
  const key = lang.toLowerCase()
  return LATEX_LANGS.has(key) ? 'latex' : OTHER_LANGS.get(key) ?? null
}

/** Whether code in this language is highlighted like the editor's. */
export function canHighlightCode(lang: string) {
  return languageName(lang) !== null
}

const loading = new Set<string>()
const listeners = new Set<() => void>()
let loadedLanguages = 0

/**
 * The parser of a language. LaTeX's is at hand; the others are loaded the
 * first time they are asked for, so this returns null until they arrive.
 */
function parserFor(name: string): Parser | null {
  if (name === 'latex') return LaTeXLanguage.parser
  const description = LanguageDescription.matchLanguageName(languages, name, false)
  if (!description) return null
  if (description.support) return description.support.language.parser
  if (!loading.has(name)) {
    loading.add(name)
    description.load().then(
      () => {
        loadedLanguages++
        listeners.forEach(listener => listener())
      },
      // Stays plain text; the next render asks again
      () => loading.delete(name)
    )
  }
  return null
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

const loadedCount = () => loadedLanguages

/** Changes when a language arrives, so that views can colour their code. */
export function useLoadedCodeLanguages() {
  return useSyncExternalStore(subscribe, loadedCount)
}

/** Scope of the editor's token colours outside the editor. */
export const EDITOR_CODE_CLASS = 'ai-assist-editor-code'

/**
 * Scope of token colours for code on the AI popups, which follow Overleaf's
 * system theme rather than the editor's: the editor theme's colours when it
 * is as light or dark as the system theme, else Overleaf's own default for
 * that theme.
 */
export const SYSTEM_CODE_CLASS = 'ai-assist-system-code'

const STYLE_ELEMENT_IDS: Record<string, string> = {
  [EDITOR_CODE_CLASS]: 'ai-assist-editor-highlight',
  [SYSTEM_CODE_CLASS]: 'ai-assist-system-highlight',
}

/** Overleaf's default editor theme for each system theme. */
const SYSTEM_DEFAULT_THEMES = { light: 'textmate', dark: 'overleaf_dark' }

function escapeHtml(str: string) {
  return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

// A streaming reply re-renders its code on every frame.
// Skip caching code larger than 64 KB to avoid excessive memory retention.
const MAX_CACHE_CODE_BYTES = 64 * 1024
const highlightCache = new Map<string, string>()

interface HighlightSpan {
  from: number
  to: number
  className?: string
}

function highlightSpans(code: string, parser: Parser): HighlightSpan[] {
  const tree = parser.parse(code)
  const spans: HighlightSpan[] = []
  highlightTree(tree, classHighlighter, (from, to, classes) => {
    spans.push({ from, to, className: classes })
  })
  return spans
}

/**
 * Highlights code with the editor's own parser and `tok-*` classes, so the
 * editor theme's token colours apply to it. Returns null for other languages,
 * and until the language has loaded.
 */
export function highlightCodeHtml(code: string, lang: string): string | null {
  const name = languageName(lang)
  if (!name) return null

  const key = `${name}\n${code}`
  let html = highlightCache.get(key)
  if (html !== undefined) return html

  const parser = parserFor(name)
  if (!parser) return null
  const spans = highlightSpans(code, parser)
  let out = ''
  let pos = 0
  for (const span of spans) {
    if (span.from > pos) out += escapeHtml(code.slice(pos, span.from))
    out += `<span class="${span.className}">${escapeHtml(code.slice(span.from, span.to))}</span>`
    pos = span.to
  }
  out += escapeHtml(code.slice(pos))
  html = out

  if (code.length <= MAX_CACHE_CODE_BYTES) {
    if (highlightCache.size >= 200) highlightCache.clear()
    highlightCache.set(key, html)
  }
  return html
}

export type CodeSegment = { text: string; className?: string }

const linesCache = new Map<string, CodeSegment[][]>()

/**
 * The same highlighting split into lines of segments, for views that lay code
 * out line by line. The whole text is parsed at once so a construct spanning
 * lines keeps its colours. Returns null as highlightCodeHtml does.
 */
export function highlightCodeLines(
  code: string,
  lang: string
): CodeSegment[][] | null {
  const name = languageName(lang)
  if (!name) return null
  const key = `${name}\n${code}`
  const cached = linesCache.get(key)
  if (cached) return cached
  const parser = parserFor(name)
  if (!parser) return null

  const lines: CodeSegment[][] = [[]]
  const push = (text: string, className?: string) => {
    text.split('\n').forEach((part, index) => {
      if (index > 0) lines.push([])
      if (part) lines[lines.length - 1].push({ text: part, className })
    })
  }

  const spans = highlightSpans(code, parser)
  let pos = 0
  for (const span of spans) {
    if (span.from > pos) push(code.slice(pos, span.from))
    push(code.slice(span.from, span.to), span.className)
    pos = span.to
  }
  push(code.slice(pos))

  if (code.length <= MAX_CACHE_CODE_BYTES) {
    if (linesCache.size >= 200) linesCache.clear()
    linesCache.set(key, lines)
  }
  return lines
}

type StyleSpec = Record<string, Record<string, string>>

function toCss(highlightStyle: StyleSpec, scope: string) {
  return Object.entries(highlightStyle)
    .map(([selector, declarations]) => {
      const scoped = selector
        .split(',')
        .map(part => `.${scope} ${part.trim()}`)
        .join(', ')
      const body = Object.entries(declarations)
        .map(
          ([prop, value]) =>
            `${prop.replace(/[A-Z]/g, c => `-${c.toLowerCase()}`)}: ${value};`
        )
        .join(' ')
      return `${scoped} { ${body} }`
    })
    .join('\n')
}

// The theme each scope's colours were last loaded for
const loadedThemes = new Map<string, string | null>()

async function applyTheme(editorTheme: string, scope: string) {
  if (loadedThemes.get(scope) === editorTheme) return
  loadedThemes.set(scope, editorTheme)
  try {
    const { highlightStyle } = await import(
      /* webpackChunkName: "cm6-theme" */ `@/features/source-editor/themes/cm6/${editorTheme}.json`
    )
    // A newer theme switch won the race
    if (loadedThemes.get(scope) !== editorTheme) return
    const id = STYLE_ELEMENT_IDS[scope]
    let style = document.getElementById(id)
    if (!style) {
      style = document.createElement('style')
      style.id = id
      document.head.appendChild(style)
    }
    style.textContent = toCss(highlightStyle ?? {}, scope)
  } catch {
    // Unknown theme: code keeps the surrounding text colour, unhighlighted
    if (loadedThemes.get(scope) === editorTheme) loadedThemes.set(scope, null)
  }
}

/** Keeps the page's copy of the editor theme's token colours current. */
export function useEditorHighlightStyle(editorTheme: string) {
  useEffect(() => {
    applyTheme(editorTheme || 'textmate', EDITOR_CODE_CLASS)
  }, [editorTheme])
}

/**
 * Keeps the popups' token colours ({@link SYSTEM_CODE_CLASS}) readable on the
 * system theme's surfaces.
 */
export function useSystemHighlightStyle() {
  const { editorTheme, activeOverallTheme } = useEditorThemeStyles()
  const editorDark = isEditorThemeName(editorTheme)
    ? EDITOR_THEME_PALETTES[editorTheme]?.dark
    : undefined
  const editorMatches =
    editorDark !== undefined && editorDark === (activeOverallTheme === 'dark')
  const theme = editorMatches
    ? editorTheme
    : SYSTEM_DEFAULT_THEMES[activeOverallTheme]
  useEffect(() => {
    applyTheme(theme, SYSTEM_CODE_CLASS)
  }, [theme])
}
