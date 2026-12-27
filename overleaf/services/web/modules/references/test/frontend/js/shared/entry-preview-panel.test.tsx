import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { expect } from 'chai'
import sinon from 'sinon'
import EntryPreviewPanel from '../../../../frontend/js/library/entry-preview-panel'

const entry = {
  id: 'e1',
  source: 'manual' as const,
  type: 'article',
  key: 'Smith2021',
  fields: { author: 'Smith, Jane', year: '2021', title: 'A title' },
  createdAt: '',
  updatedAt: '',
}
const INVALID = 'The citation key contains characters that are not allowed.'

describe('EntryPreviewPanel', function () {
  const show = () => {
    const invalidDraft = { current: false }
    const onSave = sinon.stub().resolves()
    render(
      <EntryPreviewPanel
        entry={entry}
        invalidDraft={invalidDraft}
        readOnly={false}
        takenKeys={['Jones2020']}
        hasPrev={false}
        hasNext={false}
        onPrev={() => {}}
        onNext={() => {}}
        onClose={() => {}}
        onSave={onSave}
        onDelete={() => {}}
        downloadProps={{}}
        errorMessage={() => 'failed'}
      />
    )
    const key = screen.getByLabelText('Citation key') as HTMLInputElement
    return { invalidDraft, onSave, key }
  }

  for (const bad of ['a b', 'a{b', 'a,b']) {
    it(`shows an error at the key "${bad}", and keeps the edits`, function () {
      const { invalidDraft, onSave, key } = show()
      fireEvent.change(key, { target: { value: bad } })
      fireEvent.blur(key)
      expect(screen.getByText(INVALID)).to.exist
      expect(key.value).to.equal(bad)
      expect(invalidDraft.current).to.equal(true)
      expect(onSave.called).to.equal(false)

      fireEvent.change(key, { target: { value: 'ab' } })
      expect(screen.queryByText(INVALID)).to.equal(null)
      expect(invalidDraft.current).to.equal(false)
      fireEvent.blur(key)
      expect(onSave.firstCall.args[1].key).to.equal('ab')
    })
  }

  it('makes the key again when it was emptied, and saves the other edits', async function () {
    const { invalidDraft, onSave, key } = show()
    fireEvent.change(key, { target: { value: '' } })
    fireEvent.change(screen.getByLabelText('Title'), {
      target: { value: 'Another title' },
    })
    expect(invalidDraft.current).to.equal(false)
    fireEvent.blur(key)
    await waitFor(() => expect(key.value).to.equal('Smith2021'))
    expect(onSave.firstCall.args[1].key).to.equal('Smith2021')
    expect(onSave.firstCall.args[1].fields.title).to.equal('Another title')
  })
})
