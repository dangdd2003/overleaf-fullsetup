import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { expect } from 'chai'
import fetchMock from 'fetch-mock'
import AdminUserDetailPage from '../../frontend/js/components/admin-user-detail-page'
import AdminUserPasswordCard from '../../frontend/js/components/account/admin-user-password-card'

const userUrl = '/admin/users/api/users/user-1'

type TestUser = {
  _id: string
  email: string
  first_name?: string
  last_name?: string
  isAdmin?: boolean
  suspended?: boolean
  hasPassword?: boolean
  loginCount?: number
  locked?: { details?: boolean; isAdmin?: boolean }
}

function mockUser(user: Partial<TestUser> = {}, isSelf = false) {
  fetchMock.get(userUrl, {
    user: {
      _id: 'user-1',
      email: 'ada@example.com',
      first_name: 'Ada',
      last_name: 'Lovelace',
      suspended: false,
      hasPassword: true,
      loginCount: 0,
      ...user,
    },
    isSelf,
    config: { retentionDays: 90 },
  })
}

function renderPage() {
  render(<AdminUserDetailPage />)
}

describe('admin user detail account tab', function () {
  it('guards password links for own, pending, suspended and SSO accounts', function () {
    const props = { userId: 'u', userEmail: 'u@example.com', hasPassword: true, loginCount: 0, suspended: false, isSelf: false, onError: () => {}, onSuccess: () => {} }
    const { rerender } = render(<AdminUserPasswordCard {...props} />)
    const activation = () => screen.getByRole('button', { name: 'Send activation email' }) as HTMLButtonElement
    const generate = () => screen.getByRole('button', { name: 'Generate Password Reset Link' }) as HTMLButtonElement
    expect(activation().disabled).to.be.false
    expect(generate().disabled).to.be.true
    rerender(<AdminUserPasswordCard {...props} isSelf />)
    expect(activation().disabled).to.be.true
    rerender(<AdminUserPasswordCard {...props} loginCount={1} />)
    expect(generate().disabled).to.be.false
    rerender(<AdminUserPasswordCard {...props} loginCount={1} suspended />)
    expect(generate().disabled).to.be.true
    rerender(<AdminUserPasswordCard {...props} loginCount={1} hasPassword={false} />)
    expect(generate().disabled).to.be.true
  })
  beforeEach(function () {
    window.metaAttributesCache.set('ol-target-user-id', 'user-1')
  })

  afterEach(function () {
    cleanup()
    fetchMock.removeRoutes().clearHistory()
    window.location.hash = ''
  })

  it('disables self-demotion and self-deletion without claiming an SSO lock', async function () {
    mockUser({ isAdmin: true }, true)
    renderPage()
    const role = await screen.findByLabelText('Grant Site Administrator Privileges')
    expect((role as HTMLInputElement).disabled).to.be.true
    for (const name of ['Save permissions', 'Delete User Account']) {
      expect((screen.getByRole('button', { name }) as HTMLButtonElement).disabled).to.be.true
    }
    expect(screen.queryByText(/Site administrator access is managed by SSO/)).to.be.null
    expect(screen.getAllByText('You cannot change your own account this way.')).to.have.length(2)
    expect(screen.getByText('You cannot reset your own password this way.')).to.exist
  })

  it('disables SSO-locked name and admin fields with an explanation', async function () {
    mockUser({ locked: { details: true, isAdmin: true } })
    renderPage()
    const first = await screen.findByLabelText('First name')
    expect((first as HTMLInputElement).disabled).to.be.true
    expect((screen.getByLabelText('Last name') as HTMLInputElement).disabled).to.be.true
    expect(screen.getByText('Name is managed by SSO and cannot be changed here.')).to.exist
    const admin = screen.getByLabelText('Grant Site Administrator Privileges') as HTMLInputElement
    expect(admin.disabled).to.be.true
    expect(
      screen.getByText('Site administrator access is managed by SSO and cannot be changed here.')
    ).to.exist
  })

  it('suspends an account after confirmation and updates the status', async function () {
    mockUser()
    fetchMock.post(`${userUrl}/suspend`, { success: true, suspended: true })
    renderPage()
    fireEvent.click(await screen.findByRole('button', { name: 'Suspend Account' }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Suspend Account' }))

    await waitFor(() => expect(screen.getByRole('button', { name: 'Enable Account' })).to.exist)
    expect(fetchMock.callHistory.lastCall(`${userUrl}/suspend`)?.options?.body).to.equal(
      JSON.stringify({ suspended: true })
    )
    expect(screen.getAllByText('Suspended').length).to.be.greaterThan(0)
  })

  it('enables a suspended account', async function () {
    mockUser({ suspended: true })
    fetchMock.post(`${userUrl}/suspend`, { success: true, suspended: false })
    renderPage()
    fireEvent.click(await screen.findByRole('button', { name: 'Enable Account' }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Enable Account' }))

    await waitFor(() => expect(screen.getByRole('button', { name: 'Suspend Account' })).to.exist)
    expect(fetchMock.callHistory.lastCall(`${userUrl}/suspend`)?.options?.body).to.equal(
      JSON.stringify({ suspended: false })
    )
  })

  it('disables suspending your own account', async function () {
    mockUser({}, true)
    renderPage()
    const button = await screen.findByRole('button', { name: 'Suspend Account' })
    expect((button as HTMLButtonElement).disabled).to.be.true
  })

  it('maps password errors to translated messages', async function () {
    mockUser()
    fetchMock.post(`${userUrl}/password`, {
      status: 400,
      body: { error: 'password_too_common' },
    })
    renderPage()
    fireEvent.change(await screen.findByLabelText('New password'), {
      target: { value: 'password123' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Set Password' }))

    await screen.findByText(
      'This password is too common. Choose a different one.'
    )
    expect(fetchMock.callHistory.lastCall(`${userUrl}/password`)?.options?.body).to.equal(
      JSON.stringify({ password: 'password123' })
    )
  })

  it('falls back to a generic message for unknown password errors', async function () {
    mockUser()
    fetchMock.post(`${userUrl}/password`, { status: 500 })
    renderPage()
    fireEvent.change(await screen.findByLabelText('New password'), {
      target: { value: 'something' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Set Password' }))
    await screen.findByText('Failed to set password')
  })

  it('sends an activation email only for accounts that never logged in', async function () {
    mockUser({ loginCount: 0, hasPassword: true })
    fetchMock.post(`${userUrl}/send-activation`, {
      success: true,
      emailSent: true,
      link: 'https://example.com/activate',
      expiresAt: '2030-01-01T00:00:00Z',
    })
    renderPage()
    const button = await screen.findByRole('button', { name: 'Send activation email' })
    expect((button as HTMLButtonElement).disabled).to.be.false
    fireEvent.click(button)

    await screen.findByText('Activation email sent to ada@example.com.')
    expect(screen.getByText('https://example.com/activate')).to.exist
    expect(screen.getByRole('button', { name: 'Send Password Reset Email' })).to.exist
    expect(
      (screen.getByRole('button', { name: 'Send Password Reset Email' }) as HTMLButtonElement).disabled
    ).to.be.true
  })

  it('shows the copy link when the activation email could not be sent', async function () {
    mockUser({ loginCount: 0, hasPassword: true })
    fetchMock.post(`${userUrl}/send-activation`, {
      success: true,
      emailSent: false,
      link: 'https://example.com/activate',
      expiresAt: '2030-01-01T00:00:00Z',
    })
    renderPage()
    fireEvent.click(await screen.findByRole('button', { name: 'Send activation email' }))
    await screen.findByText(
      'The email could not be sent. Copy the link and send it to the user yourself.'
    )
  })

  it('sends a password reset email only for users who have logged in', async function () {
    mockUser({ loginCount: 3, hasPassword: true })
    fetchMock.post(`${userUrl}/send-password-reset`, {
      success: true,
      emailSent: true,
      link: 'https://example.com/reset',
      expiresAt: '2030-01-01T00:00:00Z',
    })
    renderPage()
    const activation = await screen.findByRole('button', { name: 'Send activation email' })
    expect((activation as HTMLButtonElement).disabled).to.be.true
    const reset = screen.getByRole('button', { name: 'Send Password Reset Email' })
    expect((reset as HTMLButtonElement).disabled).to.be.false
    fireEvent.click(reset)

    await screen.findByText('Password reset email sent to ada@example.com.')
    expect(fetchMock.callHistory.calls(`${userUrl}/send-password-reset`)).to.have.length(1)
  })

  it('does not allow a password reset email for your own account', async function () {
    mockUser({ loginCount: 3, hasPassword: true }, true)
    renderPage()
    const reset = await screen.findByRole('button', { name: 'Send Password Reset Email' })
    expect((reset as HTMLButtonElement).disabled).to.be.true
  })

  it('deletes the account with the email and project transfer options', async function () {
    mockUser()
    fetchMock.get(/\/admin\/users\/api\/search-users/, {
      users: [
        { _id: 'user-2', email: 'bob@example.com', first_name: 'Bob' },
        { _id: 'user-1', email: 'ada@example.com' },
      ],
    })
    fetchMock.post(`${userUrl}/delete`, { success: true, transferredCount: 3 })
    renderPage()

    fireEvent.click(await screen.findByRole('button', { name: 'Delete User Account' }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByLabelText('Email the user about the deletion'))
    fireEvent.change(within(dialog).getByPlaceholderText('Search by email or name...'), {
      target: { value: 'bob' },
    })
    fireEvent.click(await within(dialog).findByText('bob@example.com'))
    fireEvent.click(within(dialog).getByRole('button', { name: 'Soft Delete Account' }))

    await screen.findByText(
      'Account deleted. 3 owned projects were transferred to bob@example.com.'
    )
    expect(fetchMock.callHistory.lastCall(`${userUrl}/delete`)?.options?.body).to.equal(
      JSON.stringify({ sendEmail: true, toUserId: 'user-2' })
    )
  })

  it('deletes without transfer when no destination user is picked', async function () {
    mockUser()
    fetchMock.post(`${userUrl}/delete`, { success: true, transferredCount: 0 })
    renderPage()
    fireEvent.click(await screen.findByRole('button', { name: 'Delete User Account' }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Soft Delete Account' }))

    await waitFor(() => expect(fetchMock.callHistory.calls(`${userUrl}/delete`)).to.have.length(1))
    expect(fetchMock.callHistory.lastCall(`${userUrl}/delete`)?.options?.body).to.equal(
      JSON.stringify({ sendEmail: false })
    )
  })
})
