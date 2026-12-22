import { Extension } from '@codemirror/state'
import getMeta from '@/utils/meta'

// With sandboxed compiles, .Rmd is a root document type, so the editor offers
// it the LaTeX visual mode. .Rmd is Markdown: claiming it here keeps the LaTeX
// decorations off, opens it in code mode and gives it its own last-used mode.
export const id = 'rmd'
export const defaultVisual = false

// A match that adds nothing: the Markdown source stays as it is
const NO_DECORATIONS: Extension = [[]]

function isRootDocType() {
  return getMeta('ol-ExposedSettings').validRootDocExtensions.some(
    ext => ext.toLowerCase() === 'rmd'
  )
}

export function getExtensions(ext: string): Extension {
  return ext === 'rmd' && isRootDocType() ? NO_DECORATIONS : []
}
