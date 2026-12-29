import { EditorState } from '@codemirror/state'
import { language, syntaxTree } from '@codemirror/language'

export const isTypst = (state: EditorState) =>
  state.facet(language)?.name === 'typst'

export type Style = 'strong' | 'emphasis'

/** Whether all of the selection is bold or italic. */
export const isStyled = (state: EditorState, style: Style) =>
  state.selection.ranges.every(range => {
    const has = (pos: number, side: -1 | 1) =>
      syntaxTree(state).resolveInner(pos, side).name.split('_').includes(style)
    return range.empty
      ? has(range.from, -1) && has(range.from, 1)
      : has(range.from, 1) && has(range.to, -1)
  })
