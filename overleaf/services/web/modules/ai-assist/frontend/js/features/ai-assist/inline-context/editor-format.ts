import { language } from '@codemirror/language'
import type { EditorState } from '@codemirror/state'
import { openDocName } from '@/features/source-editor/extensions/doc-name'
import { formatOf } from '../../../../../shared/file-format.mjs'

export type FileFormat =
  | 'latex'
  | 'typst'
  | 'bib'
  | 'markdown'
  | 'code'
  | 'text'

const FORMAT_OF_LANGUAGE: Record<string, FileFormat> = {
  typst: 'typst',
  bibtex: 'bib',
  markdown: 'markdown',
  python: 'code',
}

/** What the open document is written in: its name decides, else its language. */
export function formatOfState(state: EditorState): FileFormat {
  const name = state.facet(openDocName)
  if (name) return formatOf(name) as FileFormat
  return FORMAT_OF_LANGUAGE[state.facet(language)?.name ?? ''] ?? 'latex'
}
