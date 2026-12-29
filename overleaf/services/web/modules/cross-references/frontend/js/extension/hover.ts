import type { EditorState } from '@codemirror/state'
import type { TFunction } from 'i18next'
import { getJSON } from '@/infrastructure/fetch-json'
import { loadMathJax } from '@/features/mathjax/load-mathjax'
import {
  hoverCard,
  type HoverCardAction,
  type HoverCardContent,
} from '@/features/source-editor/extensions/hover-card'
import { repositionAllTooltips } from '@/features/source-editor/extensions/tooltips-reposition'
import { typstMathToLatex } from '@/features/source-editor/languages/typst/math/to-latex'
import { debugConsole } from '@/utils/debugging'
import { referenceAt } from './name-at'
import type { Name, Place, Target } from '../types'

export type HoverOptions = {
  projectId: string
  docId: string
  /** The name of the open document, which says how to read it. */
  path: string
  canRename: () => boolean
  rename: (name: Name) => void
  findUsages: (name: Name) => void
  goToDefinition: (name: Name) => void
  open: (place: Place) => void
  t: () => TFunction
}

const REMEMBER_FOR = 30000
// What is missing may be written at any moment
const REMEMBER_MISSING_FOR = 2000

type Answer = {
  // Null when there is none, and undefined when the request failed
  target: Promise<Target | null | undefined>
  controller: AbortController
  expires: number
}

// Answers are kept for a moment, so that moving the mouse doesn't ask again
function createTargets(projectId: string, docId: string) {
  const answers = new Map<string, Answer>()

  // Stops the requests that are no longer needed
  const abort = (keep?: string) => {
    for (const [key, answer] of answers) {
      if (key !== keep && answer.expires === Infinity) {
        answer.controller.abort()
        answers.delete(key)
      }
    }
  }

  const ask = ({ type, name }: Name) => {
    const query = String(new URLSearchParams({ type, name, doc_id: docId }))
    abort(query)
    const known = answers.get(query)
    if (known && known.expires > Date.now()) return known.target

    const controller = new AbortController()
    const answer = { controller, expires: Infinity } as Answer
    answers.set(query, answer)
    answer.target = getJSON<{ target: Target | null }>(
      `/project/${projectId}/cross-references/target?${query}`,
      // An aborted request must still settle, for those waiting on it
      { signal: controller.signal, swallowAbortError: false }
    ).then(
      ({ target }) => {
        answer.expires =
          Date.now() + (target ? REMEMBER_FOR : REMEMBER_MISSING_FOR)
        return target
      },
      error => {
        if (answers.get(query) === answer) answers.delete(query)
        if (!controller.signal.aborted) debugConsole.warn(error)
        return undefined
      }
    )
    return answer.target
  }

  return ask
}

function line(className: string, text: string) {
  const element = document.createElement('div')
  element.className = className
  element.textContent = text
  return element
}

async function renderEquation(
  element: HTMLElement,
  math: string,
  definitions: string
) {
  const MathJax = await loadMathJax()
  MathJax.texReset([0])
  try {
    await MathJax.tex2svgPromise(definitions)
  } catch {
    // ignore errors thrown during parsing command definitions
  }
  const rendered = await MathJax.tex2svgPromise(math, {
    ...MathJax.getMetricsFor(element, true),
    display: true,
  })
  if (rendered.querySelector('[data-mjx-error], [data-mml-node="merror"]')) {
    throw new Error('MathJax could not typeset the equation')
  }
  element.replaceChildren(rendered)
}

export function describeTarget(target: Target): HoverCardContent {
  if (target.type === 'citation') {
    const { author, title, year, name } = target
    const elements = [line('cross-references-title', title || name)]
    if (author) elements.push(line('cross-references-text', author))
    return { elements, note: year }
  }

  const note = `${target.path}:${target.line}`
  if (target.kind === 'equation' && target.math) {
    const math =
      target.mathLanguage === 'typst'
        ? typstMathToLatex(target.math)
        : target.math
    if (math === null) {
      return { elements: [line('cross-references-source', target.math)], note }
    }
    // Hidden until it is typeset, like the editor's own preview of maths
    const equation = line('cross-references-equation', target.math)
    equation.style.opacity = '0'
    renderEquation(equation, math, target.definitions ?? '')
      .catch(error => {
        debugConsole.warn(error)
        equation.className = 'cross-references-source'
      })
      .then(() => {
        equation.style.opacity = '1'
        repositionAllTooltips()
      })
    return { elements: [equation], note }
  }
  const { title, text } = target
  const elements = []
  if (title) elements.push(line('cross-references-title', title))
  if (text) elements.push(line('cross-references-text', text))
  if (!elements.length) {
    elements.push(line('cross-references-title', target.name))
  }
  return { elements, note }
}

export function referenceCard({
  projectId,
  docId,
  path,
  canRename,
  rename,
  findUsages,
  open,
  t,
}: Omit<HoverOptions, 'goToDefinition'>) {
  const ask = createTargets(projectId, docId)

  return {
    find: (state: EditorState, pos: number) => referenceAt(state, pos, path),
    async load(name: Name) {
      const target = await ask(name)
      if (target === undefined) return null
      return (): HoverCardContent => {
        const translate = t()
        if (!target) {
          const message = translate(
            name.type === 'label'
              ? 'undefined_reference_name'
              : 'undefined_citation_name',
            { name: name.name }
          )
          return { elements: [line('cross-references-text', message)] }
        }
        const found = { ...name, type: target.type }
        const actions: HoverCardAction[] = [
          {
            icon: 'link',
            label: translate('open_target'),
            run: () => open(target),
          },
          {
            icon: 'search',
            label: translate('find_usages'),
            run: () => findUsages(found),
          },
        ]
        if (canRename()) {
          actions.push({
            icon: 'edit',
            label: translate('rename'),
            run: () => rename(found),
          })
        }
        return { ...describeTarget(target), actions }
      }
    },
  }
}

export const referenceHover = (options: HoverOptions) =>
  hoverCard<Name>(referenceCard(options))
