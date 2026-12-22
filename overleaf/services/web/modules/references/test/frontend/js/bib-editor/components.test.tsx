import { render, waitFor } from '@testing-library/react'
import { expect } from 'chai'
import sinon from 'sinon'
import EntryForm from '../../../../frontend/js/shared/entry-form'

describe('EntryForm', () => {
  it('suggests a citation key from the first author and year', async () => {
    const onChange = sinon.spy()
    render(
      <EntryForm
        value={{ type: 'article', key: '', fields: { author: 'Smith, Jane', year: '2021' } }}
        onChange={onChange}
        takenKeys={[]}
      />
    )
    await waitFor(() =>
      expect(onChange.lastCall.args[0].key).to.equal('Smith2021')
    )
  })

  it('suffixes a suggested key that is taken', async () => {
    const onChange = sinon.spy()
    render(
      <EntryForm
        value={{ type: 'article', key: '', fields: { author: 'Smith, Jane', year: '2021' } }}
        onChange={onChange}
        takenKeys={['Smith2021']}
      />
    )
    await waitFor(() =>
      expect(onChange.lastCall.args[0].key).to.equal('Smith2021a')
    )
  })
})
