// The errors of knitr and R Markdown in an output.log, for the assistant and the
// MCP tools, in the shape of parseTypstLog. The paths are as the log has them.

// A document can print anything into the log, so a longer line is never matched
const MAX_LINE = 1000
const MAX_EXCERPT_LINES = 8
// What LatexMk (log_r_errors) writes above what R said
const HEADER = /^(.+):(\d+): R error: (.*)$/
const HEADER_END = /^l\.\d+\s*$/
// knitr 1.42 and earlier: "lines 10-15 [label] (paper.Rmd)"
const QUITTING_OLD = /^Quitting from lines (\d+)-\d+ (?:\[[^\]]*\] )?\((.+)\)\s*$/
// Newer: "paper.Rmd:10-15 [label]"
const QUITTING = /^Quitting from (?:lines )?(.+):(\d+)-\d+(?: +\[.*)?\s*$/
const ERROR = /^Error(?: in .*?)?\s*:(?:\s+|$)(.*)$/
const PANDOC =
  /^Error (?:at|parsing YAML metadata at) "(.+)" \(line (\d+), column \d+\):?\s*(.*)$/
// An error that LaTeX reports for a line of the R file
const CONCORDANCE = /^! (.*Error.*?) \(from (.+\.[Rr](?:nw|tex|md))#(\d+)\)\s*$/
const PANDOC_WARNING = /^\[WARNING\] (.+)$/
// Where the part of R's output that says what went wrong starts
const CAUSE = /^(?:Quitting from |Error|! |Backtrace)/
const NO_MESSAGE = 'the R code failed'

export function parseRLog(log) {
  const lines = String(log ?? '')
    .split('\n')
    .map(line => (line.length > MAX_LINE ? '' : line.replace(/\r$/, '')))
  const errors = []
  // Counted only when the log shows that R ran: LaTeX documents can print
  // "Error" too
  const unsure = []
  const warnings = []
  let ran = false
  let place = null

  // The line that has the message: the next one when this one has none
  const messageAt = i => {
    for (let j = i; j < Math.min(i + 4, lines.length); j++) {
      const text = lines[j].replace(/^! /, '').trim()
      if (text) return text
    }
    return NO_MESSAGE
  }
  const excerptFrom = (from, to) => {
    const kept = []
    for (let i = from; i < to && kept.length < MAX_EXCERPT_LINES; i++) {
      if (lines[i].trim() && !lines[i].startsWith('Calls:')) kept.push(lines[i])
    }
    return kept.join('\n')
  }
  const entry = (file, line, message, excerpt) => ({
    file,
    line,
    message,
    ...(excerpt ? { excerpt } : {}),
  })

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    let match
    if ((match = HEADER.exec(line))) {
      ran = true
      let end = i + 1
      let cause = -1
      while (end < lines.length && !HEADER_END.test(lines[end])) {
        if (HEADER.test(lines[end])) break
        if (cause === -1 && CAUSE.test(lines[end])) cause = end
        end++
      }
      let message = match[3]
      // knitr put the error in the document and went on
      if (message === NO_MESSAGE && cause !== -1) {
        message = messageAt(
          lines[cause].startsWith('Quitting') ? cause + 1 : cause
        )
      }
      errors.push(
        entry(
          match[1],
          Number(match[2]),
          message,
          excerptFrom(cause === -1 ? i + 1 : cause, end)
        )
      )
      i = end
    } else if ((match = QUITTING_OLD.exec(line))) {
      ran = true
      place = { file: match[2], line: Number(match[1]) }
    } else if ((match = QUITTING.exec(line))) {
      ran = true
      place = { file: match[1], line: Number(match[2]) }
    } else if ((match = PANDOC.exec(line))) {
      ran = true
      const message = match[3] || messageAt(i + 1)
      errors.push(entry(match[1], Number(match[2]), message, excerptFrom(i, i + 3)))
      place = null
    } else if ((match = CONCORDANCE.exec(line))) {
      ran = true
      errors.push(entry(match[2], Number(match[3]), match[1]))
    } else if ((match = ERROR.exec(line))) {
      const message = match[1].replace(/^! /, '').trim() || messageAt(i + 1)
      const found = entry(
        place?.file ?? null,
        place?.line ?? null,
        message,
        excerptFrom(i, i + 4)
      )
      if (place) errors.push(found)
      else unsure.push(found)
      place = null
    } else if (line === 'Execution halted') {
      ran = true
    } else if ((match = PANDOC_WARNING.exec(line))) {
      warnings.push({ file: null, line: null, message: match[1] })
    }
  }
  if (!ran) return { errors: [], warnings: [] }
  return { errors: [...errors, ...unsure], warnings }
}

/**
 * The errors that the LaTeX parser read from the same log, without those that
 * parseRLog has already: the header of an R error, and the "! message" line of
 * R's own output below it.
 */
export function withoutRErrors(latexErrors, rErrors) {
  if (rErrors.length === 0) return latexErrors
  const seen = new Set(rErrors.map(({ line, message }) => `${line}:${message}`))
  return latexErrors.filter(
    ({ line, message }) =>
      !message.startsWith('R error: ') && !seen.has(`${line}:${message}`)
  )
}
