import { Extension } from '@codemirror/state'
import { sourceOnly } from '@/features/source-editor/extensions/visual/visual'
import { lazyExtension } from './gate-extension'

// The visual editor hides parts of the source, so changes are reviewed on the card there.
export const extension = (options: {
  currentDoc: { currentDoc: { doc_id: string } }
  showVisual: boolean
}): Extension =>
  sourceOnly(
    options.showVisual,
    lazyExtension(() =>
      import(/* webpackChunkName: "ai-assist-extension-edit-review" */ '../edit-review/extension').then(m =>
        m.extension(options.currentDoc.currentDoc.doc_id)
      )
    )
  )
