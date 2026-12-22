import { expect } from 'chai'
import fetchMock from 'fetch-mock'
import { libraryApi } from '../../../frontend/js/library/api'

describe('libraryApi.export', function () {
  afterEach(function () {
    fetchMock.removeRoutes().clearHistory()
  })

  it('sends the ids in the body, so a large selection fits', async function () {
    fetchMock.post('/library/references/export', '@misc{k}')
    const ids = Array.from({ length: 2000 }, (_, i) =>
      i.toString(16).padStart(24, '0')
    )
    await libraryApi.export(ids)
    const call = fetchMock.callHistory.lastCall('/library/references/export')
    expect(JSON.parse(call?.options?.body as string)).to.deep.equal({ ids })
  })
})
