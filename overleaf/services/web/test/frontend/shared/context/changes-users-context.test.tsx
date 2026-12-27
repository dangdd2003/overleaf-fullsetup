import { expect } from 'chai'
import { render, waitFor } from '@testing-library/react'
import fetchMock from 'fetch-mock'
import { EditorProviders, PROJECT_ID } from '../../helpers/editor-providers'

const URL = `/project/${PROJECT_ID}/changes/users`

// EditorProviders mounts ChangesUsersProvider
describe('ChangesUsersProvider', function () {
  afterEach(function () {
    fetchMock.removeRoutes().clearHistory()
  })

  it('requests the users when track changes is available', async function () {
    window.metaAttributesCache.set('ol-hasTrackChangesFeature', true)
    render(<EditorProviders />)
    await waitFor(() => expect(fetchMock.callHistory.called(URL)).to.be.true)
  })

  it('sends no request when track changes is not available', async function () {
    window.metaAttributesCache.set('ol-hasTrackChangesFeature', false)
    render(<EditorProviders />)
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(fetchMock.callHistory.called(URL)).to.be.false
  })
})
