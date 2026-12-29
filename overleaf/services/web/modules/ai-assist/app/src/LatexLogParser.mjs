// Adapter over the shared LaTeX log parser, so the AI-assist compile tools
// read a log exactly as the MCP compile summary does. Keeps the
// LatexLogParser.parse(rawLog, options) API. The one difference is the file
// name: here every entry's file is cleaned of the compile directory and a
// leading "./", so the model sees "chapters/intro.tex" for any kind of entry.

import { parseLatexLog } from '../../../../app/src/Features/PdfInspection/LatexLogParser.mjs'

// Anchored entries strip a prefix; unanchored ones cut the name at the match
const TEX_INSTALL_PREFIX = /\/usr\/local/
const DEFAULT_FILE_BASE_NAMES = [/^compiles\/[^/]+\//, TEX_INSTALL_PREFIX]

/**
 * Strip the compile directory and leading "./" from a log file name, and the
 * TeX install prefix from a system file name.
 */
function normalizeFilePath(
  filePath,
  fileBaseNames = DEFAULT_FILE_BASE_NAMES
) {
  if (!filePath) return filePath
  let cleaned = filePath.trim()
  // Strip leading ./
  cleaned = cleaned.replace(/^\.\//, '')
  // Strip container compile prefixes like /compile/, /compiles/<id>/ or /tmp/<id>/
  let compileRelative = /^\/(?:compile|(?:compiles|tmp)\/[^/]+)\//.test(cleaned)
  cleaned = cleaned.replace(/^\/compile\//, '')
  cleaned = cleaned.replace(/^\/compiles\/[^/]+\//, '')
  cleaned = cleaned.replace(/^\/tmp\/[^/]+\//, '')
  for (const regex of fileBaseNames) {
    if (regex.source.startsWith('^')) {
      if (regex.test(cleaned)) compileRelative = true
      cleaned = cleaned.replace(regex, '')
    } else if (regex.test(cleaned)) {
      // The caller's own compile directory, or the TeX install prefix
      if (regex !== TEX_INSTALL_PREFIX) compileRelative = true
      const parts = cleaned.split(regex)
      cleaned = parts[parts.length - 1].replace(/^\/+/, '')
    }
  }
  cleaned = cleaned.replace(/^\/+/, '')
  // Any other absolute path is a TeX or system file: its name is enough, not
  // the install's directories and versions
  if (!compileRelative && filePath.trim().startsWith('/') && cleaned.includes('/')) {
    cleaned = cleaned.split('/').pop()
  }
  return cleaned
}

export class LatexLogParser {
  static parse(text, options = {}) {
    const fileBaseNames = options.fileBaseNames || DEFAULT_FILE_BASE_NAMES
    return parseLatexLog(text, {
      ignoreDuplicates: options.ignoreDuplicates ?? true,
      normalizeFile: file => normalizeFilePath(file, fileBaseNames),
    })
  }
}
