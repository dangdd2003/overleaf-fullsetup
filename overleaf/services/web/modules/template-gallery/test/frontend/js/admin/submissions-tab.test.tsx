import { expect } from 'chai'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import fetchMock from 'fetch-mock'
import sinon from 'sinon'
import i18next from 'i18next'
import en from '../../../../../../locales/en.json'
import SubmissionsTab from '../../../../frontend/js/components/admin/submissions-tab'
import AdminUserTemplatesCard from '@modules/admin-user-management/frontend/js/components/admin-user-templates-card'

const owner = 'a'.repeat(24)
const api = '/admin/templates/api/submissions'
const result = {
  items: [{
    id: 'one', token: 'example', title: 'Live', version: 1,
    state: 'published', href: '/templates/live', owner: { id: owner },
    draft: { title: 'Proposed update', version: 2 },
    source: 'project', project: { id: 'p', name: 'Thesis' }, size: null,
    approvable: true, deletable: false,
  }],
  total: 1, totalPages: 1, page: 1, counts: { review: 7, published: 10 },
}

describe('Admin template review', function () {
  beforeEach(function () {
    i18next.addResourceBundle('en', 'translation', en, true, true)
    window.metaAttributesCache.set('ol-csrfToken', 'test-token')
  })

  afterEach(function () {
    sinon.restore()
    cleanup()
    fetchMock.removeRoutes().clearHistory()
    window.metaAttributesCache.delete('ol-csrfToken')
    window.history.replaceState(null, '', '/')
  })

  it('links from a user to their submissions and previews the draft, not the live PDF', async function () {
    fetchMock.get(`${api}?filter=all&owner=${owner}&pageSize=50`, result)
    const card = render(<AdminUserTemplatesCard userId={owner} />)
    const queue = await screen.findByRole('link', { name: 'Review templates' })
    expect(queue.getAttribute('href')).to.equal(`/admin/templates?tab=submissions&owner=${owner}`)
    expect(screen.getByRole('link', { name: 'View PDF' }).getAttribute('href'))
      .to.equal(`${api}/example/files/2/pdf`)
    window.history.replaceState(null, '', queue.getAttribute('href'))
    card.unmount()
    fetchMock.get(`${api}?filter=all&owner=${owner}&page=1&pageSize=25`, result)
    fetchMock.get(`${api}?filter=all&page=1&pageSize=25`, result)
    render(<SubmissionsTab onFlash={() => {}} />)
    const preview = await screen.findByRole('link', { name: 'View PDF' })
    expect(preview.getAttribute('href')).to.equal(`${api}/example/files/2/pdf`)
    expect(screen.getByDisplayValue(owner)).to.exist
    expect(screen.queryByRole('link', { name: owner })).to.equal(null)
    fireEvent.change(screen.getByDisplayValue(owner), { target: { value: '' } })
    await waitFor(() => expect(window.location.search).to.equal('?tab=submissions'))
  })

  it('approves only the previewed draft and reports a stale review', async function () {
    fetchMock.get(`${api}?filter=review&page=1&pageSize=25`, result)
    const url = `${api}/example/approve`
    fetchMock.post(url, { status: 409, body: { error: 'submission_changed' } })
    render(<SubmissionsTab onFlash={() => {}} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Approve' }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Approve' }))
    await screen.findByText(en.template_gallery_submission_changed)
    expect(fetchMock.callHistory.lastCall(url)?.options.body).to.equal(
      JSON.stringify({ expectedVersion: 2 })
    )
  })

  it('retains the draft preview, owner and status in the mobile identity cell', async function () {
    fetchMock.get(`${api}?filter=review&page=1&pageSize=25`, result)
    const media = window.matchMedia('(max-width: 767.98px)')
    sinon.stub(window, 'matchMedia').returns({ ...media, matches: true })
    const { container } = render(<SubmissionsTab onFlash={() => {}} />)
    const title = await screen.findByRole('link', { name: 'Proposed update' })
    const cell = title.closest('td')!
    expect(cell.classList.contains('admin-panel-mobile-identity')).to.equal(true)
    expect(cell.textContent).to.include(owner)
    expect(cell.querySelector('.d-md-none')).to.exist
    expect(title.getAttribute('href')).to.equal(`${api}/example/files/2/pdf`)
    expect(container.querySelector('th:first-child #template-gallery-submissions-status-filter')).to.exist
  })

  it('marks a template of an existing project and offers no delete for it', async function () {
    const upload = {
      ...result.items[0], id: 'two', token: 'uploaded', draft: null, title: 'From a ZIP',
      source: 'upload', project: null, size: 1024, approvable: false, deletable: true,
    }
    fetchMock.get(`${api}?filter=review&page=1&pageSize=25`, {
      ...result, items: [result.items[0], upload],
    })
    render(<SubmissionsTab onFlash={() => {}} />)
    await screen.findByRole('link', { name: 'From a ZIP' })
    const rows = screen.getAllByRole('row').slice(1)
    within(rows[0]).getByText(en.template_management_from_project)
    expect(within(rows[1]).queryByText(en.template_management_from_project)).to.equal(null)
    expect(within(rows[1]).queryByRole('button', { name: 'Approve' })).to.equal(null)
    fireEvent.click(within(rows[0]).getByRole('button', { name: 'More actions' }))
    await within(rows[0]).findByRole('menuitem', { name: 'Unpublish' })
    expect(within(rows[0]).queryByRole('menuitem', { name: 'Delete' })).to.equal(null)
    fireEvent.click(within(rows[1]).getByRole('button', { name: 'More actions' }))
    await within(rows[1]).findByRole('menuitem', { name: 'Delete' })
  })

  it('defaults to the review queue and uses the selected page size', async function () {
    const url = `${api}?filter=review&page=1&pageSize=`
    fetchMock.get(url + '25', result)
    fetchMock.get(url + '50', result)
    render(<SubmissionsTab onFlash={() => {}} />)
    fireEvent.click(await screen.findByRole('button', { name: '25 per page' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '50 per page' }))
    await waitFor(() => expect(fetchMock.callHistory.called(url + '50')).to.equal(true))
  })
})
