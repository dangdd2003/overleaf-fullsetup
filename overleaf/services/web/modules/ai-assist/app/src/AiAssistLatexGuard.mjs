// Refuses an agent edit that adds a LaTeX reference outside the project, or a
// command-execution primitive. The edited document is compiled afterwards, so
// the text the agent introduces must not read files outside the project, run
// commands or write outside the project.
//
// Only what the edit introduces is judged: each finding is counted in the text
// before and after the edit, and an extra one is a refusal. A reference the
// document already had is left alone, so users can edit around it.
//
// This is a guard on the common forms, not a TeX parser. Macros that build a
// path (other than \jobname) are refused outright, because they can expand to
// anything; catcode tricks are out of scope.

/** Commands whose arguments are file names, and how many arguments hold them. */
const FILE_COMMANDS = {
  input: 1,
  '@input': 1,
  include: 1,
  InputIfFileExists: 1,
  IfFileExists: 1,
  includegraphics: 1,
  lstinputlisting: 1,
  verbatiminput: 1,
  VerbatimInput: 1,
  inputminted: 2,
  includepdf: 1,
  includesvg: 1,
  import: 2,
  subimport: 2,
  loadglsentries: 1,
  pdfximage: 1,
  usepackage: 1,
  RequirePackage: 1,
  documentclass: 1,
  LoadClass: 1,
  LoadClassWithOptions: 1,
  bibliography: 1,
  addbibresource: 1,
  addglobalbib: 1,
  addsectionbib: 1,
  graphicspath: 1,
}
/** Comma-separated name lists: each name is a file or package. */
const LIST_COMMANDS = new Set([
  'usepackage',
  'RequirePackage',
  'documentclass',
  'LoadClass',
  'LoadClassWithOptions',
  'bibliography',
  'addbibresource',
  'addglobalbib',
  'addsectionbib',
])
const STREAM_COMMANDS = ['openin', 'openout']
const LUA_COMMANDS = ['directlua', 'luaexec', 'latelua', 'luadirect', 'everylua']
const LUA_DANGER =
  /\b(?:os|io|lfs|package|debug)\s*\.|\b(?:require|dofile|loadfile|loadstring|load)\s*[("'[]/g

/** The text a refused edit is answered with: generic, names no system detail. */
export const LATEX_ESCAPE_MESSAGE =
  'This edit adds a reference to a file outside this project, or to a command-execution primitive, which is not allowed. Use paths relative to the project and remove the reference.'

/** Reads a balanced {...} group starting at text[start]. */
function readGroup(text, start) {
  let depth = 0
  for (let i = start; i < text.length; i++) {
    const ch = text[i]
    if (ch === '\\') {
      i++
      continue
    }
    if (ch === '{') depth++
    else if (ch === '}') {
      depth--
      if (depth === 0) return { value: text.slice(start + 1, i), end: i + 1 }
    }
  }
  return null
}

/**
 * Why a file name escapes the project, or null when it stays inside it. The
 * name is what TeX would open: absolute, parent-relative, home-relative, a
 * pipe, a URL scheme, or built from macros.
 */
export function escapingPath(value) {
  const raw = String(value ?? '').trim()
  if (!raw) return null
  if (/[\0|]/.test(raw)) return 'pipe'
  // kpathsea expands $VAR and ~ in file names
  if (/[$~]/.test(raw)) return 'expansion'
  // \jobname is the document's own name, so it stays in the project
  const withoutJobname = raw.replace(/\\jobname(?![A-Za-z@])/g, 'JOB')
  if (withoutJobname.includes('\\')) return 'macro'
  if (/^[/\\]/.test(withoutJobname)) return 'absolute'
  if (/^[A-Za-z]:/.test(withoutJobname)) return 'drive'
  if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(withoutJobname)) return 'scheme'
  if (withoutJobname.split(/[\\/]/).includes('..')) return 'parent'
  return null
}

/** Shell-escape spellings, after the TeX noise that can split them is removed. */
function shellFindings(text) {
  const flat = text
    .replace(/\\(?:csname|endcsname|string|relax|noexpand|space|empty)(?![A-Za-z@])/g, '')
    .replace(/\s+/g, '')
  const writes = flat.match(/write18/g)?.length ?? 0
  const escapes = flat.match(/(?:\\|\.)(?:pdf|lua)?shell_?escape/gi)?.length ?? 0
  return [
    ...Array(writes).fill('shell:write18'),
    ...Array(escapes).fill('shell:shellescape'),
  ]
}

/** Labels for every file reference, stream and Lua primitive in `text`. */
export function latexEscapeFindings(text) {
  const src = String(text ?? '')
  const found = [...shellFindings(src)]

  for (const cmd of Object.keys(FILE_COMMANDS)) {
    const count = FILE_COMMANDS[cmd]
    const re = new RegExp(`\\\\${cmd}(?![A-Za-z@])`, 'g')
    for (const hit of src.matchAll(re)) {
      let i = hit.index + hit[0].length
      // Optional [...] arguments come first
      for (;;) {
        while (/\s/.test(src[i] ?? '')) i++
        if (src[i] !== '[') break
        const close = src.indexOf(']', i)
        if (close === -1) break
        i = close + 1
      }
      for (let k = 0; k < count; k++) {
        while (/\s/.test(src[i] ?? '')) i++
        if (src[i] === '{') {
          const group = readGroup(src, i)
          if (!group) break
          i = group.end
          const values =
            cmd === 'graphicspath'
              ? [...group.value.matchAll(/\{([^{}]*)\}/g)].map(m => m[1])
              : LIST_COMMANDS.has(cmd)
                ? group.value.split(',')
                : [group.value]
          for (const value of values) {
            const reason = escapingPath(value)
            if (reason) found.push(`path:${cmd}:${reason}:${value.trim()}`)
          }
        } else {
          // An unbraced name runs to the next space or group
          const token = /^[^\s{}\\%]+/.exec(src.slice(i))
          if (!token) break
          i += token[0].length
          const reason = escapingPath(token[0])
          if (reason) found.push(`path:${cmd}:${reason}:${token[0]}`)
        }
      }
    }
  }

  for (const cmd of STREAM_COMMANDS) {
    const re = new RegExp(`\\\\${cmd}(?![A-Za-z@])`, 'g')
    for (const hit of src.matchAll(re)) {
      const rest = src.slice(hit.index + hit[0].length)
      const head = /^\s*(?:\d+|\\[A-Za-z@]+)?\s*=?\s*/.exec(rest)
      let i = head[0].length
      let value
      if (rest[i] === '{') {
        value = readGroup(rest, i)?.value
      } else {
        value = /^[^\s{}\\%]+/.exec(rest.slice(i))?.[0]
      }
      const reason = value === undefined ? null : escapingPath(value)
      if (reason) found.push(`path:${cmd}:${reason}:${value.trim()}`)
    }
  }

  // A file command given another name, or spelled out with \csname, is not
  // seen by the path checks above, so the alias itself is the reference
  const FILE_CMD_NAMES =
    'input|include|openin|openout|write|read|@input|includegraphics|usepackage|IfFileExists|InputIfFileExists'
  for (const m of src.matchAll(
    new RegExp(`\\\\(?:let|futurelet)\\s*\\\\[A-Za-z@]+\\s*=?\\s*\\\\(${FILE_CMD_NAMES})(?![A-Za-z@])`, 'g')
  )) {
    found.push(`alias:${m[1]}`)
  }
  for (const m of src.matchAll(new RegExp(`\\\\csname\\s*(${FILE_CMD_NAMES})(?![A-Za-z@])`, 'g'))) {
    found.push(`csname:${m[1]}`)
  }

  const luaBodies = []
  for (const cmd of LUA_COMMANDS) {
    const re = new RegExp(`\\\\${cmd}\\*?(?![A-Za-z@])`, 'g')
    for (const hit of src.matchAll(re)) {
      let i = hit.index + hit[0].length
      while (/\s/.test(src[i] ?? '')) i++
      if (src[i] === '{') luaBodies.push(readGroup(src, i)?.value ?? '')
    }
  }
  for (const m of src.matchAll(/\\begin\{luacode\*?\}([\s\S]*?)\\end\{luacode\*?\}/g)) {
    luaBodies.push(m[1])
  }
  for (const body of luaBodies) {
    for (const m of body.matchAll(LUA_DANGER)) {
      found.push(`lua:${m[0].replace(/[\s("'[]/g, '')}`)
    }
  }
  return found
}

/**
 * The first reference `after` adds over `before`, as a label, or null when the
 * edit adds none. Pre-existing references are never counted.
 */
export function introducedLatexEscape(before, after) {
  const counts = new Map()
  for (const label of latexEscapeFindings(before)) {
    counts.set(label, (counts.get(label) || 0) + 1)
  }
  for (const label of latexEscapeFindings(after)) {
    const left = counts.get(label) || 0
    if (left > 0) counts.set(label, left - 1)
    else return label
  }
  return null
}
