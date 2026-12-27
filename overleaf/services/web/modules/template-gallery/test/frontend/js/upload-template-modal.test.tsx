import { expect } from 'chai'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import i18next from 'i18next'
import sinon from 'sinon'
import en from '../../../../../locales/en.json'
import UploadTemplateModal from '../../../frontend/js/components/manage/upload-template-modal'

const storage = { usedBytes: 0, limitBytes: 10 * 1024 * 1024 }

function addZip() {
  const input = document.querySelector<HTMLInputElement>('input[type="file"]')!
  const file = new File(['zip'], 'poster.zip', { type: 'application/zip' })
  fireEvent.change(input, { target: { files: [file] } })
}

describe('Upload template modal', function () {
  let xhr: { restore(): void; onCreate: (request: any) => void }
  let requests: any[]

  beforeEach(function () {
    i18next.addResourceBundle('en', 'translation', en, true, true)
    window.metaAttributesCache.set('ol-csrfToken', 'test-token')
    window.metaAttributesCache.set('ol-ExposedSettings', { maxUploadSize: 1024 } as any)
    // Keeps the upload request open until the test answers it
    requests = []
    xhr = (sinon as any).useFakeXMLHttpRequest()
    xhr.onCreate = request => requests.push(request)
  })

  afterEach(function () {
    xhr.restore()
    cleanup()
    window.metaAttributesCache.delete('ol-csrfToken')
    window.metaAttributesCache.delete('ol-ExposedSettings')
  })

  it('cannot be closed while an upload runs', async function () {
    const onHide = sinon.stub()
    render(
      <UploadTemplateModal storage={storage} onUploaded={() => {}} onHide={onHide} />
    )
    addZip()
    await screen.findByText(en.template_management_uploading)

    expect(screen.queryByRole('button', { name: en.close_dialog })).to.equal(null)
    const cancel = screen.getByRole('button', { name: en.cancel }) as HTMLButtonElement
    expect(cancel.disabled).to.equal(true)
    fireEvent.click(cancel)
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape', code: 'Escape' })
    expect(onHide.called).to.equal(false)
  })

  it('can be closed again after a failed upload', async function () {
    const onHide = sinon.stub()
    render(
      <UploadTemplateModal storage={storage} onUploaded={() => {}} onHide={onHide} />
    )
    addZip()
    await waitFor(() => expect(requests.length).to.equal(1))
    requests[0].respond(
      500,
      { 'Content-Type': 'application/json' },
      JSON.stringify({ error: 'gallery_unavailable' })
    )
    await screen.findByText(en.template_gallery_unavailable_message)

    fireEvent.click(screen.getByRole('button', { name: en.close_dialog }))
    expect(onHide.calledOnce).to.equal(true)
  })

  it('shows the text for gallery_unavailable', async function () {
    render(
      <UploadTemplateModal storage={storage} onUploaded={() => {}} onHide={() => {}} />
    )
    addZip()
    await waitFor(() => expect(requests.length).to.equal(1))
    requests[0].respond(
      503,
      { 'Content-Type': 'application/json' },
      JSON.stringify({ error: 'gallery_unavailable' })
    )
    await screen.findByText(en.template_gallery_unavailable_message)
    expect(screen.queryByText(en.generic_something_went_wrong)).to.equal(null)
  })
})
