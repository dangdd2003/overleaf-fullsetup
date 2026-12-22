import getMeta from '@/utils/meta'
import BibEditor from '../bib-editor/bib-editor'

export const id = 'bib'

// Code is the default for .bib files, as it is upstream
export const defaultVisual = false

export function isVisualEditorAvailable(filename: string): boolean {
  if (!getMeta('ol-ExposedSettings').references?.visualBibEditor) {
    return false
  }
  return filename.toLowerCase().endsWith('.bib')
}

export function getVisualEditorComponent(filename: string) {
  return isVisualEditorAvailable(filename) ? BibEditor : null
}
