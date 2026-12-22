import { stripLatexComments } from '../editor/preamble'
import { useContext, useEffect, useMemo, useRef, useState } from 'react'
import { EditorView } from '@codemirror/view'
import { ProjectContext } from '@/shared/context/project-context'
import { EditorOpenDocContext } from '@/features/ide-react/context/editor-open-doc-context'
import { EditorManagerContext } from '@/features/ide-react/context/editor-manager-context'
import type { SymbolEntry } from '../data/types'

const rootDocSnapshotCache = new Map<string, string>()

export interface CustomMacroDefinition {
  cmd: string
  definition: string
  arity: number
  hasOptionalArg?: boolean
  starred?: boolean
  kind: 'newcommand' | 'renewcommand' | 'providecommand' | 'DeclareMathOperator'
}

function skipWhitespace(src: string, idx: number): number {
  let i = idx
  while (i < src.length && /\s/.test(src[i])) {
    i++
  }
  return i
}

function readBracedGroup(
  src: string,
  startIdx: number
): { content: string; end: number } | null {
  const i = skipWhitespace(src, startIdx)
  if (i >= src.length || src[i] !== '{') return null
  let depth = 0
  let pos = i
  while (pos < src.length) {
    const ch = src[pos]
    if (ch === '\\') {
      pos += 2
      continue
    }
    if (ch === '{') {
      depth++
    } else if (ch === '}') {
      depth--
      if (depth === 0) {
        return { content: src.slice(i + 1, pos), end: pos + 1 }
      }
    }
    pos++
  }
  return null
}

function readBracketGroup(
  src: string,
  startIdx: number
): { content: string; end: number } | null {
  const i = skipWhitespace(src, startIdx)
  if (i >= src.length || src[i] !== '[') return null
  let braceDepth = 0
  let pos = i + 1
  while (pos < src.length) {
    const ch = src[pos]
    if (ch === '\\') {
      pos += 2
      continue
    }
    if (ch === '{') {
      braceDepth++
    } else if (ch === '}') {
      if (braceDepth > 0) braceDepth--
    } else if (ch === ']' && braceDepth === 0) {
      return { content: src.slice(i + 1, pos), end: pos + 1 }
    }
    pos++
  }
  return null
}

function readMacroName(
  src: string,
  startIdx: number
): { cmd: string; end: number } | null {
  const i = skipWhitespace(src, startIdx)
  if (i >= src.length) return null
  if (src[i] === '{') {
    const group = readBracedGroup(src, i)
    if (!group) return null
    const candidate = group.content.trim()
    if (!/^\\[a-zA-Z]+$/.test(candidate)) return null
    return { cmd: candidate, end: group.end }
  }
  const bareMatch = /^\\[a-zA-Z]+/.exec(src.slice(i))
  if (!bareMatch) return null
  return { cmd: bareMatch[0], end: i + bareMatch[0].length }
}

/**
 * Extracts `\newcommand`, `\renewcommand`, `\providecommand`, and
 * `\DeclareMathOperator` definitions from uncommented LaTeX source.
 */
export function extractCustomMacros(source: string): CustomMacroDefinition[] {
  const uncommented = stripLatexComments(source)
  const byCmd = new Map<string, CustomMacroDefinition>()
  const declRe =
    /\\(newcommand|renewcommand|providecommand|DeclareMathOperator)(?![a-zA-Z])(\*)?/g

  for (const match of uncommented.matchAll(declRe)) {
    const kind = match[1] as CustomMacroDefinition['kind']
    const starred = Boolean(match[2])
    const afterDecl = (match.index ?? 0) + match[0].length

    const nameParsed = readMacroName(uncommented, afterDecl)
    if (!nameParsed) continue

    let cursor = nameParsed.end
    if (kind === 'DeclareMathOperator') {
      const body = readBracedGroup(uncommented, cursor)
      if (!body) continue
      byCmd.set(nameParsed.cmd, {
        cmd: nameParsed.cmd,
        definition: body.content.trim(),
        arity: 0,
        starred,
        kind,
      })
      continue
    }

    let arity = 0
    let hasOptionalArg = false
    const arityBracket = readBracketGroup(uncommented, cursor)
    if (arityBracket) {
      const arityMatch = /^\s*([0-9])\s*$/.exec(arityBracket.content)
      if (arityMatch) {
        arity = parseInt(arityMatch[1], 10)
        cursor = arityBracket.end
        const optBracket = readBracketGroup(uncommented, cursor)
        if (optBracket) {
          hasOptionalArg = true
          cursor = optBracket.end
        }
      }
    }

    const body = readBracedGroup(uncommented, cursor)
    if (!body) continue

    byCmd.set(nameParsed.cmd, {
      cmd: nameParsed.cmd,
      definition: body.content.trim(),
      arity,
      ...(hasOptionalArg ? { hasOptionalArg } : {}),
      starred,
      kind,
    })
  }

  return Array.from(byCmd.values())
}

