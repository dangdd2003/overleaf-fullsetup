import {
  fireEvent,
  render,
  screen,
  waitFor,
  cleanup,
  within,
} from '@testing-library/react'
import { expect } from 'chai'
import sinon from 'sinon'
import fetchMock from 'fetch-mock'
import AdminUserProjectsCard from '../../frontend/js/components/admin-user-projects-card'
import AdminUserTemplatesCard from '../../frontend/js/components/admin-user-templates-card'
import UserProjectActionModal from '../../frontend/js/components/user-project-action-modal'

const USER_ID = 'user-1'
const projectsUrl = `/admin/users/api/users/${USER_ID}/projects`

// The card's list request carries its filters in the query string
const projectsMatcher = new RegExp(`${projectsUrl}\\?`)

function lastProjectsRequest() {
  return fetchMock.callHistory.calls(projectsMatcher).at(-1)?.url || ''
}

const liveProjects = {
  projects: [
    {
      _id: 'p1',
      name: 'Thesis',
      lastUpdated: '2026-09-01T00:00:00Z',
      collaboratorCount: 2,
      accessLevel: 'private',
      status: 'archived',
      deletedAt: null,
    },
  ],
  total: 1,
  counts: { all: 1, active: 0, archived: 1, trashed: 0, deleted: 1 },
  page: 1,
  totalPages: 1,
}

const deletedProjects = {
  projects: [
    {
      _id: 'p2',
      name: 'Old draft',
      lastUpdated: '2026-08-01T00:00:00Z',
      collaboratorCount: 0,
      accessLevel: 'private',
      status: 'deleted',
      deletedAt: '2026-09-02T00:00:00Z',
    },
  ],
  total: 1,
  counts: { all: 1, active: 0, archived: 1, trashed: 0, deleted: 1 },
  page: 1,
  totalPages: 1,
}

