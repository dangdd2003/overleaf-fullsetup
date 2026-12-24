import { expect } from 'chai'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import fetchMock from 'fetch-mock'
import { NextcloudSettingsWidget } from '../../../../frontend/js/features/nextcloud-sync/components/nextcloud-settings-widget'
import NextcloudSyncPanel from '../../../../frontend/js/features/nextcloud-sync/components/nextcloud-sync-panel'
import { EditorContext } from '@/shared/context/editor-context'
import { SplitTestProvider } from '@/shared/context/split-test-context'

// getMeta caches into window.metaAttributesCache, so it must be cleared
// whenever document.head is rewritten
function setMeta({ enabled = true } = {}) {
  window.metaAttributesCache?.clear()
  document.head.innerHTML =
    '<meta name="ol-project_id" content="proj1">' +
    '<meta name="ol-csrfToken" content="csrf-token-123">' +
    (enabled
      ? '<meta name="ol-nextcloudSyncEnabled" data-type="boolean" content="">'
      : '')
}

function renderPanel(isProjectOwner = true) {
  return render(
    <SplitTestProvider>
      <EditorContext.Provider value={{ isProjectOwner } as any}>
        <NextcloudSyncPanel />
      </EditorContext.Provider>
    </SplitTestProvider>
  )
}

// The integration row opens the sync modal
async function openModal(name: RegExp) {
  fireEvent.click(await screen.findByRole('button', { name }))
}

describe('Nextcloud settings widget', function () {
  let originalHead: string
  let originalCache: typeof window.metaAttributesCache
  beforeEach(function () {
    originalHead = document.head.innerHTML
    originalCache = new Map(window.metaAttributesCache)
    fetchMock.removeRoutes().clearHistory()
    setMeta()
  })
  afterEach(function () {
    document.head.innerHTML = originalHead
    window.metaAttributesCache = originalCache
    fetchMock.removeRoutes().clearHistory()
  })

  it('renders nothing and makes no request when the feature is disabled', function () {
    setMeta({ enabled: false })
    fetchMock.get('/auth/nextcloud/status', { linked: false })
    const { container } = render(<NextcloudSettingsWidget />)
    expect(container.firstChild).to.equal(null)
    expect(fetchMock.callHistory.called('/auth/nextcloud/status')).to.equal(false)
  })

  it('starts linking with the server URL and opens the login URL securely', async function () {
    fetchMock.get('/auth/nextcloud/status', { linked: false, turnedOff: false })
    fetchMock.post('/auth/nextcloud/link', { loginUrl: 'https://cloud.example/login' })
    const originalOpen = window.open
    let opened: unknown[] = []
    window.open = ((...args: unknown[]) => { opened = args; return null }) as typeof window.open
    try {
      render(<NextcloudSettingsWidget />)
      fireEvent.change(await screen.findByLabelText('Nextcloud server URL'), { target: { value: 'https://cloud.example' } })
      fireEvent.click(screen.getByRole('button', { name: 'Link to Nextcloud' }))
      await waitFor(() => expect(opened[0]).to.equal('https://cloud.example/login'))
      expect(opened[1]).to.equal('_blank')
      expect(opened[2]).to.equal('noopener,noreferrer')
      const call = fetchMock.callHistory.lastCall('/auth/nextcloud/link')
      expect(JSON.parse(call?.options?.body as string)).to.deep.equal({ serverUrl: 'https://cloud.example' })
    } finally {
      window.open = originalOpen
    }
  })

  it('polls for authorization and refreshes the account status', async function () {
    fetchMock.get('/auth/nextcloud/status', { linked: false, turnedOff: false })
    fetchMock.post('/auth/nextcloud/link', { loginUrl: 'https://cloud.example/login' })
    fetchMock.post('/auth/nextcloud/poll', { linked: true })
    const originalOpen = window.open
    window.open = (() => null) as typeof window.open
    try {
      render(<NextcloudSettingsWidget />)
      fireEvent.change(await screen.findByLabelText('Nextcloud server URL'), { target: { value: 'https://cloud.example' } })
      fireEvent.click(screen.getByRole('button', { name: 'Link to Nextcloud' }))
      await waitFor(() => expect(fetchMock.callHistory.called('/auth/nextcloud/poll')).to.equal(true), { timeout: 4500 })
      await waitFor(() => expect(fetchMock.callHistory.calls('/auth/nextcloud/status').length).to.equal(2))
    } finally {
      window.open = originalOpen
    }
  })

  it('renders nothing when an admin turned Nextcloud off and no account is linked', async function () {
    fetchMock.get('/auth/nextcloud/status', {
      linked: false,
      turnedOff: true,
      reconnectRequired: false,
    })
    const { container } = render(<NextcloudSettingsWidget />)
    await waitFor(() =>
      expect(fetchMock.callHistory.called('/auth/nextcloud/status')).to.equal(true)
    )
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(container.firstChild).to.equal(null)
  })

  it('shows Reconnect when the grant was revoked', async function () {
    fetchMock.get('/auth/nextcloud/status', {
      linked: true,
      username: 'user@example.com',
      turnedOff: false,
      reconnectRequired: true,
    })
    render(<NextcloudSettingsWidget />)
    expect(await screen.findByText('Your Nextcloud connection has expired. Reconnect to resume syncing.')).to.exist
    const reconnect = (await screen.findByRole('button', { name: 'Reconnect Nextcloud' })) as HTMLButtonElement
    expect(reconnect.disabled).to.equal(true)
  })

  it('asks for confirmation before unlinking', async function () {
    fetchMock.get('/auth/nextcloud/status', {
      linked: true,
      username: 'user@example.com',
      turnedOff: false,
      reconnectRequired: false,
    })
    fetchMock.post('/auth/nextcloud/unlink', 204)
    render(<NextcloudSettingsWidget />)
    fireEvent.click(await screen.findByRole('button', { name: 'Unlink Nextcloud' }))
    expect(await screen.findByText(/Linked projects stop syncing/)).to.exist
    expect(fetchMock.callHistory.called('/auth/nextcloud/unlink')).to.equal(false)
  })
})

