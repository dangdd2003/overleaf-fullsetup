import type { LatexLogEntry, ParseResult } from './latex-log-parser'

export type TypstLogEntry = LatexLogEntry & { column?: number }

const HEADER_REGEX = /^(error|warning|help): /
const LOCATION_REGEX = /^\s*┌─ (.+):(\d+):(\d+)\s*$/
// The first message, after the progress of package downloads. A TeX log never
// starts like this: it has a banner, or with PhiTeX the files read
const LOG_REGEX =
  /^(?:(?:downloading |[ \t]*[\d.]+ [KMG]?i?B ).*\n|[ \t]*\n)*(?:error|warning): /

// Messages of clsi's LatexRunner, not of Typst: they have no details to show
const RULE_IDS: Record<string, string> = {
  'Typst needs a .typ file as the main document': 'hint_typst_needs_typ_file',
  'this version of Typst is not on the server, choose another one':
    'hint_typst_version_missing',
  'the main document is a .typ file and the compiler is not Typst. Choose Typst if it is offered, or a LaTeX file as the main document':
    'hint_typ_file_needs_typst',
}

export const isTypstLog = (log: string) => LOG_REGEX.test(log)

// Where the project calls the package that the error is in, from a line of the
// trace. One pattern for the whole line would take minutes on a crafted log
const callPosition = (text: string) => {
  const head = text.match(/^\s*(┌─|while) /)
  const position = head && text.match(/:(\d+):(\d+)\s*$/)
  if (!position) return
  const start =
    head[1] === 'while' ? text.lastIndexOf(' at ') + 4 : head[0].length
  const file = text.slice(start, position.index)
  if (file.startsWith('@')) return
  return { file, line: Number(position[1]), column: Number(position[2]) }
}

export default function parseTypstLog(log: string): ParseResult {
  const blocks: string[][] = []
  const text = log.replace(/\r\n?/g, '\n')
  for (const line of text.split('\n')) {
    if (HEADER_REGEX.test(line)) {
      blocks.push([line])
    } else {
      blocks[blocks.length - 1]?.push(line)
    }
  }

  const entries: TypstLogEntry[] = []
  const hashes = new Set<string>()
  let previous: TypstLogEntry | undefined

  for (const block of blocks) {
    const raw = block.join('\n').trimEnd() + '\n'
    const level = block[0].match(HEADER_REGEX)![1]

    // `help:` says more about the error before it
    if (level === 'help' && previous) {
      previous.content += '\n' + raw
      previous.raw += '\n' + raw
      if (!previous.file) {
        Object.assign(previous, block.map(callPosition).find(Boolean))
      }
      continue
    }

    let start = block.findIndex(line => LOCATION_REGEX.test(line))
    const location = start < 0 ? null : block[start].match(LOCATION_REGEX)!
    if (start < 0) {
      // the message ends at the first blank line or hint
      start = block.findIndex(line => /^\s*(= hint:|$)/.test(line))
      if (start < 0) start = block.length
    }

    const message = block
      .slice(0, start)
      .join('\n')
      .replace(HEADER_REGEX, '')
      .trim()

    previous = {
      ...(Object.hasOwn(RULE_IDS, message) && { ruleId: RULE_IDS[message] }),
      file: location?.[1],
      line: location ? Number(location[2]) : null,
      column: location ? Number(location[3]) : undefined,
      level: level === 'warning' ? 'warning' : 'error',
      message,
      content: block.slice(start).join('\n').trimEnd(),
      raw,
    }
    entries.push(previous)
  }

  for (const entry of entries) {
    if (!entry.file?.startsWith('@')) continue
    for (const line of (entry.content ?? '').split('\n')) {
      const call = callPosition(line)
      if (call) {
        Object.assign(entry, call)
        break
      }
    }
  }

  const all = entries.filter(entry => {
    if (hashes.has(entry.raw)) return false
    hashes.add(entry.raw)
    return true
  })

  return {
    all,
    errors: all.filter(entry => entry.level === 'error'),
    warnings: all.filter(entry => entry.level === 'warning'),
    typesetting: [],
    files: [],
  }
}
