import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { expect } from 'chai'
import fetchMock from 'fetch-mock'
import AdminUserDetailPage from '../../frontend/js/components/admin-user-detail-page'

const userUrl = '/admin/users/api/users/user-1'
const sessionsUrl = `${userUrl}/sessions`

const flagMetas: string[] = []

function addFlagMeta(name: string) {
  const meta = document.createElement('meta')
  meta.setAttribute('name', name)
  meta.setAttribute('content', 'true')
  document.head.appendChild(meta)
  flagMetas.push(name)
}

function renderPage() {
  render(<AdminUserDetailPage />)
}

describe('admin user detail tabs', function () {
  beforeEach(function () {
    window.metaAttributesCache.set('ol-target-user-id', 'user-1')
    fetchMock.get(userUrl, {
      user: {
        _id: 'user-1',
        email: 'ada@example.com',
        first_name: 'Ada',
        last_name: 'Lovelace',
        suspended: false,
        hasPassword: true,
        loginCount: 2,
      },
      isSelf: false,
      config: { retentionDays: 90 },
    })
    fetchMock.get(sessionsUrl, { sessions: [], count: 0 })
  })

  afterEach(function () {
    cleanup()
    fetchMock.removeRoutes().clearHistory()
    window.location.hash = ''
    flagMetas.splice(0).forEach(name => {
      document.head.querySelector(`meta[name="${name}"]`)?.remove()
    })
  })

  it('hides the AI tab when the AI meta is not set', async function () {
    renderPage()
    await screen.findByRole('tab', { name: 'Account' })
    expect(screen.queryByRole('tab', { name: 'AI' })).to.be.null
    expect(screen.getByRole('tab', { name: 'Audit log' })).to.exist
  })

  it('shows the AI tab when the AI meta is set', async function () {
    addFlagMeta('ol-admin-ai-enabled')
    renderPage()
    await screen.findByRole('tab', { name: 'Account' })
    expect(screen.getByRole('tab', { name: 'AI' })).to.exist
  })

  it('opens the tab named in the URL hash and updates the hash on click', async function () {
    window.location.hash = '#features'
    renderPage()
    await screen.findByRole('tab', { name: 'Features' })
    expect(screen.getByRole('tab', { name: 'Features' }).getAttribute('aria-selected')).to.equal('true')

    fireEvent.click(screen.getByRole('tab', { name: 'Sessions' }))
    await waitFor(() => expect(window.location.hash).to.equal('#sessions'))
    expect(screen.getByRole('tab', { name: 'Sessions' }).getAttribute('aria-selected')).to.equal('true')
    expect(screen.getByRole('tab', { name: 'Features' }).getAttribute('aria-selected')).to.equal('false')
  })

  it('defaults to the account tab for an unknown hash', async function () {
    window.location.hash = '#nope'
    renderPage()
    await screen.findByRole('tab', { name: 'Account' })
    expect(screen.getByRole('tab', { name: 'Account' }).getAttribute('aria-selected')).to.equal('true')
  })

  it('mounts a tab only on first open', async function () {
    renderPage()
    await screen.findByRole('tab', { name: 'Sessions' })
    expect(fetchMock.callHistory.calls(sessionsUrl)).to.have.length(0)

    fireEvent.click(screen.getByRole('tab', { name: 'Sessions' }))
    await waitFor(() => expect(fetchMock.callHistory.calls(sessionsUrl)).to.have.length(1))

    fireEvent.click(screen.getByRole('tab', { name: 'Account' }))
    fireEvent.click(screen.getByRole('tab', { name: 'Sessions' }))
    expect(fetchMock.callHistory.calls(sessionsUrl)).to.have.length(1)
  })
})