describe('Nextcloud sync panel', function () {
  let originalHead: string
  let originalCache: typeof window.metaAttributesCache
  beforeEach(function () {
    originalHead = document.head.innerHTML
    originalCache = new Map(window.metaAttributesCache)
    fetchMock.removeRoutes().clearHistory()
    setMeta()
  })
  afterEach(function () {
    document.head.innerHTML = originalHead
    window.metaAttributesCache = originalCache
    fetchMock.removeRoutes().clearHistory()
  })

  const ROW = /Sync this project with a Nextcloud folder\./

  it('makes no request when the feature is disabled', function () {
    setMeta({ enabled: false })
    const { container } = renderPanel()
    expect(container.firstChild).to.equal(null)
    expect(fetchMock.callHistory.called('/project/proj1/nextcloud/status')).to.equal(false)
  })

  it('shows the row, and links the account in the modal, when not linked', async function () {
    fetchMock.get('/project/proj1/nextcloud/status', { linked: false })
    renderPanel()
    await openModal(ROW)
    expect(
      await screen.findByText('Link your Nextcloud account in Account settings to use it with this project.')
    ).to.exist
    const link = await screen.findByRole('link', { name: /Go to account settings/ })
    expect(link.getAttribute('href')).to.equal('/user/settings#project-sync')
    expect(screen.queryByRole('button', { name: 'Sync now' })).to.equal(null)
  })

  it('renders nothing when an admin turned Nextcloud off for the account', async function () {
    fetchMock.get('/project/proj1/nextcloud/status', {
      linked: true,
      folder: 'Thesis',
      turnedOff: true,
      canSync: false,
    })
    renderPanel()
    await waitFor(() =>
      expect(fetchMock.callHistory.called('/project/proj1/nextcloud/status')).to.equal(true)
    )
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(screen.queryByRole('button', { name: ROW })).to.equal(null)
  })

  it('lists conflict copies and runs sync now', async function () {
    fetchMock.get('/project/proj1/nextcloud/status', {
      linked: true,
      folder: 'Thesis',
      syncState: 'conflict',
      conflicts: [{ path: '/Thesis/main.tex', copyPath: 'main (conflict copy).tex' }],
      canSync: true,
    })
    fetchMock.post('/project/proj1/nextcloud/sync', 202)
    renderPanel()
    await openModal(ROW)
    expect(await screen.findByText(/main \(conflict copy\)\.tex/)).to.exist
    fireEvent.click(await screen.findByRole('button', { name: 'Sync now' }))
    await waitFor(() =>
      expect(fetchMock.callHistory.called('/project/proj1/nextcloud/sync')).to.equal(true)
    )
  })

  it('unlinks an active project after confirming, using a CSRF-protected request', async function () {
    fetchMock.get('/project/proj1/nextcloud/status', { linked: true, folder: 'Thesis', canSync: true })
    fetchMock.post('/project/proj1/nextcloud/unlink', 204)
    renderPanel()
    await openModal(ROW)
    fireEvent.click(await screen.findByRole('button', { name: 'Unlink Nextcloud' }))
    expect(
      await screen.findByText('This project will stop syncing with Nextcloud. Your files stay as they are.')
    ).to.exist
    expect(fetchMock.callHistory.called('/project/proj1/nextcloud/unlink')).to.equal(false)
    fireEvent.click(screen.getByRole('button', { name: 'Unlink' }))
    await waitFor(() => expect(fetchMock.callHistory.called('/project/proj1/nextcloud/unlink')).to.equal(true))
    const call = fetchMock.callHistory.lastCall('/project/proj1/nextcloud/unlink')
    expect(new Headers(call?.options?.headers).get('X-Csrf-Token')).to.equal('csrf-token-123')
  })

  it('disables sync when the server says the project cannot sync', async function () {
    fetchMock.get('/project/proj1/nextcloud/status', {
      linked: true,
      folder: 'Thesis',
      canSync: false,
    })
    renderPanel()
    await openModal(ROW)
    const sync = (await screen.findByRole('button', { name: 'Sync now' })) as HTMLButtonElement
    expect(sync.disabled).to.equal(true)
  })

  it('explains warnings and the last failure, and dates the last sync', async function () {
    fetchMock.get('/project/proj1/nextcloud/status', {
      linked: true,
      folder: 'Thesis',
      syncState: 'error',
      lastSyncedAt: '2026-03-04T12:00:00.000Z',
      lastError: { code: 'sync_failed' },
      warnings: [
        { code: 'too_large', path: 'data.bin' },
        { code: 'remote_check_failed', path: 'a.tex' },
      ],
      canSync: true,
    })
    renderPanel()
    await openModal(ROW)
    expect(await screen.findByText('Sync failed. Please try again.')).to.exist
    expect(screen.getByText('data.bin: File too large')).to.exist
    expect(
      screen.getByText('a.tex: Not synced this time. It will be tried again.')
    ).to.exist
    expect(screen.getByText(/Last synced at .*2026/)).to.exist
  })

  it('explains a failed manual sync without a raw code', async function () {
    fetchMock.get('/project/proj1/nextcloud/status', {
      linked: true,
      folder: 'Thesis',
      canSync: true,
    })
    fetchMock.post('/project/proj1/nextcloud/sync', {
      status: 409,
      body: { code: 'busy' },
    })
    renderPanel()
    await openModal(ROW)
    fireEvent.click(await screen.findByRole('button', { name: 'Sync now' }))
    expect(
      await screen.findByText(
        'A sync is already running. Try again in a moment.'
      )
    ).to.exist
  })

  it('tells a collaborator that only the owner can sync, without a sync button', async function () {
    fetchMock.get('/project/proj1/nextcloud/status', {
      linked: true,
      folder: 'Thesis',
      canSync: true,
    })
    renderPanel(false)
    await openModal(ROW)
    expect(
      await screen.findByText('Only the project owner can set up Nextcloud for this project.')
    ).to.exist
    expect(screen.queryByRole('button', { name: 'Sync now' })).to.equal(null)
  })
})