const SAMPLE_ARGS = ['x', 'y', 'z', 'a', 'b', 'c', 'u', 'v', 'w']

function looksLikeMathDefinition(definition: string): boolean {
  return (
    /\\(?:mathbb|mathcal|mathfrak|mathscr|mathsf|mathtt|mathrm|mathbf|boldsymbol|operatorname|frac|dfrac|tfrac|sqrt|sum|prod|int|oint|partial|nabla|left|right|langle|rangle|lVert|rVert|lvert|rvert|alpha|beta|gamma|delta|epsilon|varepsilon|theta|lambda|mu|pi|sigma|phi|varphi|omega|Gamma|Delta|Theta|Lambda|Sigma|Omega|to|mapsto|implies|iff|in|notin|subset|cup|cap|forall|exists|cdot|times|pm|leq|geq|neq|approx|equiv|vec|hat|bar|tilde|overline|underline)/.test(
      definition
    ) || /[\^_=<>+\-*/|]/.test(definition)
  )
}

export function customMacroToSymbolEntry(
  def: CustomMacroDefinition
): SymbolEntry {
  const bare = def.cmd.slice(1)
  const snippet =
    def.arity > 0
      ? `${def.cmd}${Array.from({ length: def.arity }, (_, i) =>
          i === 0 && def.hasOptionalArg ? '[$1]' : `{$${i + 1}}`
        ).join('')}`
      : undefined

  let katexCmd: string
  if (def.kind === 'DeclareMathOperator') {
    katexCmd = `\\operatorname${def.starred ? '*' : ''}{${def.definition}}`
  } else {
    katexCmd = def.definition.replace(/#([1-9])/g, (_m, d: string) => {
      const idx = parseInt(d, 10) - 1
      return SAMPLE_ARGS[idx] ?? 'x'
    })
  }

  const isMath =
    def.kind === 'DeclareMathOperator' || looksLikeMathDefinition(def.definition)

  const arityLabel =
    def.arity > 0
      ? ` (${def.arity} ${def.arity === 1 ? 'arg' : 'args'})`
      : ''
  const namePrefix =
    def.kind === 'DeclareMathOperator' ? 'Operator' : `Macro${arityLabel}`
  const name = `${namePrefix}: ${def.definition}`

  return {
    id: `custom:${bare}`,
    cmd: def.cmd,
    ...(snippet ? { snippet } : {}),
    katexCmd,
    katex: true,
    category: 'Text & Misc',
    safeAutoImport: true,
    engine: 'any',
    mode: isMath ? 'math' : 'both',
    name,
    aliases: [
      bare.toLowerCase(),
      def.definition.toLowerCase(),
      'custom',
      'macro',
    ],
    tier: 1,
    customMacro: {
      definition: def.definition,
      arity: def.arity,
      ...(def.hasOptionalArg ? { hasOptionalArg: true } : {}),
    },
  }
}

/**
 * Extracts unique `\\command` tokens from uncommented LaTeX source, ordered by
 * frequency descending then first appearance ascending.
 */
export function extractDocumentMacros(source: string): string[] {
  const uncommented = stripLatexComments(source)
  const counts = new Map<string, { count: number; firstIndex: number }>()
  const re = /\\[a-zA-Z]+/g

  for (const match of uncommented.matchAll(re)) {
    const cmd = match[0]
    const existing = counts.get(cmd)
    if (existing) {
      existing.count += 1
    } else {
      counts.set(cmd, { count: 1, firstIndex: match.index ?? 0 })
    }
  }

  return Array.from(counts.entries())
    .sort((a, b) => {
      if (b[1].count !== a[1].count) return b[1].count - a[1].count
      return a[1].firstIndex - b[1].firstIndex
    })
    .map(([cmd]) => cmd)
}

