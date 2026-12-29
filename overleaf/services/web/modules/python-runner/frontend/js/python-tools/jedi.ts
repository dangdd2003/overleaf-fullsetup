import {
  EditorState,
  Extension,
  StateEffect,
  StateField,
} from '@codemirror/state'
import {
  EditorView,
  keymap,
  showTooltip,
  Tooltip,
  ViewPlugin,
  ViewUpdate,
} from '@codemirror/view'
import { CompletionContext, CompletionResult } from '@codemirror/autocomplete'
import { syntaxTree } from '@codemirror/language'
import { pythonLanguage } from '@codemirror/lang-python'
import type { TFunction } from 'i18next'
import { hoverCard } from '@/features/source-editor/extensions/hover-card'
import { debugConsole } from '@/utils/debugging'
import { createPythonWorker } from '../create-python-worker'
import { WorkerClient } from './worker-client'

/** Line from 1, column from 0, as the editor:gotoLine event takes them. */
export type Definition = { path: string; line: number; column: number }

type Signature = { name: string; params: string[]; index: number | null }

type JediAnswers = {
  complete: string[]
  signature: Signature | null
  hover: { docs: string; definition: Definition | null }
  definition: Definition | null
}

type ProjectFile = { path: string; code: string }

export type JediOptions = {
  getPath: () => string | null
  openDefinition: (definition: Definition) => void
  t: TFunction
}

const SIGNATURE_DELAY = 100

let client: WorkerClient<JediAnswers> | null = null

function jedi() {
  if (!client) {
    client = new WorkerClient<JediAnswers>(() => createPythonWorker('jedi-worker'))
  }
  return client
}

/** Loads Pyodide, Jedi and the packages `code` imports, and reads them. */
export function warmUp(code: string) {
  jedi().send({ opened: true, code })
}

/** Gives Jedi the project's scripts. */
export function openProject(files: ProjectFile[], code: string) {
  jedi().send({ files, code })
}

async function ask<Kind extends keyof JediAnswers>(
  kind: Kind,
  state: EditorState,
  pos: number,
  { getPath }: JediOptions
) {
  const path = getPath()
  if (!path) return null
  const line = state.doc.lineAt(pos)
  try {
    return await jedi().ask(kind, {
      code: state.doc.toString(),
      path,
      line: line.number,
      column: pos - line.from,
    })
  } catch (error) {
    // Jedi can fail on unfinished code: show nothing for it
    debugConsole.warn(error)
    return null
  }
}

const nodeAt = (state: EditorState, pos: number, side: -1 | 1) =>
  syntaxTree(state).resolveInner(pos, side)

const isText = (name: string) => /String|Comment/.test(name)

function argListStart(state: EditorState, pos: number) {
  for (let node = nodeAt(state, pos, -1); node.parent; node = node.parent) {
    if (node.name === 'ArgList' && node.from < pos) return node.from
  }
  return null
}

/**
 * Members, imports and keyword arguments. The Python language already
 * completes local names, keywords and builtins.
 */
export const completionSource =
  (options: JediOptions) =>
  async (context: CompletionContext): Promise<CompletionResult | null> => {
    const { state, pos, explicit } = context
    const from = context.matchBefore(/\w*/)?.from ?? pos
    const before = state.sliceDoc(state.doc.lineAt(pos).from, from)
    const member =
      /(^\s*|[\w)\]}'"])\.$/.test(before) && !/(^|\W)\d+\.$/.test(before)
    const node = nodeAt(state, pos, -1)
    const importing =
      /^\s*(from|import)\s/.test(before) ||
      node.name === 'ImportStatement' ||
      node.parent?.name === 'ImportStatement'
    if (!member && !importing) {
      if (from === pos && !explicit) return null
      if (argListStart(state, pos) === null) return null
    }
    if (isText(nodeAt(state, from, -1).name) && !/['"]\.$/.test(before)) {
      return null
    }

    const labels = await ask('complete', state, pos, options)
    if (!labels || context.aborted) return null
    return {
      from,
      options: labels
        .filter(label => member || importing || label.endsWith('='))
        .map(label => ({ label, boost: label.startsWith('_') ? -1 : 0 })),
      validFor: /^\w*$/,
    }
  }

