import { fireEvent, render, screen, waitFor, cleanup } from '@testing-library/react'
import { expect } from 'chai'
import fetchMock from 'fetch-mock'
import sinon from 'sinon'
import AdminUserListPage from '../../frontend/js/components/admin-user-list-page'
import UserStatusBadge from '../../frontend/js/components/user-status-badge'

const usersResponse = {
  users: [
    {
      _id: 'u1',
      email: 'a@example.com',
      first_name: 'Ada',
      status: 'suspended',
      authMethods: [{ type: 'local' }],
      signUpDate: '2024-01-01T00:00:00Z',
    },
  ],
  total: 1,
  page: 1,
  limit: 20,
  totalPages: 1,
  counts: {
    status: { all: 1, active: 0, suspended: 1, never_logged_in: 0, inactive: 0, deleted: 0 },
    auth: { local: 1 },
    role: { all: 1, admin: 0, user: 1 },
  },
  providers: [],
  enabledLogins: { ldap: false, saml: false },
}

describe('admin user list table layout', function () {
  beforeEach(function () {
    fetchMock.get(/\/admin\/users\/api\/users\?/, usersResponse)
    fetchMock.get(/\/admin\/users\/api\/deleted-users\?/, {
      deletedUsers: [{
        _id: 'archive-id',
        deleterData: { deletedUserId: 'original-id' },
        user: { _id: 'original-id', email: 'archived@example.com' },
      }],
      total: 1,
      page: 1,
      limit: 20,
      totalPages: 1,
    })
  })

  afterEach(function () {
    sinon.restore()
    cleanup()
    fetchMock.removeRoutes().clearHistory()
    window.history.replaceState(null, '', '/')
  })

  it('sends an activation email for a pending local account', async function () {
    fetchMock.removeRoutes().clearHistory()
    fetchMock.get(/\/admin\/users\/api\/users\?/, {
      ...usersResponse,
      users: [{ ...usersResponse.users[0], status: 'pending' }],
    })
    fetchMock.post('/admin/users/api/users/u1/send-activation', {
      success: true, emailSent: true, link: 'https://example.com/activate', expiresAt: '2030-01-01T00:00:00Z',
    })
    render(<AdminUserListPage />)
    fireEvent.click(await screen.findByRole('button', { name: 'More actions' }))
    fireEvent.click(screen.getByText('Send activation email'))
    await waitFor(() => expect(fetchMock.callHistory.called('/admin/users/api/users/u1/send-activation')).to.be.true)
  })

  it('opens the existing pending activation link without sending email', async function () {
    fetchMock.removeRoutes().clearHistory()
    fetchMock.get(/\/admin\/users\/api\/users\?/, {
      ...usersResponse,
      users: [{ ...usersResponse.users[0], status: 'pending' }],
    })
    fetchMock.post('/admin/users/api/users/u1/activation-link', {
      link: 'https://example.com/existing-activation', expiresAt: '2030-01-01T00:00:00Z',
    })
    render(<AdminUserListPage />)
    fireEvent.click(await screen.findByRole('button', { name: 'More actions' }))
    fireEvent.click(screen.getByText('Copy activation link'))
    await screen.findByDisplayValue('https://example.com/existing-activation')
    expect(fetchMock.callHistory.called('/admin/users/api/users/u1/send-activation')).to.be.false
  })

  it('keeps filters and selection available alongside compact mobile identity details', async function () {
    const media = window.matchMedia('(max-width: 767.98px)')
    sinon.stub(window, 'matchMedia').returns({ ...media, matches: true })
    render(<AdminUserListPage />)
    const identity = (await screen.findByRole('link', { name: 'Ada' })).closest('td')!
    expect(identity.className).to.contain('admin-panel-mobile-identity')
    expect(identity.querySelector('.admin-panel-badges')).not.to.equal(null)
    expect(screen.getAllByRole('button', { name: /^Login method/ })).to.have.length(1)
    expect(screen.getAllByRole('button', { name: /^Role/ })).to.have.length(1)
    expect(screen.getAllByRole('button', { name: /^Status/ })).to.have.length(1)
    expect(screen.getByRole('checkbox', { name: /Select user/ })).to.exist
  })

  it('leaves the own account out of select all', async function () {
    window.metaAttributesCache.set('ol-user_id', 'me')
    fetchMock.removeRoutes().clearHistory()
    fetchMock.get(/\/admin\/users\/api\/users\?/, {
      ...usersResponse,
      users: [
        { ...usersResponse.users[0], status: 'active' },
        { ...usersResponse.users[0], _id: 'me', email: 'me@example.com', status: 'active' },
      ],
    })
    render(<AdminUserListPage />)
    const all = (await screen.findByRole('checkbox', {
      name: 'Select all active users on page',
    })) as HTMLInputElement
    fireEvent.click(all)
    expect(all.checked).to.be.true
    const row = (name: string) =>
      screen.getByRole('checkbox', { name: `Select user ${name}` }) as HTMLInputElement
    expect(row('a@example.com').checked).to.be.true
    expect(row('me@example.com').checked).to.be.false
    window.metaAttributesCache.delete('ol-user_id')
  })

  it('shows the chosen status in the column header', async function () {
    render(<AdminUserListPage />)
    fireEvent.click(await screen.findByRole('button', { name: /^Status/ }))
    fireEvent.click(screen.getByRole('menuitem', { name: /^Inactive/ }))
    const status = await screen.findByRole('button', { name: /^Status: Inactive/ })
    expect(status.closest('th')).to.exist
  })

  it('opens a deleted account by user ID rather than archive ID', async function () {
    window.history.replaceState(null, '', '/admin/users?status=deleted')
    render(<AdminUserListPage />)
    const link = await screen.findByRole('link', { name: 'archived@example.com' })
    expect(link.getAttribute('href')).to.equal('/admin/users/original-id')
  })

  it('links each row to its account with a Manage icon', async function () {
    render(<AdminUserListPage />)
    const manage = await screen.findByRole('link', { name: 'Manage' })
    expect(manage.getAttribute('href')).to.equal('/admin/users/u1')
  })

  it('shows the row name, with the email under it', async function () {
    render(<AdminUserListPage />)
    await screen.findByRole('link', { name: 'Ada' })
    await waitFor(() => screen.getByText('a@example.com', { selector: '.admin-panel-secondary' }))
  })

  it('maps the account status to the shared badge variants', function () {
    const { unmount: unmountSuspended } = render(<UserStatusBadge status="suspended" />)
    expect(screen.getByText('Suspended').className).to.include('admin-panel-badge-danger')
    unmountSuspended()
    const { unmount: unmountPending } = render(<UserStatusBadge status="pending" />)
    expect(screen.getByText('Pending').className).to.include('admin-panel-badge-warning')
    unmountPending()
    render(<UserStatusBadge status="active" isAdmin />)
    expect(screen.getByText('Active').className).to.include('admin-panel-badge-positive')
    expect(screen.getByText('Admin').className).to.include('admin-panel-badge-info')
  })
})
