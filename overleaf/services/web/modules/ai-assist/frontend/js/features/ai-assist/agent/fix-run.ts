import { ProjectHandle } from './project-handle'
import { TranscriptEntry } from './agent-messages'
import {
  FocusedLogEntry,
  LogIndexEntry,
  renderCompileError,
} from './context/compile-error'
import {
  PREAMBLE_MAX_LINES,
  renderPreamble,
  renderSourceWindow,
  windowFor,
} from './context/fix-source'
import { formatOf } from '../../../../../shared/file-format.mjs'

/**
 * The task block for a fix run.
 *
 * The level is the one interpolated value: calling a warning an "error" would
 * push the model at an overfull hbox to "fix" something the build merely
 * remarked on. The other difference is how a Typst project goes wrong.
 */
export function buildFixTaskBlock(level: string, typst = false): string {
  const kind = level === 'warning' ? 'warning' : 'error'
  const investigate = typst
    ? [
        '   them. The entry\'s line is where Typst noticed the problem, not always',
        '   where it is: a missing #import surfaces at the first use of the name,',
        '   an unclosed bracket or $ surfaces far below itself, and an unknown',
        '   variable is often a typo or a name defined in another file. Check the',
        '   imports at the top of the root file and the compile log index before',
        '   you assume the fix is local.',
      ]
    : [
        '   them. The entry\'s line is where LaTeX noticed the problem, not always',
        '   where it is: a missing \\usepackage in the preamble surfaces at the',
        '   first command that needs it, and an unclosed brace surfaces far below',
        '   itself. Check the preamble and the compile log index before you assume',
        '   the fix is local.',
      ]
  return [
    '<task>',
    `The user clicked "Suggest fix" on the compile ${kind} above. This panel`,
    'has no reply box: nobody can answer you, so never end with a question or',
    'an offer to investigate. Finish the whole job in this run.',
    '',
    '1. Investigate silently: make every tool call first, with no text between',
    ...investigate,
    '2. Call edit_file with the smallest change that fixes this entry — one',
    '   anchor, no drive-by cleanup; the fix may belong in a different file',
    '   from the one the entry names. The user sees your edit as a diff and',
    '   accepts or rejects it, so the edit is a proposal, not a commitment:',
    '   being unsure is not a reason to withhold it. Prefer the least invasive',
    '   fix that works: change an argument before you add a package, and add',
    '   a package before you restructure the author\'s content. For a warning',
    '   the author could live with, still propose the safe change.',
    '3. Wait for the edit_file result — it carries the user\'s decision — then',
    '   write one short text block that matches it. `applied`: the cause in one',
    '   sentence of plain language, and one sentence on what the edit changed.',
    '   `rejected`: nothing changed. If `revise: true`, follow the user\'s note',
    '   and propose a new edit for review. Otherwise, say what you proposed and',
    '   that it was not applied, and do not send another edit. Do not explain the',
    '   error at length, and never replace the edit with instructions for the',
    '   user to carry out.',
    '',
    'compile_project and create_file are not available for this task. Do not',
    'offer to compile; the user will rebuild when they apply your fix.',
    '</task>',
  ].join('\n')
}

/**
 * Reads the code a fix run should start from already knowing.
 *
 * Two small reads — the lines around the entry, and the preamble — replace the
 * project-wide envelope the rail sends. That envelope described the project
 * without quoting a line of it, so every run began by spending tool calls (and
 * whole provider round trips) rediscovering the one or two lines the entry was
 * about. Neither read is allowed to fail the run: without them the model still
 * has the entry, and its tools.
 */
async function readFixSource(
  handle: ProjectHandle,
  focused: FocusedLogEntry
): Promise<string[]> {
  const rootPath = handle.rootDocPath()
  const entryPath = focused.file ?? rootPath
  const blocks: string[] = []

  let windowFrom: number | null = null
  if (entryPath && focused.line !== null) {
    const range = windowFor(focused.line)
    try {
      const { lines } = await handle.readFile(entryPath, range)
      const block = renderSourceWindow({
        path: entryPath,
        from: range.from,
        lines,
        caret: focused.line,
      })
      if (block) {
        blocks.push(block)
        windowFrom = range.from
      }
    } catch {
      // Unreadable file: the model can still reach for read_file itself.
    }
  }

  // The preamble answers the most common class of entry outright — a command
  // whose package was never loaded. Skipped when the window already covers it,
  // which happens for entries near the top of the root document.
  const coversPreamble =
    entryPath === rootPath && windowFrom !== null && windowFrom <= 1
  if (rootPath && !coversPreamble) {
    try {
      const { lines } = await handle.readFile(rootPath, {
        from: 1,
        to: PREAMBLE_MAX_LINES,
      })
      const block = renderPreamble({ path: rootPath, lines })
      if (block) blocks.push(block)
    } catch {
      // Same: absence is survivable, a thrown error is not.
    }
  }

  return blocks
}

/**
 * Builds the single-turn transcript a fix run starts from.
 *
 * Frozen onto the entry like the rail's envelope, but deliberately not the
 * same content: a fix is a local question, so this carries the entry, the code
 * around it and the preamble, rather than a summary of the whole project.
 */
export async function buildFixTranscript({
  handle,
  focused,
  others,
}: {
  handle: ProjectHandle
  focused: FocusedLogEntry
  others: LogIndexEntry[]
}): Promise<TranscriptEntry[]> {
  const errorBlock = renderCompileError({ focused, others })
  const source = await readFixSource(handle, focused)
  const contextText = [...source, errorBlock].join('\n')

  return [
    {
      id: 'u0',
      role: 'user',
      text: buildFixTaskBlock(
        focused.level,
        formatOf(handle.rootDocPath() ?? focused.file) === 'typst'
      ),
      contextText,
      attachments: [],
    },
  ]
}
