import { type Extension, Prec, StateField } from '@codemirror/state'
import { EditorView, showTooltip, type Tooltip } from '@codemirror/view'
import { closeCompletion, getCompletionTooltip } from '@codemirror/autocomplete'
import i18n from 'i18next'
import { openCitationPicker } from '@/features/source-editor/extensions/citation-picker-bus'
import { getReferencesAccess } from '../providers/references-access'
import { isMac } from '@/shared/utils/os'
import { isInCite } from './cite-target'
import { attachedToPopup } from './completion-popup'

function openPicker(view: EditorView) {
  closeCompletion(view)
  return openCitationPicker(view)
}

function createBox(view: EditorView) {
  const dom = document.createElement('div')
  dom.className = 'ol-cm-references-search-hint'

  const text = document.createElement('div')
  const title = document.createElement('div')
  title.textContent = i18n.t('open_advanced_reference_search')
  text.append(title)
  if (getReferencesAccess()?.citeAutocomplete) {
    const shortcut = document.createElement('div')
    shortcut.textContent = i18n
      .t('shortcut_to_open_advanced_reference_search', {
        ctrlSpace: isMac ? '\u2303 Space' : 'Ctrl-Space',
        altSpace: isMac ? '\u2325 Space' : 'Alt-Space',
      })
      .replace(/<\/?strong>/g, '')
    text.append(shortcut)
  }

  const button = document.createElement('button')
  button.type = 'button'
  button.className = 'btn btn-secondary btn-sm'
  button.textContent = i18n.t('search')

  dom.append(text, button)
  // On mousedown, before the editor loses its selection
  dom.addEventListener('mousedown', event => {
    event.preventDefault()
    openPicker(view)
  })
  button.addEventListener('click', event => {
    // Keyboard activation; a mouse click was handled above
    if (event.detail === 0) openPicker(view)
  })
  return { dom, resize: false, ...attachedToPopup(view) }
}

// A tooltip of its own, there for as long as the completion popup is
const searchBox = StateField.define<Tooltip | null>({
  create: () => null,
  update(value, { state }) {
    const popup = getCompletionTooltip(state)
    if (!popup || !isInCite(state)) return null
    return value?.pos === popup.pos
      ? value
      : { pos: popup.pos, above: false, clip: false, create: createBox }
  },
  provide: field => showTooltip.from(field),
})

const searchBoxTheme = EditorView.baseTheme({
  '.cm-tooltip.ol-cm-references-search-hint': {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 'var(--spacing-05)',
    maxWidth: '95vw',
    padding: 'var(--spacing-02) var(--spacing-04)',
    border: 0,
    borderRadius: 'var(--border-radius-base)',
    boxShadow: '2px 3px 5px rgb(0 0 0 / 20%)',
    backgroundColor: 'var(--bg-info-01)',
    color: 'var(--white)',
    fontFamily: 'var(--bs-body-font-family)',
    fontSize: 'var(--font-size-02)',
    lineHeight: 'var(--line-height-02)',
    cursor: 'pointer',
  },
  '.ol-cm-references-search-hint .btn': {
    flexShrink: 0,
    borderColor: 'var(--border-primary-themed)',
    backgroundColor: 'var(--bg-primary-themed)',
    color: 'var(--content-primary-themed)',
    '&:hover': {
      backgroundColor: 'var(--bg-tertiary-themed)',
    },
  },
})

/** The "Open advanced reference search" box under a cite command's popup. */
export const citationPickerTooltip = (): Extension =>
  getReferencesAccess()?.referencePicker
    ? [Prec.lowest(searchBox), searchBoxTheme]
    : []
