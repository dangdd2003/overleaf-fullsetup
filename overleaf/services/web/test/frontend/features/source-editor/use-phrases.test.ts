import { expect } from 'chai'
import { EditorState } from '@codemirror/state'
import { renderHook } from '@testing-library/react'
import { usePhrases } from '@/features/source-editor/hooks/use-phrases'

describe('usePhrases', function () {
  it('translates the search and replace announcements', function () {
    const { result } = renderHook(() => usePhrases())
    const state = EditorState.create({
      extensions: EditorState.phrases.of(result.current),
    })

    expect(state.phrase('replaced $ matches', 1)).to.equal(
      'Matches replaced: 1'
    )
    expect(state.phrase('replaced match on line $', 3)).to.equal(
      'Replaced match on line 3'
    )
  })
})
