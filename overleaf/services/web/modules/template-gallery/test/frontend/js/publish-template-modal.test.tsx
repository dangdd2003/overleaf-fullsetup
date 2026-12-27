import { expect } from 'chai'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import fetchMock from 'fetch-mock'
import i18next from 'i18next'
import en from '../../../../../locales/en.json'
import PublishTemplateModal from '../../../frontend/js/components/publish/publish-template-modal'

const projectId = 'a'.repeat(24)
const path = `/gallery/api/projects/${projectId}/template`

describe('Editor template submission', function () {
  afterEach(function () {
    cleanup()
    fetchMock.removeRoutes().clearHistory()
    window.metaAttributesCache.delete('ol-csrfToken')
  })

  it('requests a fresh server compile without an editor build and detects a stale form', async function () {
    i18next.addResourceBundle('en', 'translation', en, true, true)
    window.metaAttributesCache.set('ol-csrfToken', 'test-token')
    fetchMock.post(path, { status: 409, body: { error: 'submission_changed' } })
    render(
      <PublishTemplateModal
        show
        onHide={() => {}}
        source={{ projectId }}
        projectName="Thesis"
        userName="Author"
        data={{ mode: 'review', template: null }}
        onChanged={() => {}}
      />
    )
    await screen.findByText(en.template_gallery_publish_snapshot)
    fireEvent.click(screen.getByRole('button', { name: 'Submit for review' }))
    await waitFor(() => expect(fetchMock.callHistory.called(path)).to.equal(true))
    const body = JSON.parse(String(fetchMock.callHistory.lastCall(path)?.options.body))
    expect(body).to.include({ expectedVersion: 0, title: 'Thesis' })
    expect(body).not.to.have.property('build')
    await screen.findByText(en.template_gallery_submission_changed)
  })
})
