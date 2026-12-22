import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import { expect } from 'chai'
import sinon from 'sinon'
import fetchMock from 'fetch-mock'
import AdminUserIntegrationsTab from '../../frontend/js/components/account/admin-user-integrations-tab'

const endpoint = '/admin/users/api/users/u1/integrations'
const unlinkEndpoint = '/admin/users/api/users/u1/integrations/google-drive/unlink'

const integrations = {
  gitTokens: [
    {
      id: 't1',
      prefix: 'olp_abc123',
      createdAt: '2026-01-01T00:00:00Z',
      expiresAt: '2027-01-01T00:00:00Z',
      lastUsedAt: null,
    },
  ],
  linked: {
    googleDrive: {
      available: true,
      linked: true,
      googleEmail: 'drive@example.com',
      linkedAt: '2026-02-01T00:00:00Z',
      needsReauth: true,
    },
    github: true,
    gitlab: null,
    dropbox: false,
  },
}

describe('admin user integrations tab', function () {
  afterEach(function () {
    cleanup()
    fetchMock.removeRoutes().clearHistory()
  })

  it('renders git tokens and linked accounts', async function () {
    fetchMock.get(endpoint, integrations)
    render(
      <AdminUserIntegrationsTab
        userId="u1"
        driveEnabled
        onError={sinon.spy()}
        onSuccess={sinon.spy()}
      />
    )

    await screen.findByText('olp_abc123…')
    expect(screen.getByText(/Google account: drive@example\.com/)).to.exist
    expect(screen.getByText('Needs re-authorization')).to.exist
    expect(screen.getByText('Never')).to.exist
    // github is linked, dropbox is not, gitlab (null) is not listed
    expect(screen.getAllByText('Linked')).to.have.length(2)
    expect(screen.getByText('Not linked')).to.exist
    expect(screen.queryByText('GitLab')).to.not.exist
  })

  it('shows an empty state when the user has no git tokens', async function () {
    fetchMock.get(endpoint, { ...integrations, gitTokens: [] })
    render(
      <AdminUserIntegrationsTab
        userId="u1"
        driveEnabled
        onError={sinon.spy()}
        onSuccess={sinon.spy()}
      />
    )

    await screen.findByText('This user has no git tokens.')
  })

  it('hides the unlink button when Google Drive is disabled', async function () {
    fetchMock.get(endpoint, integrations)
    render(
      <AdminUserIntegrationsTab
        userId="u1"
        driveEnabled={false}
        onError={sinon.spy()}
        onSuccess={sinon.spy()}
      />
    )

    await screen.findByText('olp_abc123…')
    expect(screen.queryByRole('button', { name: 'Unlink' })).to.not.exist
  })

  it('unlinks Google Drive after confirmation', async function () {
    fetchMock.get(endpoint, integrations)
    fetchMock.post(unlinkEndpoint, { success: true })
    const onSuccess = sinon.spy()
    render(
      <AdminUserIntegrationsTab
        userId="u1"
        driveEnabled
        onError={sinon.spy()}
        onSuccess={onSuccess}
      />
    )

    await screen.findByText('olp_abc123…')
    fireEvent.click(screen.getByRole('button', { name: 'Unlink' }))
    const dialog = screen.getByRole('dialog')
    expect(
      within(dialog).getByText(/drive@example.com/)
    ).to.exist
    expect(fetchMock.callHistory.called(unlinkEndpoint)).to.be.false

    fireEvent.click(within(dialog).getByRole('button', { name: 'Unlink' }))

    await waitFor(() => expect(onSuccess.calledOnce).to.be.true)
    expect(onSuccess.firstCall.args[0]).to.equal(
      'Google Drive account unlinked.'
    )
    expect(fetchMock.callHistory.called(unlinkEndpoint)).to.be.true
  })
})
