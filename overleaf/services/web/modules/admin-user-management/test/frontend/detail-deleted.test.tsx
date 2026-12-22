import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { expect } from 'chai'
import fetchMock from 'fetch-mock'
import AdminUserDetailPage from '../../frontend/js/components/admin-user-detail-page'

const userUrl = '/admin/users/api/users/user-1'

const deletedUser = {
  _id: 'user-1',
  email: 'ada@example.com',
  first_name: 'Ada',
  last_name: 'Lovelace',
  hasPassword: true,
  loginCount: 4,
  lastLoggedIn: '2026-01-02T10:00:00Z',
  lastLoginIp: '203.0.113.9',
  authMethods: [{ type: 'saml' }],
  identifiers: [{ type: 'saml', externalUserId: 'saml-ada-1' }],
  emails: [
    { email: 'ada@example.com', confirmedAt: '2025-01-01T00:00:00Z' },
    { email: 'ada@home.example', confirmedAt: '2025-02-01T00:00:00Z' },
  ],
  deleted: true,
  deletedAt: '2026-03-01T10:00:00Z',
  deleter: {
    id: 'admin-1',
    resolved: true,
    email: 'admin@example.com',
    ipAddress: '198.51.100.7',
  },
}

function mockDeletedUser(user: Record<string, unknown> = {}) {
  fetchMock.get(userUrl, {
    user: { ...deletedUser, ...user },
    isSelf: false,
    config: { retentionDays: 90 },
  })
}

describe('admin user detail for a deleted account', function () {
  beforeEach(function () {
    window.metaAttributesCache.set('ol-target-user-id', 'user-1')
  })

  afterEach(function () {
    cleanup()
    fetchMock.removeRoutes().clearHistory()
    window.location.hash = ''
  })

  it('shows only the account and audit log tabs, with restore and purge in the header', async function () {
    mockDeletedUser()
    render(<AdminUserDetailPage />)

    await screen.findByRole('button', { name: 'Restore Account' })
    const tabs = screen.getAllByRole('tab')
    expect(tabs.map(tab => tab.textContent)).to.deep.equal([
      'Account',
      'Audit log',
    ])
    expect(
      screen.getByRole('button', { name: 'Permanently Delete User' })
    ).to.exist
    expect(screen.getByText('Deleted')).to.exist
  })

  it('opens the account tab when the URL names a tab a deleted account does not have', async function () {
    window.location.hash = '#features'
    mockDeletedUser()
    render(<AdminUserDetailPage />)

    await screen.findByRole('button', { name: 'Restore Account' })
    expect(screen.queryByRole('tab', { name: 'Features' })).to.be.null
    expect(
      screen.getByRole('tab', { name: 'Account', selected: true })
    ).to.exist
  })

  it('shows when and by whom the account was deleted', async function () {
    mockDeletedUser()
    render(<AdminUserDetailPage />)

    await screen.findByText('Deleted At:')
    expect(screen.getByText('Deleted By:')).to.exist
    expect(screen.getByRole('link', { name: 'admin@example.com' }).getAttribute('href')).to.equal('/admin/users/admin-1')
    expect(screen.getByText(/198\.51\.100\.7/)).to.exist
  })

  it('shows the login method, the external id, the password state and the last login IP', async function () {
    mockDeletedUser()
    render(<AdminUserDetailPage />)

    await screen.findByText('SAML User ID:')
    expect(screen.getByText('saml-ada-1')).to.exist
    expect(screen.getByText('Login Methods:')).to.exist
    expect(screen.getByText('SAML')).to.exist
    expect(screen.getByText('Password Set:')).to.exist
    expect(screen.getByText('Yes')).to.exist
    expect(screen.getByText('203.0.113.9')).to.exist
  })

  it('only removes a secondary email, which takes it off the archived account', async function () {
    mockDeletedUser()
    fetchMock.post(`${userUrl}/emails/remove`, {
      success: true,
      user: {
        ...deletedUser,
        emails: [{ email: 'ada@example.com', confirmedAt: '2025-01-01T00:00:00Z' }],
      },
    })
    render(<AdminUserDetailPage />)

    await screen.findByText('ada@home.example')
    expect(screen.queryByRole('button', { name: 'Make Primary' })).to.be.null
    expect(
      screen.queryByPlaceholderText('Add secondary email address...')
    ).to.be.null

    fireEvent.click(screen.getByRole('button', { name: 'Remove' }))

    await screen.findByText('Removed email ada@home.example successfully.')
    expect(screen.queryByText('ada@home.example')).to.be.null
    expect(
      fetchMock.callHistory.lastCall(`${userUrl}/emails/remove`)?.options?.body
    ).to.equal(JSON.stringify({ email: 'ada@home.example' }))
  })

  it('explains that a restore is blocked by an email another active account uses', async function () {
    mockDeletedUser()
    fetchMock.post(`${userUrl}/restore`, {
      status: 409,
      body: { error: 'email_already_in_use_by_active_user' },
    })
    render(<AdminUserDetailPage />)

    fireEvent.click(await screen.findByRole('button', { name: 'Restore Account' }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Restore Account' }))

    await screen.findByText(/Remove that email address from the deleted account/)
  })
})
