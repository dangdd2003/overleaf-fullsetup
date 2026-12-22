import {
  fireEvent,
  render,
  screen,
  waitFor,
  cleanup,
} from '@testing-library/react'
import { expect } from 'chai'
import fetchMock from 'fetch-mock'
import AdminUserListPage from '../../frontend/js/components/admin-user-list-page'

const usersResponse = {
  users: [
    {
      _id: 'u1',
      email: 'a@example.com',
      authMethods: [{ type: 'local' }],
      signUpDate: '2024-01-01T00:00:00Z',
      lastLoggedIn: '2026-01-01T00:00:00Z',
      lastActive: '2026-02-01T00:00:00Z',
    },
  ],
  total: 1,
  page: 1,
  limit: 20,
  totalPages: 1,
  counts: {
    status: {
      all: 1,
      active: 1,
      suspended: 0,
      never_logged_in: 0,
      inactive: 0,
      deleted: 2,
    },
    auth: { local: 1, 'oidc:acme': 1 },
    role: { all: 1, admin: 0, user: 1 },
  },
  providers: [{ id: 'acme', name: 'Acme SSO' }],
  pageSizes: [10, 20, 50, 100, 200],
}

const deletedResponse = {
  deletedUsers: [],
  counts: {
    status: { all: 17, deleted: 2 },
    auth: { all: 2, local: 1, 'oidc:archived': 1 },
    role: { all: 2, admin: 1, user: 1 },
  },
  providers: [{ id: 'archived', name: 'Archived SSO' }],
  total: 2,
  page: 1,
  limit: 20,
  totalPages: 1,
}

