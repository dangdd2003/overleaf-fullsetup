// The errors and warnings of a Typst output.log, for the assistant and the MCP
// tools: the LaTeX log parser finds nothing in one.

// The first message, after the progress of package downloads. No TeX log starts
// like this
const LOG =
  /^(?:(?:downloading |[ \t]*[\d.]+ [KMG]?i?B ).*\n|[ \t]*\n)*(?:error|warning): /
const HEADER = /^(error|warning): /
// Anchored: a document can print a line that makes a free search take minutes
const POSITION = /^\s*┌─ (.+):(\d+):\d+\s*$/
// What follows the message when there is no position before it
const AFTER_MESSAGE = /^(?:help: |\s*= hint:)/
const MAX_EXCERPT_LINES = 8

// Where the project calls the package that the error is in, from a line of the
// trace. No single pattern: see POSITION
function callPosition(line) {
  const head = /^\s*(┌─|while) /.exec(line)
  const position = head && /:(\d+):\d+\s*$/.exec(line)
  if (!position) return null
  const start =
    head[1] === 'while' ? line.lastIndexOf(' at ') + 4 : head[0].length
  const file = line.slice(start, position.index)
  return file.startsWith('@') ? null : { file, line: Number(position[1]) }
}

export function parseTypstLog(log) {
  const errors = []
  const warnings = []
  const text = String(log ?? '')
  if (!LOG.test(text)) return { errors, warnings }

  for (const block of text.split(/^(?=(?:error|warning): )/m)) {
    const header = HEADER.exec(block)
    if (!header) continue
    const lines = block.slice(header[0].length).split('\n')
    // The message can span lines, also blank ones; the position ends it
    const at = lines.findIndex(line => POSITION.test(line))
    const after = lines.findIndex(line => AFTER_MESSAGE.test(line))
    let end = at === -1 || (after !== -1 && after < at) ? after : at
    if (end === -1) end = lines.findIndex(line => !line.trim())
    if (end === -1) end = lines.length
    const position = POSITION.exec(lines[at] ?? '')
    let place = {
      file: position?.[1] ?? null,
      line: position ? Number(position[2]) : null,
    }
    const inPackage = place.file?.startsWith('@')
    for (let i = at + 1; inPackage && i < lines.length; i++) {
      const call = callPosition(lines[i])
      if (call) {
        place = call
        break
      }
    }
    const entry = {
      ...place,
      message: lines
        .slice(0, end)
        .filter(line => line.trim())
        .join(' ')
        .trim(),
    }
    if (header[1] === 'warning') {
      warnings.push(entry)
      continue
    }
    const excerpt = lines
      .slice(end === at && !inPackage ? end + 1 : end)
      .filter(line => line.trim())
      .slice(0, MAX_EXCERPT_LINES)
      .join('\n')
    errors.push(excerpt ? { ...entry, excerpt } : entry)
  }
  return { errors, warnings }
}
