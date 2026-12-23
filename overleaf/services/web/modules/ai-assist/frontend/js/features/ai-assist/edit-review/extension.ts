import {
  EditorState,
  Extension,
  Facet,
  Range,
  StateEffect,
  StateField,
  Text,
  Transaction,
} from '@codemirror/state'
import { Decoration, EditorView, ViewPlugin, WidgetType } from '@codemirror/view'
import i18next from 'i18next'
import { getFileExtension } from '@/features/source-editor/utils/file'
import type { EditChange } from '../agent/project-handle'
import { highlightCodeLines } from '../hooks/use-editor-code-highlight'
import {
  ChangeDecision,
  decideChange,
  getPendingEdits,
  PendingEdit,
  subscribePendingEdits,
} from './store'

const refresh = StateEffect.define<null>()

const reviewedDoc = Facet.define<string, string>({
  combine: values => values[0] ?? '',
})

type PlacedChange = {
  edit: PendingEdit
  change: EditChange
  /** 1-based among the edit's changes */
  index: number
  from: number
  to: number
  /** An insertion after the last line of the document */
  atEnd: boolean
  /** Whether the lines to replace are still there as reviewed */
  found: boolean
}

type Place = { from: number; to: number; atEnd: boolean }

function isIntact(doc: Text, change: EditChange, { from, to, atEnd }: Place): boolean {
  if (from > to) return false
  if (change.oldLines.length === 0) {
    return atEnd ? from === doc.length : doc.lineAt(from).from === from
  }
  return (
    doc.lineAt(from).from === from &&
    doc.lineAt(to).to === to &&
    doc.sliceString(from, to) === change.oldLines.join('\n')
  )
}

export function placeChange(doc: Text, change: EditChange): Place | null {
  if (change.oldLines.length === 0) {
    if (change.startLine === doc.lines + 1) {
      return { from: doc.length, to: doc.length, atEnd: true }
    }
    if (change.startLine < 1 || change.startLine > doc.lines) return null
    const from = doc.line(change.startLine).from
    return { from, to: from, atEnd: false }
  }
  const last = change.startLine + change.oldLines.length - 1
  if (change.startLine < 1 || last > doc.lines) return null
  const placed = {
    from: doc.line(change.startLine).from,
    to: doc.line(last).to,
    atEnd: false,
  }
  return isIntact(doc, change, placed) ? placed : null
}

function collect(doc: Text, docId: string, known: PlacedChange[]): PlacedChange[] {
  const items: PlacedChange[] = []
  for (const edit of getPendingEdits()) {
    if (edit.docId !== docId) continue
    edit.changes.forEach((change, i) => {
      const index = i + 1
      const old = known.find(item => item.edit.id === edit.id && item.change.id === change.id)
      if (old) {
        items.push({ ...old, edit, change, index })
        return
      }
      // A change the document no longer fits is left to the card
      const place = placeChange(doc, change)
      if (place) items.push({ edit, change, index, ...place, found: true })
    })
  }
  return items
}

function sameItems(a: PlacedChange[], b: PlacedChange[]): boolean {
  return (
    a.length === b.length &&
    a.every((item, i) => {
      const other = b[i]
      return (
        item.edit === other.edit &&
        item.change === other.change &&
        item.index === other.index &&
        item.from === other.from &&
        item.to === other.to &&
        item.atEnd === other.atEnd &&
        item.found === other.found
      )
    })
  )
}

function moveItem(item: PlacedChange, tr: Transaction): PlacedChange {
  const hasOld = item.change.oldLines.length > 0
  const from = tr.changes.mapPos(item.from, hasOld || item.atEnd ? 1 : -1)
  const to = hasOld ? tr.changes.mapPos(item.to, -1) : from
  const placed = { from, to, atEnd: item.atEnd }
  if (isIntact(tr.newDoc, item.change, placed)) return { ...item, ...placed, found: true }
  // Undo can bring the lines back at their first position
  const again = placeChange(tr.newDoc, item.change)
  if (again) return { ...item, ...again, found: true }
  return { ...item, ...placed, found: false }
}

export const editReviewField = StateField.define<PlacedChange[]>({
  create(state) {
    return collect(state.doc, state.facet(reviewedDoc), [])
  },
  update(value, tr) {
    let next = value
    if (tr.docChanged) next = next.map(item => moveItem(item, tr))
    for (const effect of tr.effects) {
      if (effect.is(refresh)) {
        const rebuilt = collect(tr.newDoc, tr.startState.facet(reviewedDoc), next)
        next = sameItems(next, rebuilt) ? next : rebuilt
      }
    }
    return next
  },
})

const LINE_CLASS = 'ai-edit-review-del'

class EditReviewWidget extends WidgetType {
  constructor(
    readonly edit: PendingEdit,
    readonly change: EditChange,
    readonly index: number
  ) {
    super()
  }

  eq(other: EditReviewWidget) {
    return (
      other.edit.id === this.edit.id &&
      other.change === this.change &&
      other.index === this.index &&
      other.edit.decisions[other.change.id] === this.edit.decisions[this.change.id]
    )
  }

