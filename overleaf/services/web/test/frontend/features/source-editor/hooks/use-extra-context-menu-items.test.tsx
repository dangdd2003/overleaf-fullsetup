import { expect } from 'chai'
import sinon from 'sinon'
import { act, renderHook, waitFor } from '@testing-library/react'
import { EditorState } from '@codemirror/state'
import { CodeMirrorStateContext } from '@/features/source-editor/components/codemirror-context'
import {
  commandDefinitionFilter,
  contextMenuItems,
  contextMenuStateField,
  openContextMenuEffect,
} from '@/features/source-editor/extensions/context-menu'
import { useExtraContextMenuItems } from '@/features/source-editor/hooks/use-extra-context-menu-items'

describe('items that modules add to the context menu', function () {
  function open(check?: () => Promise<boolean>, allows = true) {
    const { state } = EditorState.create({
      doc: 'text',
      extensions: [
        contextMenuStateField,
        commandDefinitionFilter.of(() => allows),
        contextMenuItems.of(() => [
          { label: 'Extra', item: 'rename', check, run: () => {} },
        ]),
      ],
    }).update({ effects: openContextMenuEffect.of({ pos: 2, x: 0, y: 0 }) })
    return renderHook(() => useExtraContextMenuItems(), {
      wrapper: ({ children }) => (
        <CodeMirrorStateContext.Provider value={state}>
          {children}
        </CodeMirrorStateContext.Provider>
      ),
    }).result
  }

  it('enables an item without a check at once', function () {
    expect(open().current.extraItems[0].disabled).to.equal(false)
  })

  it('enables an item once its check says yes', async function () {
    let answer: (value: boolean) => void = () => {}
    const result = open(() => new Promise(resolve => (answer = resolve)))
    expect(result.current.extraItems[0].disabled).to.equal(true)
    answer(true)
    await waitFor(() =>
      expect(result.current.extraItems[0].disabled).to.equal(false)
    )
  })

  it('keeps an item disabled when its check says no', async function () {
    const check = sinon.stub().resolves(false)
    const result = open(check)
    await act(async () => {})
    expect(check).to.have.been.calledOnce
    expect(result.current.extraItems[0].disabled).to.equal(true)
  })

  it('tells whether to offer the jump to a command definition', function () {
    expect(open().current.allowsCommandDefinition).to.equal(true)
    expect(open(undefined, false).current.allowsCommandDefinition).to.equal(
      false
    )
  })
})
