import {
  EditorState,
  Extension,
  StateEffect,
  StateField,
  Transaction,
} from '@codemirror/state'
import {
  EditorView,
  showTooltip,
  Tooltip,
  ViewPlugin,
  ViewUpdate,
} from '@codemirror/view'
// Only the tooltip: all of Bootstrap would also handle the keys of the editor's menus
import BootstrapTooltip from 'bootstrap/js/dist/tooltip'
import { contextMenuStateField } from './context-menu'
import { mathPreviewStateField } from './math-preview'

// Hides the time of a request, and keeps cards from flashing by
const OPEN_DELAY = 120
// The time to get from the text to the card, or back after a slip
const CLOSE_DELAY = 250

type Range = { from: number; to: number }

export type HoverCardAction = {
  icon: string
  label: string
  run: () => void
}

export type HoverCardContent = {
  elements: HTMLElement[]
  note?: string
  actions?: HoverCardAction[]
}

export type HoverCardOptions<Item extends Range> = {
  /** What is at a position. Asked on every move of the mouse. */
  find: (state: EditorState, pos: number) => Item | null
  /** Asked as soon as the mouse is on an item. Null shows no card. */
  load: (
    item: Item,
    state: EditorState
  ) => Promise<(() => HoverCardContent) | null>
}

type Card = { range: Range; tooltip: Tooltip }

function actionButton({ icon, label, run }: HoverCardAction) {
  const symbol = document.createElement('span')
  symbol.className = 'material-symbols icon-small'
  symbol.ariaHidden = 'true'
  symbol.translate = false
  symbol.textContent = icon
  const button = document.createElement('button')
  button.type = 'button'
  button.className =
    'btn btn-link ol-cm-command-tooltip-link ol-cm-hover-card-action'
  button.ariaLabel = label
  button.append(symbol)
  button.addEventListener('click', run)
  return button
}

