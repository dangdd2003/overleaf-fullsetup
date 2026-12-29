// Reads a document of the project in its own language.
import { isBibPath, isLatexPath, scan as scanLatex } from './latex-scanner.mjs'
import { isTypstPath, scanTypst } from './typst-scanner.mjs'

const HAYAGRIVA_FILE = /\.ya?ml$/i
const MAX_NAME = 200

/** The language of a file, or undefined when it can't hold names. */
export function languageOf(path) {
  if (isTypstPath(path)) return 'typst'
  if (isBibPath(path)) return 'bib'
  if (isLatexPath(path)) return 'latex'
  if (HAYAGRIVA_FILE.test(path)) return 'hayagriva'
}

// `key:`, "key": or 'key':
const YAML_KEY =
  /^(?:"([^"\\]+)"|'([^']+)'|((?:[^\s#"'[\]{}&*!|>%@`,:-]|-(?=[^\s:]))(?:(?:[^:#]|:(?!\s|$))*[^:#\s])?))\s*:(?=\s|$)/
/** Whether `name` can be written as a key without quotes, and read again. */
export const isHayagrivaKey = name => YAML_KEY.exec(`${name}:`)?.[3] === name

const TYPE_FIELD = /^\s+["']?type["']?\s*:/
const TYPE_IN_BRACES = /^\s*\{(?:.*,)?\s*["']?type["']?\s*:/
// Comments, and what separates documents
const YAML_OTHER = /^(?:\s*(?:#|$)|---|\.\.\.|%)/

/**
 * The keys of a bibliography in Hayagriva's YAML: those at the top level whose
 * entry has a type, which Typst requires. Other YAML files seldom have that.
 * `hasUnknownKeys` tells that the file is written in a way that isn't read here.
 */
function scanHayagriva(text) {
  const result = scanLatex('', '')
  let hasUnknownKeys = false
  let entry
  let isInEntry = false
  let from = text.startsWith('\uFEFF') ? 1 : 0
  for (const line of text.slice(from).split('\n')) {
    const start = from
    from += line.length + 1
    // Entries are short, so that a long line is something else
    const head = line.slice(0, 1000)
    const found = YAML_KEY.exec(head)
    if (found) {
      const name = found[1] ?? found[2] ?? found[3]
      const at = start + (found[3] ? 0 : 1)
      entry = { name, start: at, end: at + name.length, entryStart: start }
      isInEntry = true
      const rest = head.slice(found[0].length)
      // An alias stands for another entry
      hasUnknownKeys ||= /^\s*\*/.test(rest)
      if (!TYPE_IN_BRACES.test(rest)) continue
    } else if (!TYPE_FIELD.test(head)) {
      const isOutside = !isInEntry || /^[^\s}\]]/.test(head)
      hasUnknownKeys ||= isOutside && !YAML_OTHER.test(head)
      continue
    }
    hasUnknownKeys ||= !isInEntry
    if (entry && entry.name.length <= MAX_NAME) result.bibKeys.push(entry)
    entry = undefined
  }
  return Object.assign(result, { hasUnknownKeys })
}

/** Finds the names in a document: see `scan` and `scanTypst`. */
export function scan(text, path, options) {
  const language = languageOf(path)
  if (language === 'typst') return scanTypst(text, options)
  if (language === 'hayagriva') return scanHayagriva(text)
  return scanLatex(text, path, options)
}
