import type { Extension } from '@codemirror/state'
import { pendingCitations } from '../citations/completion'
import { liveSearch } from '../citations/live-search'
import { citationPickerTooltip } from '../citations/picker-tooltip'

export const extension = (): Extension => [
  citationPickerTooltip(),
  liveSearch(),
  pendingCitations(),
]