/** A card about the text under the mouse, in the box of the maths preview. */
export function hoverCard<Item extends Range>({
  find,
  load,
}: HoverCardOptions<Item>): Extension {
  const setCard = StateEffect.define<Card | null>()

  const cardField = StateField.define<Card | null>({
    create: () => null,
    update(card, transaction) {
      for (const effect of transaction.effects) {
        if (effect.is(setCard)) return effect.value
      }
      if (!card || (!transaction.docChanged && !transaction.selection)) {
        return card
      }
      // Only what others type elsewhere leaves the card open
      if (
        !transaction.annotation(Transaction.remote) ||
        transaction.changes.touchesRange(card.range.from, card.range.to)
      ) {
        return null
      }
      const from = transaction.changes.mapPos(card.range.from, 1)
      const to = transaction.changes.mapPos(card.range.to, -1)
      return { range: { from, to }, tooltip: { ...card.tooltip, pos: from } }
    },
    provide: field => showTooltip.from(field, card => card?.tooltip ?? null),
  })

  class HoverCardPlugin {
    // What the mouse is on, also while its card is loading or was closed
    private item: Range | null = null
    private opening: number | undefined
    private closing: number | undefined

    constructor(private view: EditorView) {}

    update(update: ViewUpdate) {
      if (!update.docChanged) return
      window.clearTimeout(this.opening)
      this.item = update.state.field(cardField)?.range ?? null
    }

    destroy() {
      this.item = null
      window.clearTimeout(this.opening)
      window.clearTimeout(this.closing)
    }

    private at(event: MouseEvent) {
      const { view } = this
      const coords = { x: event.clientX, y: event.clientY }
      // The nearest position, as there is space between the lines
      const pos = view.posAtCoords(coords, false)
      const box = view.coordsAtPos(pos)
      if (!box) return null
      const space = view.defaultLineHeight / 2
      const isNear =
        Math.abs(coords.x - box.left) <= view.defaultCharacterWidth &&
        coords.y >= box.top - space &&
        coords.y <= box.bottom + space
      return isNear ? find(view.state, pos) : null
    }

    move(event: MouseEvent) {
      // The mouse is selecting text, or on its way to the right-click menu
      if (event.buttons || this.hasMenu()) return
      const item = this.at(event)
      const isOn = (range?: Range | null) =>
        item && range?.from === item.from && range.to === item.to
      if (isOn(this.view.state.field(cardField)?.range)) return this.stay()
      if (isOn(this.item)) return
      this.item = item
      window.clearTimeout(this.opening)
      this.closeSoon()
      if (item) this.open(item)
    }

    private hasMenu() {
      return Boolean(
        this.view.state.field(contextMenuStateField, false)?.tooltip
      )
    }

    /** The mouse is on the card or its text. */
    private stay() {
      window.clearTimeout(this.opening)
      window.clearTimeout(this.closing)
      this.closing = undefined
      this.item = this.view.state.field(cardField)?.range ?? null
    }

    leave() {
      this.item = null
      window.clearTimeout(this.opening)
      this.closeSoon()
    }

    close = () => {
      window.clearTimeout(this.opening)
      window.clearTimeout(this.closing)
      this.closing = undefined
      if (this.view.state.field(cardField, false)) {
        this.view.dispatch({ effects: setCard.of(null) })
      }
    }

    private closeSoon() {
      if (this.closing || !this.view.state.field(cardField)) return
      this.closing = window.setTimeout(this.close, CLOSE_DELAY)
    }

    private open(item: Item) {
      const loading = load(item, this.view.state)
      this.opening = window.setTimeout(async () => {
        const content = await loading
        if (this.item !== item || !content || this.hasMenu()) return
        window.clearTimeout(this.closing)
        this.closing = undefined
        this.view.dispatch({
          effects: setCard.of({
            range: { from: item.from, to: item.to },
            tooltip: {
              pos: item.from,
              // The maths preview of the cursor is above its line
              above: !this.view.state.field(mathPreviewStateField, false)
                ?.tooltip,
              create: () => this.build(content()),
            },
          }),
        })
      }, OPEN_DELAY)
    }

    private build({ elements, note, actions = [] }: HoverCardContent) {
      const dom = document.createElement('div')
      dom.className = 'ol-cm-math-tooltip-container'
      const box = document.createElement('div')
      box.className = 'ol-cm-math-tooltip ol-cm-hover-card'
      const body = document.createElement('div')
      body.className = 'ol-cm-hover-card-body'
      body.append(...elements)
      box.append(body)
      const hints: BootstrapTooltip[] = []
      if (note || actions.length) {
        const footer = document.createElement('div')
        footer.className = 'ol-cm-hover-card-footer'
        const text = document.createElement('span')
        text.className = 'ol-cm-hover-card-note'
        text.textContent = note ?? ''
        footer.append(text)
        for (const { icon, label, run } of actions) {
          const button = actionButton({
            icon,
            label,
            run: () => {
              this.close()
              run()
            },
          })
          hints.push(
            new BootstrapTooltip(button, {
              title: label,
              container: 'body',
              trigger: 'hover focus',
            })
          )
          footer.append(button)
        }
        box.append(footer)
      }
      dom.append(box)
      dom.addEventListener('mouseenter', () => this.stay())
      dom.addEventListener('mouseleave', () => this.leave())
      return {
        dom,
        offset: { x: 0, y: 4 },
        destroy: () => hints.forEach(hint => hint.dispose()),
      }
    }
  }

  return [
    cardField,
    ViewPlugin.fromClass(HoverCardPlugin, {
      // Only observed, as the editor has its own uses for these
      eventObservers: {
        mousemove(event) {
          this.move(event)
        },
        mouseleave() {
          this.leave()
        },
        keydown(event) {
          if (event.key === 'Escape') this.close()
        },
        contextmenu() {
          this.close()
        },
      },
    }),
    hoverCardTheme,
  ]
}

// The box, its colours and its text are those of the maths preview
const hoverCardTheme = EditorView.baseTheme({
  '.ol-cm-hover-card': {
    flexDirection: 'column',
    gap: 'var(--spacing-02)',
    marginTop: 0,
    maxWidth: 'min(800px, 90vw)',
    overflow: 'hidden',
  },
  '.ol-cm-hover-card-body': {
    minHeight: 0,
    overflow: 'auto',
    overflowWrap: 'anywhere',
  },
  '.ol-cm-hover-card-footer': {
    display: 'flex',
    flexShrink: 0,
    alignItems: 'center',
    gap: 'var(--spacing-02)',
  },
  '.ol-cm-hover-card-note': {
    flex: 1,
    minWidth: 0,
    marginRight: 'var(--spacing-06)',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  '&light .ol-cm-hover-card-note': { color: 'var(--content-secondary)' },
  '&dark .ol-cm-hover-card-note': { color: 'var(--content-secondary-dark)' },
  '.btn-link.ol-cm-command-tooltip-link.ol-cm-hover-card-action': {
    padding: 'var(--spacing-01)',
  },
})