describe('admin user list query parameters', function () {
  let activeUrls: string[]
  let deletedUrls: string[]

  beforeEach(function () {
    activeUrls = []
    deletedUrls = []
    fetchMock.get(/\/admin\/users\/api\/users\?/, ({ url }) => {
      activeUrls.push(url)
      return usersResponse
    })
    fetchMock.get(/\/admin\/users\/api\/deleted-users\?/, ({ url }) => {
      deletedUrls.push(url)
      return deletedResponse
    })
  })

  afterEach(function () {
    cleanup()
    fetchMock.removeRoutes().clearHistory()
    // the list keeps its query in the URL, so each test starts from a plain list
    window.history.replaceState(null, '', '/')
  })

  it('disables both pagination controls while the next page loads', async function () {
    fetchMock.removeRoutes().clearHistory()
    const result = { ...usersResponse, total: 21, totalPages: 2 }
    let finish!: () => void
    const pending = new Promise<void>(resolve => { finish = resolve })
    fetchMock.get(/\/admin\/users\/api\/users\?/, async ({ url }) => {
      const page = Number(new URL(url, window.location.origin).searchParams.get('page'))
      if (page === 2) await pending
      return { ...result, page }
    })
    render(<AdminUserListPage />)
    const size = await screen.findByRole('button', { name: '20 per page' }) as HTMLButtonElement
    fireEvent.click(await screen.findByRole('button', { name: /go to last page/i }))
    await waitFor(() => expect(size.disabled).to.be.true)
    expect(document.querySelector('.admin-panel-pagination:disabled')).to.exist
    finish()
    await waitFor(() => expect(size.disabled).to.be.false)
    expect(document.querySelector('.admin-panel-pagination:disabled')).to.be.null
  })

  it('sends status, login method, role, sort and page size filters', async function () {
    render(<AdminUserListPage />)
    await waitFor(() => expect(activeUrls.length).to.be.greaterThan(0))
    expect(activeUrls[0]).to.include('sortBy=signUpDate')
    expect(activeUrls[0]).to.include('sortOrder=desc')
    expect(activeUrls[0]).to.include('limit=20')

    // the filters sit in the column headers; their options are always listed
    fireEvent.click(
      await screen.findByRole('button', { name: /^Status/ })
    )
    fireEvent.click(screen.getByRole('menuitem', { name: /^Inactive/ }))
    await waitFor(() =>
      expect(activeUrls.at(-1)).to.include('status=inactive')
    )

    fireEvent.click(
      await screen.findByRole('button', { name: /^Login method/ })
    )
    fireEvent.click(screen.getByRole('menuitem', { name: /^Acme SSO/ }))
    await waitFor(() =>
      expect(activeUrls.at(-1)).to.include('auth=oidc%3Aacme')
    )

    fireEvent.click(
      await screen.findByRole('button', { name: /^Role/ })
    )
    fireEvent.click(screen.getByRole('menuitem', { name: /^Admin/ }))
    await waitFor(() => expect(activeUrls.at(-1)).to.include('role=admin'))

    fireEvent.click(screen.getByRole('menuitem', { name: '50 per page' }))
    await waitFor(() => expect(activeUrls.at(-1)).to.include('limit=50'))
  })

  it('sorts the combined identity column by email or name in either list', async function () {
    render(<AdminUserListPage />)
    fireEvent.click(await screen.findByRole('button', { name: 'Sort by Email' }))
    await waitFor(() => expect(activeUrls.at(-1)).to.include('sortBy=email'))
    expect(activeUrls.at(-1)).to.include('sortOrder=asc')
    fireEvent.click(screen.getByRole('tab', { name: /Deleted users/i }))
    await waitFor(() => expect(deletedUrls.at(-1)).to.include('sortBy=email'))
    fireEvent.click(screen.getByRole('button', { name: 'Sort by Name' }))
    await waitFor(() => expect(deletedUrls.at(-1)).to.include('sortBy=name'))
  })

  it('sorts by last logged in and last active', async function () {
    render(<AdminUserListPage />)
    await waitFor(() => expect(activeUrls.length).to.be.greaterThan(0))

    fireEvent.click(await screen.findByRole('button', { name: /Last logged in/ }))
    await waitFor(() =>
      expect(activeUrls.at(-1)).to.include('sortBy=lastLoggedIn')
    )
    expect(activeUrls.at(-1)).to.include('sortOrder=desc')

    fireEvent.click(screen.getByRole('button', { name: /Last logged in/ }))
    await waitFor(() => expect(activeUrls.at(-1)).to.include('sortOrder=asc'))

    fireEvent.click(screen.getByRole('button', { name: /Last Active/ }))
    await waitFor(() =>
      expect(activeUrls.at(-1)).to.include('sortBy=lastActive')
    )
  })

  it('switches to the deleted view and keeps login method and role filters', async function () {
    render(<AdminUserListPage />)
    await waitFor(() => expect(activeUrls.length).to.be.greaterThan(0))

    fireEvent.click(
      await screen.findByRole('button', { name: /^Login method/ })
    )
    fireEvent.click(screen.getByRole('menuitem', { name: /^Local/ }))
    await waitFor(() => expect(activeUrls.at(-1)).to.include('auth=local'))

    fireEvent.click(
      await screen.findByRole('button', { name: /^Status/ })
    )
    fireEvent.click(screen.getByRole('menuitem', { name: /^Deleted/ }))
    // a request from a finished test can still land here, so wait for the one
    // this view made
    await waitFor(() =>
      expect(deletedUrls.some(url => url.includes('auth=local'))).to.equal(true)
    )
    const deletedUrl = deletedUrls.find(url => url.includes('auth=local'))
    expect(deletedUrl).to.include('role=all')
    expect(deletedUrl).not.to.include('status=')
  })

  it('uses archived role and provider counts without fetching active rows', async function () {
    window.history.replaceState(null, '', '/admin/users?status=deleted')
    render(<AdminUserListPage />)
    fireEvent.click(await screen.findByRole('button', { name: /^Login method/ }))
    const provider = await screen.findByRole('menuitem', { name: 'Archived SSO' })
    expect(provider.querySelector('.admin-panel-filter-count')?.textContent).to.equal('1')
    fireEvent.click(screen.getByRole('button', { name: /^Role/ }))
    const role = screen.getByRole('menuitem', { name: 'Admin' })
    expect(role.querySelector('.admin-panel-filter-count')?.textContent).to.equal('1')
    expect(screen.getByRole('tab', { name: /Active Users.*17/i })).to.exist
    expect(activeUrls).to.be.empty
  })

  it('shows the User administration and Overview tabs', async function () {
    render(<AdminUserListPage />)
    await waitFor(() => expect(activeUrls.length).to.be.greaterThan(0))
    const current = screen.getByRole('link', { name: 'User administration' })
    expect(current.getAttribute('aria-current')).to.equal('page')
    expect(
      screen.getByRole('link', { name: 'Overview' }).getAttribute('href')
    ).to.equal('/admin/users/overview')
  })
})