  ignoreEvent() {
    return true
  }

  toDOM(view: EditorView) {
    const total = this.edit.changes.length
    const root = document.createElement('div')
    root.className = 'ai-edit-review'
    root.setAttribute('role', 'group')
    root.setAttribute(
      'aria-label',
      i18next.t('ai_assist_edit_review_change', 'Change __index__ of __total__', {
        index: this.index,
        total,
      })
    )

    if (this.change.newLines.length) {
      const highlighted = highlightCodeLines(
        this.change.newLines.join('\n'),
        getFileExtension(this.edit.path) ?? ''
      )
      this.change.newLines.forEach((line, i) => {
        const row = document.createElement('div')
        row.className = 'ai-edit-review-ins'
        const segments = highlighted?.[i]
        if (!line) {
          row.appendChild(document.createElement('br'))
        } else if (segments?.length) {
          for (const segment of segments) {
            if (segment.className) {
              const span = document.createElement('span')
              span.className = segment.className
              span.textContent = segment.text
              row.appendChild(span)
            } else {
              row.appendChild(document.createTextNode(segment.text))
            }
          }
        } else {
          row.textContent = line
        }
        root.appendChild(row)
      })
    }

    const actions = document.createElement('div')
    actions.className = 'ai-edit-review-actions'
    const decision = this.edit.decisions[this.change.id]
    if (decision === 'accepted') {
      const badge = document.createElement('span')
      badge.className = 'badge badge-themed ai-assist-neutral-badge'
      badge.textContent = i18next.t('ai_assist_decision_accepted', 'Accepted')
      actions.appendChild(badge)
    } else if (!decision) {
      actions.appendChild(this.button(view, 'rejected'))
      actions.appendChild(this.button(view, 'accepted'))
    }
    root.appendChild(actions)
    return root
  }

  private button(view: EditorView, kind: ChangeDecision) {
    const accept = kind === 'accepted'
    const total = this.edit.changes.length
    const button = document.createElement('button')
    button.type = 'button'
    button.className = accept
      ? 'd-inline-grid btn btn-primary btn-sm'
      : 'd-inline-grid btn btn-secondary btn-sm'
    button.setAttribute(
      'aria-label',
      accept
        ? i18next.t('ai_assist_edit_review_accept_aria', 'Accept change __index__ of __total__', {
            index: this.index,
            total,
          })
        : i18next.t('ai_assist_edit_review_reject_aria', 'Reject change __index__ of __total__', {
            index: this.index,
            total,
          })
    )
    const label = document.createElement('span')
    label.className = 'button-content'
    label.textContent = accept
      ? i18next.t('accept', 'Accept')
      : i18next.t('reject', 'Reject')
    button.appendChild(label)
    button.addEventListener('click', event => {
      event.preventDefault()
      const fromKeyboard = event.detail === 0
      void decideChange(this.edit.id, this.change.id, kind)
      if (fromKeyboard) {
        // The buttons are gone after the decision, so keep focus in the review
        const next = view.dom.querySelector<HTMLElement>('.ai-edit-review button')
        if (next) next.focus()
        else view.focus()
      }
    })
    return button
  }
}

const decorations = EditorView.decorations.compute(
  [editReviewField, EditorState.readOnly],
  state => {
    if (state.readOnly) return Decoration.none
    const ranges: Range<Decoration>[] = []
    for (const item of state.field(editReviewField)) {
      if (!item.found || item.edit.decisions[item.change.id] === 'rejected') continue
      const hasOld = item.change.oldLines.length > 0
      if (hasOld) {
        let pos = item.from
        while (pos <= item.to) {
          const line = state.doc.lineAt(pos)
          ranges.push(Decoration.line({ class: LINE_CLASS }).range(line.from))
          pos = line.to + 1
        }
      }
      const block = hasOld || item.atEnd
      ranges.push(
        Decoration.widget({
          widget: new EditReviewWidget(item.edit, item.change, item.index),
          block: true,
          side: block ? 1 : -1,
        }).range(block ? item.to : item.from)
      )
    }
    return Decoration.set(ranges, true)
  }
)

const plugin = ViewPlugin.define(view => ({
  destroy: subscribePendingEdits(() => view.dispatch({ effects: refresh.of(null) })),
}))

const theme = EditorView.baseTheme({
  '.cm-line.ai-edit-review-del': {
    background: 'color-mix(in srgb, var(--content-danger-themed) 14%, transparent)',
  },
  '.ai-edit-review-ins': {
    background: 'color-mix(in srgb, var(--content-positive-themed) 14%, transparent)',
    padding: '0 2px 0 6px',
    whiteSpace: 'break-spaces',
    overflowWrap: 'anywhere',
  },
  '.ai-edit-review-actions': {
    display: 'flex',
    justifyContent: 'flex-end',
    gap: 'var(--spacing-02)',
    padding: 'var(--spacing-01) var(--spacing-02)',
    fontFamily: 'var(--bs-body-font-family)',
  },
})

export const extension = (docId: string): Extension => [
  reviewedDoc.of(docId),
  editReviewField,
  decorations,
  plugin,
  theme,
]
