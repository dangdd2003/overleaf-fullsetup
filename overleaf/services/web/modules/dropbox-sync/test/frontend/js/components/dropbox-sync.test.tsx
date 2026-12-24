import { expect } from 'chai'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import fetchMock from 'fetch-mock'
import { DropboxSettingsWidget } from '../../../../frontend/js/features/dropbox-sync/components/dropbox-settings-widget'
import DropboxSyncPanel from '../../../../frontend/js/features/dropbox-sync/components/dropbox-sync-panel'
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
      ? '<meta name="ol-dropboxSyncEnabled" data-type="boolean" content="">'
      : '')
}

function renderPanel(isProjectOwner = true) {
  return render(
    <SplitTestProvider>
      <EditorContext.Provider value={{ isProjectOwner } as any}>
        <DropboxSyncPanel />
      </EditorContext.Provider>
    </SplitTestProvider>
  )
}

// The integration row opens the sync modal
async function openModal(name: RegExp) {
  fireEvent.click(await screen.findByRole('button', { name }))
}

describe('Dropbox settings widget', function () {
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
    fetchMock.get('/auth/dropbox/status', { linked: false })
    const { container } = render(<DropboxSettingsWidget />)
    expect(container.firstChild).to.equal(null)
    expect(fetchMock.callHistory.called('/auth/dropbox/status')).to.equal(false)
  })

  it('says when linking is not set up on the site', async function () {
    fetchMock.get('/auth/dropbox/status', { linked: false })
    window.history.replaceState(null, '', '?dropbox=not_configured')
    try {
      render(<DropboxSettingsWidget />)
      await screen.findByText(/Linking Dropbox is not set up on this site/)
    } finally {
      window.history.replaceState(null, '', window.location.pathname)
    }
  })

  it('offers a link button that starts the OAuth flow when linkable', async function () {
    fetchMock.get('/auth/dropbox/status', {
      linked: false,
      turnedOff: false,
      reconnectRequired: false,
    })
    render(<DropboxSettingsWidget />)
    const link = (await screen.findByRole('link', { name: 'Link to Dropbox' })) as HTMLAnchorElement
    expect(link.getAttribute('href')).to.equal('/auth/dropbox/oauth')
  })

  it('renders nothing when an admin turned Dropbox off and no account is linked', async function () {
    fetchMock.get('/auth/dropbox/status', {
      linked: false,
      turnedOff: true,
      reconnectRequired: false,
    })
    const { container } = render(<DropboxSettingsWidget />)
    await waitFor(() =>
      expect(fetchMock.callHistory.called('/auth/dropbox/status')).to.equal(true)
    )
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(container.firstChild).to.equal(null)
  })

  it('shows Reconnect when the grant was revoked', async function () {
    fetchMock.get('/auth/dropbox/status', {
      linked: true,
      username: 'user@example.com',
      turnedOff: false,
      reconnectRequired: true,
    })
    render(<DropboxSettingsWidget />)
    expect(await screen.findByText('Your Dropbox connection has expired. Reconnect to resume syncing.')).to.exist
    const reconnect = (await screen.findByRole('link', { name: 'Reconnect Dropbox' })) as HTMLAnchorElement
    expect(reconnect.getAttribute('href')).to.equal('/auth/dropbox/oauth')
  })

  it('asks for confirmation before unlinking', async function () {
    fetchMock.get('/auth/dropbox/status', {
      linked: true,
      username: 'user@example.com',
      turnedOff: false,
      reconnectRequired: false,
    })
    fetchMock.post('/auth/dropbox/unlink', 204)
    render(<DropboxSettingsWidget />)
    fireEvent.click(await screen.findByRole('button', { name: 'Unlink Dropbox' }))
    expect(await screen.findByText(/Linked projects stop syncing/)).to.exist
    expect(fetchMock.callHistory.called('/auth/dropbox/unlink')).to.equal(false)
  })
})

describe('Dropbox sync panel', function () {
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

  const ROW = /Sync this project with a Dropbox folder\./

  it('makes no request when the feature is disabled', function () {
    setMeta({ enabled: false })
    const { container } = renderPanel()
    expect(container.firstChild).to.equal(null)
    expect(fetchMock.callHistory.called('/project/proj1/dropbox/status')).to.equal(false)
  })

  it('shows the row, and links the account in the modal, when not linked', async function () {
    fetchMock.get('/project/proj1/dropbox/status', { linked: false })
    renderPanel()
    await openModal(ROW)
    expect(
      await screen.findByText('Link your Dropbox account in Account settings to use it with this project.')
    ).to.exist
    const link = await screen.findByRole('link', { name: /Go to account settings/ })
    expect(link.getAttribute('href')).to.equal('/user/settings#project-sync')
    expect(screen.queryByRole('button', { name: 'Sync now' })).to.equal(null)
  })

  it('renders nothing when an admin turned Dropbox off for the account', async function () {
    fetchMock.get('/project/proj1/dropbox/status', {
      linked: true,
      folder: 'Thesis',
      turnedOff: true,
      canSync: false,
    })
    renderPanel()
    await waitFor(() =>
      expect(fetchMock.callHistory.called('/project/proj1/dropbox/status')).to.equal(true)
    )
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(screen.queryByRole('button', { name: ROW })).to.equal(null)
  })

  it('lists conflict copies and runs sync now', async function () {
    fetchMock.get('/project/proj1/dropbox/status', {
      linked: true,
      folder: 'Thesis',
      syncState: 'conflict',
      conflicts: [{ path: '/Thesis/main.tex', copyPath: 'main (conflict copy).tex' }],
      canSync: true,
    })
    fetchMock.post('/project/proj1/dropbox/sync', 202)
    renderPanel()
    await openModal(ROW)
    expect(await screen.findByText(/main \(conflict copy\)\.tex/)).to.exist
    fireEvent.click(await screen.findByRole('button', { name: 'Sync now' }))
    await waitFor(() =>
      expect(fetchMock.callHistory.called('/project/proj1/dropbox/sync')).to.equal(true)
    )
  })

  it('disables sync when the server says the project cannot sync', async function () {
    fetchMock.get('/project/proj1/dropbox/status', {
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
    fetchMock.get('/project/proj1/dropbox/status', {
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
    fetchMock.get('/project/proj1/dropbox/status', {
      linked: true,
      folder: 'Thesis',
      canSync: true,
    })
    fetchMock.post('/project/proj1/dropbox/sync', {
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
    fetchMock.get('/project/proj1/dropbox/status', {
      linked: true,
      folder: 'Thesis',
      canSync: true,
    })
    renderPanel(false)
    await openModal(ROW)
    expect(
      await screen.findByText('Only the project owner can set up Dropbox for this project.')
    ).to.exist
    expect(screen.queryByRole('button', { name: 'Sync now' })).to.equal(null)
  })
})
