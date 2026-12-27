import { expect } from 'chai'
import sinon from 'sinon'
import { render, waitFor, fireEvent } from '@testing-library/react'
import { EditorView } from '@codemirror/view'
import { completionStatus } from '@codemirror/autocomplete'
import { MentionsInput } from '@/shared/components/mentions-input'
import { EditorProviders } from '../../helpers/editor-providers'

describe('<MentionsInput />', function () {
  beforeEach(function () {
    window.metaAttributesCache.set('ol-splitTestVariants', {
      'email-notifications': 'enabled',
      'comment-mentions': 'enabled',
    })
  })

  async function renderAndTypeAt() {
    const onSubmit = sinon.stub()
    const { container } = render(
      <EditorProviders>
        <MentionsInput onSubmit={onSubmit} className="mentions-under-test" />
      </EditorProviders>
    )
    const host = container.querySelector('.mentions-under-test')!
    const view = await waitFor(() => {
      const dom = host.shadowRoot?.querySelector<HTMLElement>('.cm-editor')
      expect(dom).to.exist
      return EditorView.findFromDOM(dom!)!
    })
    view.focus()
    view.dispatch({
      changes: { from: 0, insert: '@' },
      selection: { anchor: 1 },
      userEvent: 'input.type',
    })
    await waitFor(() => expect(completionStatus(view.state)).to.equal('active'))
    return { view, onSubmit }
  }

  function pressEnter(view: EditorView) {
    fireEvent.keyDown(view.contentDOM, { key: 'Enter', keyCode: 13 })
  }

  it('picks the mention on Enter while the list is open', async function () {
    const { view, onSubmit } = await renderAndTypeAt()
    pressEnter(view)
    expect(onSubmit).not.to.have.been.called
    await waitFor(() => expect(view.state.doc.toString()).to.match(/^@\[/))
  })
})