describe('admin user projects', function () {
  afterEach(function () {
    cleanup()
    fetchMock.removeRoutes().clearHistory()
    window.metaAttributesCache.delete('ol-navbar')
  })

  it('clears stale templates on a failed page and allows going back', async function () {
    const url = `/admin/templates/api/submissions?filter=all&owner=${USER_ID}`
    fetchMock.get(`${url}&pageSize=50`, {
      items: [{ id: 'one', token: 'demo', title: 'First draft', version: 1, state: 'review' }],
      total: 51,
    })
    fetchMock.get(`${url}&page=2&pageSize=50`, 500)
    render(<AdminUserTemplatesCard userId={USER_ID} />)
    await screen.findByText('First draft')
    fireEvent.click(screen.getByRole('button', { name: /go to last page/i }))
    await screen.findByText('Could not load templates.')
    expect(screen.queryByText('First draft')).to.be.null
    fireEvent.click(screen.getByRole('button', { name: /go to first page/i }))
    await screen.findByText('First draft')
    expect(screen.queryByText('Could not load templates.')).to.be.null
  })

  describe('UserProjectActionModal', function () {
    it('deletes one project through the single endpoint', async function () {
      const endpoint = `/admin/users/api/users/${USER_ID}/projects/p1/delete`
      fetchMock.post(endpoint, { success: true, projectId: 'p1' })
      const onSuccess = sinon.stub()
      const onHide = sinon.stub()

      render(
        <UserProjectActionModal
          show
          onHide={onHide}
          userId={USER_ID}
          action="delete"
          projects={[{ _id: 'p1', name: 'Thesis' }]}
          onSuccess={onSuccess}
        />
      )

      fireEvent.click(screen.getByRole('button', { name: 'Delete' }))

      await waitFor(() => expect(onHide.calledOnce).to.be.true)
      expect(fetchMock.callHistory.called(endpoint)).to.be.true
      expect(onSuccess.calledOnce).to.be.true
      expect(onSuccess.firstCall.args[0]).to.contain('Thesis')
    })

    it('purges several projects through the batch endpoint and keeps the modal open on partial failure', async function () {
      const endpoint = `/admin/users/api/users/${USER_ID}/projects/batch-purge`
      fetchMock.post(endpoint, {
        succeeded: ['p1'],
        failed: [{ projectId: 'p2', error: 'project_not_found' }],
      })
      const onSuccess = sinon.stub()
      const onHide = sinon.stub()

      render(
        <UserProjectActionModal
          show
          onHide={onHide}
          userId={USER_ID}
          action="purge"
          projects={[
            { _id: 'p1', name: 'Thesis' },
            { _id: 'p2', name: 'Old draft' },
          ]}
          onSuccess={onSuccess}
        />
      )

      fireEvent.click(
        screen.getByRole('button', { name: 'Permanently Delete' })
      )

      await screen.findByText(
        '1 of the selected projects could not be updated.'
      )
      expect(onHide.called).to.be.false
      expect(onSuccess.calledOnce).to.be.true
      expect(onSuccess.firstCall.args[0]).to.equal(
        'Project "Thesis" permanently deleted.'
      )
      const [, opts] = fetchMock.callHistory.lastCall(endpoint)!.args as any
      const body = JSON.parse(opts.body)
      expect(body.projectIds).to.deep.equal(['p1', 'p2'])
    })
  })

  describe('AdminUserProjectsCard', function () {
    function renderCard() {
      return render(
        <AdminUserProjectsCard
          userId={USER_ID}
          userEmail="user@example.com"
          onError={sinon.stub()}
          onSuccess={sinon.stub()}
        />
      )
    }

    // the status filter lives in the column header
    function chooseStatus(name: string) {
      fireEvent.click(screen.getByRole('button', { name: /^Status/ }))
      fireEvent.click(screen.getByRole('menuitem', { name: new RegExp(`^${name}\\b`) }))
    }

    it('lists the owned projects with their status, and asks for the deleted list', async function () {
      fetchMock.get(projectsMatcher, ({ url }) =>
        url.includes('status=deleted') ? deletedProjects : liveProjects
      )
      renderCard()

      await screen.findByText('Thesis')
      expect(lastProjectsRequest()).to.contain('status=all')
      expect(screen.getAllByText('Archived')).to.not.be.empty

      chooseStatus('Deleted')

      await screen.findByText('Old draft')
      const url = lastProjectsRequest()
      expect(url).to.contain('status=deleted')
      expect(url).to.contain('sort=deletedAt')
      expect(screen.getByRole('button', { name: 'Restore' })).to.exist
    })

    it('shows search-scoped status counts and gates admin detail links without changing editor links', async function () {
      window.metaAttributesCache.set('ol-navbar', { canDisplayProjectUrlLookup: true } as any)
      fetchMock.get(projectsMatcher, liveProjects)
      renderCard()
      const link = await screen.findByRole('link', { name: 'Thesis' })
      expect(link.getAttribute('href')).to.equal('/admin/project/p1')
      expect(screen.getByRole('link', { name: 'Open Project' }).getAttribute('href')).to.equal('/project/p1')
      fireEvent.click(screen.getByRole('button', { name: /^Status/ }))
      expect(screen.getByRole('menuitem', { name: /^Archived/ }).textContent).to.contain('1')
      expect(screen.getByRole('menuitem', { name: /^Active/ }).textContent).to.contain('0')
    })

    it('does not link project names when admin lookup is unavailable', async function () {
      fetchMock.get(projectsMatcher, liveProjects)
      renderCard()
      await screen.findByText('Thesis')
      expect(screen.queryByRole('link', { name: 'Thesis' })).to.be.null
      expect(screen.getByRole('link', { name: 'Open Project' }).getAttribute('href')).to.equal('/project/p1')
    })

    it('keeps project access and collaborator details available on mobile', async function () {
      fetchMock.get(projectsMatcher, liveProjects)
      renderCard()
      const name = await screen.findByText('Thesis')
      const row = name.closest('tr')!
      const mobileDetails = row.querySelector('.d-md-none')!
      expect(mobileDetails.textContent).to.contain('2')
      expect(mobileDetails.textContent).to.contain('Private')
      expect(within(row).getByRole('link', { name: 'Open Project' })).to.exist
      expect(screen.getByRole('button', { name: /^Status/ })).to.exist
    })

    it('sorts by a column header and reports it with aria-sort', async function () {
      fetchMock.get(projectsMatcher, liveProjects)
      renderCard()
      await screen.findByText('Thesis')

      const nameHeader = screen.getByRole('columnheader', {
        name: /Project name/,
      })
      expect(nameHeader.getAttribute('aria-sort')).to.equal('none')

      fireEvent.click(within(nameHeader).getByRole('button'))

      await waitFor(() =>
        expect(
          screen
            .getByRole('columnheader', { name: /Project name/ })
            .getAttribute('aria-sort')
        ).to.equal('ascending')
      )
      expect(lastProjectsRequest()).to.contain('sort=name')
      expect(lastProjectsRequest()).to.contain('order=asc')
    })

    it('shows the bulk bar for the selected rows, with restore and purge on the deleted list', async function () {
      fetchMock.get(projectsMatcher, ({ url }) =>
        url.includes('status=deleted') ? deletedProjects : liveProjects
      )
      renderCard()
      await screen.findByText('Thesis')

      chooseStatus('Deleted')
      await screen.findByText('Old draft')

      fireEvent.click(screen.getByRole('checkbox', { name: 'Select project' }))

      expect(screen.getByRole('button', { name: 'Restore Selected' })).to.exist
      expect(screen.getByRole('button', { name: 'Purge Selected' })).to.exist
      expect(screen.queryByRole('button', { name: 'Change owner' })).to.be.null
    })

    it('offers download, change owner and delete on live lists', async function () {
      fetchMock.get(projectsMatcher, liveProjects)
      renderCard()
      await screen.findByText('Thesis')

      fireEvent.click(screen.getByRole('checkbox', { name: 'Select project' }))

      expect(screen.getByRole('button', { name: 'Download' })).to.exist
      expect(screen.getAllByRole('button', { name: 'Change owner' })).to.not.be
        .empty
      expect(screen.getByRole('button', { name: 'Delete Selected' })).to.exist
    })
  })
})