export function resolveDocumentSymbolEntries(
  source: string,
  cmdMap: ReadonlyMap<string, SymbolEntry>,
  rootSource?: string | null
): SymbolEntry[] {
  const mergedCustom = new Map<string, CustomMacroDefinition>()
  if (rootSource) {
    for (const def of extractCustomMacros(rootSource)) {
      mergedCustom.set(def.cmd, def)
    }
  }
  for (const def of extractCustomMacros(source)) {
    mergedCustom.set(def.cmd, def)
  }

  const resolved: SymbolEntry[] = []
  const seenIds = new Set<string>()
  const seenCustomCmds = new Set<string>()

  for (const def of mergedCustom.values()) {
    const customEntry = customMacroToSymbolEntry(def)
    if (!seenIds.has(customEntry.id)) {
      seenIds.add(customEntry.id)
      seenCustomCmds.add(customEntry.cmd)
      resolved.push(customEntry)
    }
  }

  const macros = extractDocumentMacros(source)
  for (const cmd of macros) {
    if (seenCustomCmds.has(cmd)) continue
    const entry = cmdMap.get(cmd)
    if (entry && !seenIds.has(entry.id)) {
      seenIds.add(entry.id)
      resolved.push(entry)
    }
  }
  return resolved
}

export interface UseProjectSymbolsOptions {
  rootDocSource?: string | null
}

/**
 * Live debounced scanner returning project custom macros (`\newcommand`,
 * `\renewcommand`, `\DeclareMathOperator`) and catalog symbols currently used
 * in the active `.tex` CodeMirror buffer (`In This Doc` tab).
 */
export function useProjectSymbols(
  symbols: readonly SymbolEntry[],
  view: EditorView | null,
  debounceMs = 250,
  options?: UseProjectSymbolsOptions
): SymbolEntry[] {
  const projectCtx = useContext(ProjectContext)
  const openDocCtx = useContext(EditorOpenDocContext)
  const editorManagerCtx = useContext(EditorManagerContext)
  const rootDocId = projectCtx?.project?.rootDocId ?? null
  const currentDocumentId = openDocCtx?.currentDocumentId ?? null

  const rootDocSource = useMemo(() => {
    if (options?.rootDocSource !== undefined) {
      return options.rootDocSource
    }
    if (!rootDocId || currentDocumentId === rootDocId) {
      return null
    }
    return (
      editorManagerCtx?.openDocs?.getLoadedDocSnapshot?.(rootDocId) ??
      rootDocSnapshotCache.get(rootDocId) ??
      null
    )
  }, [options?.rootDocSource, rootDocId, currentDocumentId, editorManagerCtx])

  const cmdMap = useMemo(() => {
    const map = new Map<string, SymbolEntry>()
    for (const entry of symbols) {
      const existing = map.get(entry.cmd)
      if (!existing || entry.tier < existing.tier) {
        map.set(entry.cmd, entry)
      }
    }
    return map
  }, [symbols])

  const [docMacros, setDocMacros] = useState<SymbolEntry[]>(() => {
    if (!view) return []
    const text = view.state.doc.toString()
    if (rootDocId && currentDocumentId === rootDocId) {
      rootDocSnapshotCache.set(rootDocId, text)
    }
    return resolveDocumentSymbolEntries(text, cmdMap, rootDocSource)
  })

  useEffect(() => {
    if (!view) {
      setDocMacros([])
      return
    }

    const scanNow = () => {
      const text = view.state.doc.toString()
      if (rootDocId && currentDocumentId === rootDocId) {
        rootDocSnapshotCache.set(rootDocId, text)
      }
      const next = resolveDocumentSymbolEntries(text, cmdMap, rootDocSource)
      setDocMacros(previous =>
        JSON.stringify(previous) === JSON.stringify(next) ? previous : next
      )
    }

    scanNow()

    let timer: ReturnType<typeof setTimeout> | null = null
    const handleDocChange = () => {
      if (timer !== null) {
        clearTimeout(timer)
      }
      timer = setTimeout(() => {
        timer = null
        scanNow()
      }, debounceMs)
    }

    window.addEventListener('editor:symbol-palette-doc-change', handleDocChange)
    return () => {
      window.removeEventListener(
        'editor:symbol-palette-doc-change',
        handleDocChange
      )
      if (timer !== null) {
        clearTimeout(timer)
      }
    }
  }, [view, cmdMap, debounceMs, rootDocSource, rootDocId, currentDocumentId])

  return docMacros
}

/** Keep custom definitions stable even when the document's catalog usage changes. */
export function useCustomProjectSymbols(symbols: readonly SymbolEntry[]): SymbolEntry[] {
  const previous = useRef<SymbolEntry[]>([])
  return useMemo(() => {
    const custom = symbols.filter(symbol => Boolean(symbol.customMacro))
    if (JSON.stringify(previous.current) !== JSON.stringify(custom)) {
      previous.current = custom
    }
    return previous.current
  }, [symbols])
}