function buildSignature({ name, params, index }: Signature) {
  const dom = document.createElement('div')
  dom.className = 'ol-cm-math-tooltip-container'
  const box = document.createElement('div')
  box.className = 'ol-cm-math-tooltip ol-cm-hover-card'
  const text = document.createElement('div')
  text.className = 'python-tooltip-code'
  box.append(text)
  dom.append(box)
  text.append(`${name}(`)
  params.forEach((param, i) => {
    if (i > 0) text.append(', ')
    const element = document.createElement(i === index ? 'strong' : 'span')
    element.textContent = param
    text.append(element)
  })
  text.append(')')
  return dom
}

const setSignature = StateEffect.define<Tooltip | null>()

const signatureField = StateField.define<Tooltip | null>({
  create: () => null,
  update(tooltip, tr) {
    for (const effect of tr.effects) {
      if (effect.is(setSignature)) return effect.value
    }
    return tooltip && tr.docChanged
      ? { ...tooltip, pos: tr.changes.mapPos(tooltip.pos) }
      : tooltip
  },
  provide: field => showTooltip.from(field),
})

// Opens on "(" or ",", then follows the cursor until it leaves the call
function startsArgument(update: ViewUpdate) {
  let found = false
  if (update.transactions.some(tr => tr.isUserEvent('input'))) {
    update.changes.iterChanges((_fromA, _toA, _fromB, _toB, inserted) => {
      found ||= /[(,]/.test(inserted.toString())
    })
  }
  return found
}

const signatureHelp = (options: JediOptions): Extension => [
  signatureField,
  ViewPlugin.define(view => {
    let timer: number | undefined
    let destroyed = false

    const refresh = async () => {
      const { doc, selection } = view.state
      const { head } = selection.main
      const signature = await ask('signature', view.state, head, options)
      if (
        destroyed ||
        view.state.doc !== doc ||
        view.state.selection.main.head !== head
      ) {
        return
      }
      view.dispatch({
        effects: setSignature.of(
          signature && {
            pos: argListStart(view.state, head) ?? head,
            above: true,
            create: () => ({ dom: buildSignature(signature) }),
          }
        ),
      })
    }

    return {
      update(update) {
        if (!update.docChanged && !update.selectionSet) return
        if (update.state.field(signatureField) || startsArgument(update)) {
          window.clearTimeout(timer)
          timer = window.setTimeout(refresh, SIGNATURE_DELAY)
        }
      },
      destroy() {
        destroyed = true
        window.clearTimeout(timer)
      },
    }
  }),
  keymap.of([
    {
      key: 'Escape',
      run(view) {
        if (!view.state.field(signatureField)) return false
        view.dispatch({ effects: setSignature.of(null) })
        return true
      },
    },
  ]),
]

const hoverDocs = (options: JediOptions) =>
  hoverCard({
    find(state, pos) {
      const word = state.wordAt(pos)
      return word && !isText(nodeAt(state, pos, 1).name) ? word : null
    },
    async load(word, state) {
      const answer = await ask('hover', state, word.from, options)
      if (!answer) return null
      const { docs, definition } = answer
      const line = state.doc.lineAt(word.from)
      const isDefinition =
        definition?.path === options.getPath() &&
        definition?.line === line.number &&
        definition?.column === word.from - line.from
      const target = isDefinition ? null : definition
      if (!docs && !target) return null

      return () => {
        const text = document.createElement('div')
        text.className = 'python-tooltip-code'
        text.textContent = docs || state.sliceDoc(word.from, word.to)
        return {
          elements: [text],
          note: target ? `${target.path}:${target.line}` : undefined,
          actions: target
            ? [
                {
                  icon: 'link',
                  label: options.t('go_to_definition'),
                  run: () => options.openDefinition(target),
                },
              ]
            : [],
        }
      }
    },
  })

const goToDefinition = (options: JediOptions) => (view: EditorView) => {
  const { state } = view
  ask('definition', state, state.selection.main.head, options).then(
    definition => {
      if (definition) options.openDefinition(definition)
    }
  )
  return true
}

export const jediTools = (options: JediOptions): Extension => [
  pythonLanguage.data.of({ autocomplete: completionSource(options) }),
  signatureHelp(options),
  hoverDocs(options),
  keymap.of([{ key: 'F12', run: goToDefinition(options) }]),
]
