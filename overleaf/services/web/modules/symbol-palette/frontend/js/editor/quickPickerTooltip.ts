import { StateEffect, StateField } from '@codemirror/state'
import { showTooltip, type Tooltip } from '@codemirror/view'
import { floatingCard, floatingTooltip } from '@/features/source-editor/extensions/floating-editor-card'

const create = floatingCard({
  className: 'symbol-picker-tooltip',
  useWindowWidth: true,
})
export const setPickerOpen = StateEffect.define<boolean>()
export const pickerTooltip = StateField.define<Tooltip | null>({
  create: () => null,
  update(tooltip, tr) {
    for (const effect of tr.effects) {
      if (effect.is(setPickerOpen)) {
        return effect.value ? floatingTooltip(tr.state.selection.main.head, create) : null
      }
    }
    return tooltip && tr.docChanged
      ? floatingTooltip(tr.changes.mapPos(tooltip.pos), create)
      : tooltip
  },
  provide: field => showTooltip.from(field),
})
