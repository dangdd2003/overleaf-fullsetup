import { expect } from 'chai'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import fetchMock from 'fetch-mock'
import i18next from 'i18next'
import sinon from 'sinon'
import en from '../../../../../locales/en.json'
import MyTemplates from '../../../frontend/js/components/manage/my-templates'

const api = '/user/templates/api/templates'
const content = {
  version: 1, author: 'Ada', description: '', license: 'cc_by_4.0', category: '',
  draft: null, review: null, updatedAt: '2026-01-01T00:00:00.000Z',
}
const fromProject = {
  ...content, id: '1', token: 'projectaaaaa', title: 'Thesis', state: 'published',
  href: '/latex/templates/thesis/projectaaaaa', source: 'project',
  project: { id: 'p1', name: 'My thesis' }, size: null, deletable: false,
}
const uploaded = {
  ...content, id: '2', token: 'uploadbbbbbb', title: 'Poster', author: '', license: 'other',
  state: 'uploaded', href: '/latex/templates/poster/uploadbbbbbb', source: 'upload',
  project: null, size: 2048, deletable: true,
}
const response = {
  mode: 'review',
  templates: [fromProject, uploaded],
  storage: { usedBytes: 2048, limitBytes: 10 * 1024 * 1024 },
  userName: 'Ada Lovelace',
}

async function openMenu(title: string) {
  const row = (await screen.findByRole('link', { name: title })).closest('tr')!
  fireEvent.click(within(row).getByRole('button', { name: 'More actions' }))
  await within(row).findByRole('menuitem', { name: en.template_gallery_admin_submissions_download_zip })
  return within(row)
}

describe('My templates', function () {
  beforeEach(function () {
    i18next.addResourceBundle('en', 'translation', en, true, true)
    window.metaAttributesCache.set('ol-csrfToken', 'test-token')
    window.metaAttributesCache.set('ol-ExposedSettings', { maxUploadSize: 1024 } as any)
  })

  afterEach(function () {
    cleanup()
    fetchMock.removeRoutes().clearHistory()
    window.metaAttributesCache.delete('ol-csrfToken')
    window.metaAttributesCache.delete('ol-ExposedSettings')
  })

  it('says why the template of a project cannot be deleted', async function () {
    fetchMock.get(api, response)
    render(<MyTemplates onFlash={() => {}} />)
    const row = await openMenu('Thesis')
    const item = row.getByRole('menuitem', { name: /^Delete/ })
    expect(item.textContent).to.include(
      en.template_management_delete_needs_no_project
    )
    fireEvent.click(item)
    expect(screen.queryByRole('dialog')).to.equal(null)
  })

  it('tags the template of a project, which can be unpublished but not deleted', async function () {
    fetchMock.get(api, response)
    fetchMock.delete(`${api}/projectaaaaa/publication`, { template: null })
    const onFlash = sinon.stub()
    render(<MyTemplates onFlash={onFlash} />)
    const row = await openMenu('Thesis')
    row.getByText(en.template_management_from_project)
    fireEvent.click(row.getByRole('menuitem', { name: 'Unpublish' }))

    const dialog = within(await screen.findByRole('dialog'))
    dialog.getByText(new RegExp(en.template_management_unpublish_review))
    fireEvent.click(dialog.getByRole('button', { name: 'Unpublish' }))
    await waitFor(() => expect(onFlash.calledOnce).to.equal(true))
    const call = fetchMock.callHistory.lastCall(`${api}/projectaaaaa/publication`)
    expect(call?.options.body).to.equal(JSON.stringify({ expectedVersion: 1, updateOnly: false }))
  })

  it('publishes and deletes an upload, which has no tag', async function () {
    fetchMock.get(api, response)
    fetchMock.post(`${api}/uploadbbbbbb/publication`, {
      mode: 'review', template: { ...uploaded, state: 'pending' },
    })
    const onFlash = sinon.stub()
    render(<MyTemplates onFlash={onFlash} />)
    const row = await openMenu('Poster')
    expect(row.queryByText(en.template_management_from_project)).to.equal(null)
    row.getByRole('menuitem', { name: 'Delete' })
    expect(row.queryByRole('menuitem', { name: 'Unpublish' })).to.equal(null)

    fireEvent.click(row.getByRole('button', { name: 'Publish' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Submit for review' }))
    await waitFor(() => expect(onFlash.calledOnce).to.equal(true))
    expect(onFlash.firstCall.args[0].content).to.equal(en.template_management_submitted)
    const call = fetchMock.callHistory.lastCall(`${api}/uploadbbbbbb/publication`)
    expect(JSON.parse(String(call?.options.body))).to.include({
      title: 'Poster', author: 'Ada Lovelace', license: 'cc_by_4.0', expectedVersion: 1,
    })
  })

  it('offers only own projects that have no template yet', async function () {
    fetchMock.get(api, response)
    fetchMock.get('/user/projects', {
      projects: [
        { _id: 'p1', name: 'My thesis', accessLevel: 'owner' },
        { _id: 'p2', name: 'Slides', accessLevel: 'owner' },
        { _id: 'p3', name: 'Shared', accessLevel: 'readWrite' },
      ],
    })
    render(<MyTemplates onFlash={() => {}} />)
    fireEvent.click(await screen.findByRole('button', { name: en.template_management_publish_project }))
    await screen.findByRole('option', { name: 'Slides' })
    expect(screen.queryByRole('option', { name: 'My thesis' })).to.equal(null)
    expect(screen.queryByRole('option', { name: 'Shared' })).to.equal(null)
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'p2' } })
    fireEvent.click(screen.getByRole('button', { name: 'Next' }))
    expect(await screen.findByDisplayValue('Slides')).to.exist
  })

  it('has no publish actions while submissions are off', async function () {
    fetchMock.get(api, { ...response, mode: null })
    render(<MyTemplates onFlash={() => {}} />)
    await screen.findByText(en.template_gallery_publish_submissions_disabled)
    expect(screen.queryByRole('button', { name: en.template_management_upload })).to.equal(null)
    expect(screen.queryByRole('button', { name: 'Publish' })).to.equal(null)
  })
})
