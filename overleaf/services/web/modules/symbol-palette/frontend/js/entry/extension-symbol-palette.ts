import { pickerTooltip } from '../editor/quickPickerTooltip'
import { floatingCardTheme } from '@/features/source-editor/extensions/floating-editor-card'
import { EditorView, ViewPlugin, ViewUpdate, keymap } from '@codemirror/view'
import { Extension, Prec } from '@codemirror/state'
import {
  insertSymbolIntoView,
  isSymbolEntry,
} from '../editor/insertSymbol'
import type { SymbolWithCharacter } from '../data/types'

/**
 * Extension wiring AST-accurate symbol insertion (`editor:insert-symbol`),
 * debounced document-change notifications for `In This Doc`, and the
 * `Alt+S` cursor-anchored quick-picker shortcut.
 */
export const extension = ({ settings }: {
  settings?: Pick<import('../../../../../types/user-settings').UserSettings, 'symbolPaletteMathDelimiters'>
} = {}): Extension => {
  const plugin = ViewPlugin.define(view => {
    let docChangeTimer: ReturnType<typeof setTimeout> | null = null

    const insertListener = (event: Event) => {
      const detail = (event as CustomEvent<SymbolWithCharacter>).detail
      if (!detail) return
      const inserted = insertSymbolIntoView(view, detail, settings?.symbolPaletteMathDelimiters)
      if (inserted && isSymbolEntry(detail)) {
        window.dispatchEvent(
          new CustomEvent('symbol-palette:after-insert', {
            detail: { entry: detail },
          })
        )
      }
    }

    window.addEventListener('editor:insert-symbol', insertListener)

    return {
      update(update: ViewUpdate) {
        if (!update.docChanged) return
        if (docChangeTimer !== null) {
          clearTimeout(docChangeTimer)
        }
        docChangeTimer = setTimeout(() => {
          docChangeTimer = null
          window.dispatchEvent(new CustomEvent('editor:symbol-palette-doc-change'))
        }, 200)
      },
      destroy() {
        window.removeEventListener('editor:insert-symbol', insertListener)
        if (docChangeTimer !== null) {
          clearTimeout(docChangeTimer)
          docChangeTimer = null
        }
      },
    }
  })

  const openQuickPicker = (view: EditorView): boolean => {
    if (view.state.readOnly) {
      return false
    }
    return !window.dispatchEvent(
      new CustomEvent('editor:open-symbol-quick-picker', {
        cancelable: true,
        detail: { toggle: true },
      })
    )
  }

  return [
    plugin,
    pickerTooltip,
    floatingCardTheme,
    Prec.highest(
      keymap.of([
        {
          key: 'Alt-s',
          mac: 'Alt-s',
          run: openQuickPicker,
        },
        {
          key: 'Alt-Shift-s',
          run: openQuickPicker,
        },
        {
          key: 'Alt-S',
          run: openQuickPicker,
        },
        {
          mac: 'Alt-ß',
          run: openQuickPicker,
        },
      ])
    ),
  ]
}
