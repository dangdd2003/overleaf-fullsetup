import {
  Extension,
  RangeSet,
  RangeValue,
  StateEffect,
  StateField,
  Text,
} from '@codemirror/state'
import { EditorView, ViewPlugin, ViewUpdate } from '@codemirror/view'
import { linter } from '@codemirror/lint'
import {
  lintSourceConfig,
  renderMessage,
} from '@/features/source-editor/extensions/annotations'
import { debugConsole } from '@/utils/debugging'
import type { Problem, Problems } from '../types'

export type ProblemOptions = {
  /** Asks the server, once it has the latest edits. */
  check: (signal: AbortSignal) => Promise<Problems>
  message: (problem: Problem) => string
  isTypst?: boolean
  delay?: number
}

// What decides which names a line has. Other typing asks nothing.
const NAMES =
  /\\[a-z@]*(?:ref|cite|label|bibitem|input|include)[a-z@]*\*?(?:\[[^\]]*\])*\{[^}]*\}|\blabel\s*=[^,\]]*|@\w+\s*\{[^,]*|\\(?:iffalse|fi)\b/gi

// In Typst, brackets also decide what is a name
const TYPST_NAMES =
  /[<@][\p{L}\p{N}_\-.:]*|"[^"\n]*|\/[/*]|\*\/|`+|[$[\](){}#]|\b(?:include|import|bibliography|label|show|cite|ref|link)\b/gu

function namesIn(names: RegExp, doc: Text, from: number, to: number) {
  let text = doc.sliceString(doc.lineAt(from).from, doc.lineAt(to).to)
  if (names === NAMES) {
    // Strip unescaped LaTeX comments so editing prose after % does not trigger checks,
    // while commenting or uncommenting a name still changes the extracted match set.
    text = text.replace(/(?<!\\)(?:\\\\)*%.*$/gm, '')
  }
  return (text.match(names) ?? []).join('\n')
}

function changesNames(update: ViewUpdate, names: RegExp) {
  let changed = false
  update.changes.iterChangedRanges((fromA, toA, fromB, toB) => {
    changed ||=
      namesIn(names, update.startState.doc, fromA, toA) !==
      namesIn(names, update.state.doc, fromB, toB)
  })
  return changed
}

class ProblemValue extends RangeValue {
  constructor(public problem: Problem) {
    super()
  }
}

const setProblems = StateEffect.define<Problem[]>()

const problemsField = StateField.define<RangeSet<ProblemValue>>({
  create: () => RangeSet.empty,
  update(value, transaction) {
    for (const effect of transaction.effects) {
      if (effect.is(setProblems)) {
        return RangeSet.of(
          effect.value.map(problem =>
            new ProblemValue(problem).range(problem.from, problem.to)
          ),
          true
        )
      }
    }
    return value.map(transaction.changes)
  },
})

/** Warns of references to nothing, and of names that are defined twice. */
export function problemWarnings({
  check,
  message,
  isTypst = false,
  delay = 1500,
}: ProblemOptions): Extension {
  const names = isTypst ? TYPST_NAMES : NAMES
  const checker = ViewPlugin.define(view => {
    let timer: number | undefined
    let controller: AbortController | undefined

    const run = async () => {
      timer = undefined
      const { signal } = (controller = new AbortController())
      const { doc } = view.state
      try {
        const { length, problems } = await check(signal)
        if (signal.aborted) return
        // The offsets are those of the text that the server read
        if (view.state.doc === doc && doc.length === length) {
          view.dispatch({ effects: setProblems.of(problems) })
        }
      } catch (error) {
        if (!signal.aborted) debugConsole.warn(error)
      }
      if (controller?.signal === signal) controller = undefined
    }

    const stop = () => {
      window.clearTimeout(timer)
      controller?.abort()
      timer = undefined
      controller = undefined
    }

    const schedule = () => {
      stop()
      timer = window.setTimeout(run, delay)
    }

    schedule()
    return {
      update(update: ViewUpdate) {
        if (!update.docChanged) return
        // An answer that is on its way would be for the old text
        if (timer || controller || changesNames(update, names)) schedule()
      },
      destroy: stop,
    }
  })

  return [
    problemsField,
    checker,
    linter(
      (view: EditorView) => {
        const diagnostics = []
        const cursor = view.state.field(problemsField).iter()
        for (; cursor.value; cursor.next()) {
          const diagnostic = {
            severity: 'warning' as const,
            message: message(cursor.value.problem),
          }
          diagnostics.push({
            ...diagnostic,
            from: cursor.from,
            to: cursor.to,
            renderMessage: () => renderMessage(diagnostic),
          })
        }
        return diagnostics
      },
      {
        ...lintSourceConfig,
        needsRefresh: update =>
          update.transactions.some(transaction =>
            transaction.effects.some(effect => effect.is(setProblems))
          ),
      }
    ),
  ]
}
