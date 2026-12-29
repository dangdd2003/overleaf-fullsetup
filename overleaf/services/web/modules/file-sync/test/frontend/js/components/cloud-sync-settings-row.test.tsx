import { expect } from 'chai'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import fetchMock from 'fetch-mock'
import DropboxSettingsWidget from '@modules/dropbox-sync/frontend/js/features/dropbox-sync/components/dropbox-settings-widget'
import NextcloudSettingsWidget from '@modules/nextcloud-sync/frontend/js/features/nextcloud-sync/components/nextcloud-settings-widget'
import GoogleDriveSettingsWidget from '@modules/google-drive-sync/frontend/js/features/google-drive-sync/components/google-drive-settings-widget'
import { SplitTestProvider } from '@/shared/context/split-test-context'
import CloudSyncLinkResult from '@modules/file-sync/frontend/js/components/cloud-sync-link-result'

// The account row of every cloud provider, in Account settings
const providers = [
  { id: 'dropbox', label: 'Dropbox', flag: 'ol-dropboxSyncEnabled', Widget: DropboxSettingsWidget, rawLinked: { linked: true, username: 'user@example.com', linkedAt: '2026-03-04T12:00:00.000Z' }, rawUnlinked: { linked: false } },
  { id: 'nextcloud', label: 'Nextcloud', flag: 'ol-nextcloudSyncEnabled', Widget: NextcloudSettingsWidget, rawLinked: { linked: true, username: 'user@example.com', linkedAt: '2026-03-04T12:00:00.000Z' }, rawUnlinked: { linked: false } },
  { id: 'google-drive', label: 'Google Drive', flag: 'ol-googleDriveSyncEnabled', Widget: GoogleDriveSettingsWidget, rawLinked: { linked: true, username: 'user@example.com', linkedAt: '2026-03-04T12:00:00.000Z' }, rawUnlinked: { linked: false } },
]

function setMeta(flag: string, enabled: boolean) {
  window.metaAttributesCache?.clear()
  document.head.innerHTML =
    '<meta name="ol-csrfToken" content="csrf-token-123">' +
    (enabled ? `<meta name="${flag}" data-type="boolean" content="">` : '')
}

function renderRow(Widget: React.ComponentType) {
  return render(
    <SplitTestProvider>
      <Widget />
    </SplitTestProvider>
  )
}

describe('Cloud sync account rows', function () {
  let originalHead: string
  let originalCache: typeof window.metaAttributesCache

  beforeEach(function () {
    originalHead = document.head.innerHTML
    originalCache = new Map(window.metaAttributesCache)
    fetchMock.removeRoutes().clearHistory()
  })

  afterEach(function () {
    document.head.innerHTML = originalHead
    window.metaAttributesCache = originalCache
    fetchMock.removeRoutes().clearHistory()
  })

  providers.forEach(provider => {
    describe(provider.label, function () {
      const statusUrl = `/auth/${provider.id}/status`
      const syncStateUrl = `/auth/${provider.id}/sync-state`

      beforeEach(function () {
        setMeta(provider.flag, true)
      })

      it('renders nothing and makes no request when the feature is off', function () {
        setMeta(provider.flag, false)
        const { container } = renderRow(provider.Widget)
        expect(container.firstChild).to.equal(null)
        expect(fetchMock.callHistory.called(statusUrl)).to.equal(false)
      })

      it('shows the checking state without a button first', function () {
        fetchMock.get(statusUrl, provider.rawUnlinked)
        renderRow(provider.Widget)
        const row = screen.getByTestId(`${provider.id}-settings-row`)
        expect(row.getAttribute('aria-busy')).to.equal('true')
        expect(screen.getByText('Loading sync status...').closest('[aria-live]')).to.exist
        expect(screen.queryByRole('button')).to.equal(null)
      })

      it('describes automatic two-way sync of all owned projects', async function () {
        fetchMock.get(statusUrl, provider.rawUnlinked)
        renderRow(provider.Widget)
        expect(
          await screen.findByText(
            `All projects you own are synced both ways with your ${provider.label} account automatically.`
          )
        ).to.exist
      })

      it('links in the same tab when not linked', async function () {
        fetchMock.get(statusUrl, provider.rawUnlinked)
        renderRow(provider.Widget)
        if (provider.id === 'nextcloud') {
          fireEvent.click(await screen.findByRole('button', { name: 'Link' }))
          expect(await screen.findByLabelText('Nextcloud server URL')).to.exist
          const submit = screen.getAllByRole('button', { name: 'Link' }).pop()!
          expect(submit.hasAttribute('disabled')).to.equal(true)
          return
        }
        const link = await screen.findByRole('link', { name: 'Link' })
        expect(link.getAttribute('href')).to.equal(`/auth/${provider.id}/oauth`)
        expect(link.getAttribute('target')).to.equal(null)
      })

      it('shows the linked account with one Unlink button and an import link', async function () {
        fetchMock.get(statusUrl, provider.rawLinked)
        renderRow(provider.Widget)
        expect(await screen.findByText('Linked as user@example.com')).to.exist
        expect(screen.queryByText(/Linked on/)).to.equal(null)
        expect(screen.queryByRole('button', { name: 'Sync all projects' })).to.equal(null)
        expect(screen.getByRole('button', { name: `Import from ${provider.label}` })).to.exist
        expect(screen.getAllByRole('button', { name: 'Unlink' })).to.have.length(1)
      })

      it('opens the import panel below the row from its link', async function () {
        fetchMock.get(statusUrl, provider.rawLinked)
        fetchMock.get(`/auth/${provider.id}/import-job`, { job: null })
        fetchMock.get(`/auth/${provider.id}/import-folders`, { folders: [] })
        renderRow(provider.Widget)
        const toggle = await screen.findByRole('button', { name: `Import from ${provider.label}` })
        expect(toggle.getAttribute('aria-expanded')).to.equal('false')
        fireEvent.click(toggle)
        expect(toggle.getAttribute('aria-expanded')).to.equal('true')
        expect(await screen.findByText(`No project folders found in your ${provider.label} folder.`)).to.exist
      })

      it('says that the feature is unavailable when the folders are refused', async function () {
        fetchMock.get(statusUrl, provider.rawLinked)
        fetchMock.get(`/auth/${provider.id}/import-job`, { job: null })
        fetchMock.get(`/auth/${provider.id}/import-folders`, { status: 403, body: { code: 'disabled_by_admin', message: 'refused' } })
        renderRow(provider.Widget)
        fireEvent.click(await screen.findByRole('button', { name: `Import from ${provider.label}` }))
        expect(await screen.findByText('This feature is currently unavailable.')).to.exist
        expect(screen.queryByText(/No project folders found/)).to.equal(null)
        expect(screen.queryByText('refused')).to.equal(null)
      })

      it('shows a reconnect warning and restarts linking from it', async function () {
        fetchMock.get(statusUrl, { ...provider.rawLinked, reconnectRequired: true })
        renderRow(provider.Widget)
        const reconnect = await screen.findByRole(provider.id === 'nextcloud' ? 'button' : 'link', {
          name: 'Reconnect',
        })
        expect(reconnect).to.exist
        expect(screen.getByText(`Access to ${provider.label} expired or was removed. Reconnect to keep syncing.`)).to.exist
        expect(screen.getByRole('button', { name: 'Unlink' })).to.exist
      })

      it('shows an error and repeats only the check with Try again', async function () {
        fetchMock.get(statusUrl, 500)
        renderRow(provider.Widget)
        expect(await screen.findByText('Sorry, something went wrong')).to.exist
        fetchMock.removeRoutes().get(statusUrl, provider.rawUnlinked)
        fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
        await waitFor(() => expect(screen.queryByText('Sorry, something went wrong')).to.equal(null))
        expect(fetchMock.callHistory.calls(statusUrl).length).to.equal(2)
      })

      it('unlinks after a confirmation and shows the row as not linked without a reload', async function () {
        fetchMock.get(statusUrl, provider.rawLinked)
        fetchMock.post(`/auth/${provider.id}/unlink`, 204)
        renderRow(provider.Widget)
        fireEvent.click(await screen.findByRole('button', { name: 'Unlink' }))
        expect(await screen.findByText(`Unlink ${provider.label} account`, { selector: 'h2' })).to.exist
        expect(fetchMock.callHistory.called(`/auth/${provider.id}/unlink`)).to.equal(false)
        fetchMock
          .removeRoutes()
          .get(statusUrl, provider.rawUnlinked)
          .post(`/auth/${provider.id}/unlink`, 204)
        fireEvent.click(screen.getAllByRole('button', { name: 'Unlink' }).pop()!)
        await waitFor(() => expect(fetchMock.callHistory.called(`/auth/${provider.id}/unlink`)).to.equal(true))
        expect(await screen.findByRole(provider.id === 'nextcloud' ? 'button' : 'link', { name: 'Link' })).to.exist
      })

      it('shows the sync state on one line that stays announced', async function () {
        fetchMock.get(statusUrl, provider.rawLinked)
        renderRow(provider.Widget)
        const line = await screen.findByText('Linked as user@example.com')
        expect(line.closest('[aria-live="polite"]')).to.not.equal(null)
      })

      it('renders nothing when an admin turned the integration off for the account', async function () {
        fetchMock.get(statusUrl, { ...provider.rawLinked, turnedOff: true })
        const { container } = renderRow(provider.Widget)
        await waitFor(() => expect(fetchMock.callHistory.called(statusUrl)).to.equal(true))
        await new Promise(resolve => setTimeout(resolve, 50))
        expect(container.querySelector('.settings-widget-container')).to.equal(null)
      })

      it('shows the state of the projects of the linked account', async function () {
        fetchMock.get(statusUrl, provider.rawLinked)
        fetchMock.get(syncStateUrl, { state: 'idle', failed: 0, lastSyncedAt: null })
        renderRow(provider.Widget)
        expect(await screen.findByText('All projects are up to date')).to.exist
        // The account stays visible on its own line in the description
        expect(screen.getByText('user@example.com')).to.exist
        expect(screen.queryByText('Linked as user@example.com')).to.equal(null)
      })

      it('shows that projects are syncing', async function () {
        fetchMock.get(statusUrl, provider.rawLinked)
        fetchMock.get(syncStateUrl, { state: 'syncing', failed: 0, lastSyncedAt: null })
        renderRow(provider.Widget)
        expect(await screen.findByText('Syncing your projects…')).to.exist
      })

      it('counts the projects that could not sync', async function () {
        fetchMock.get(statusUrl, provider.rawLinked)
        fetchMock.get(syncStateUrl, { state: 'error', failed: 2, lastSyncedAt: null })
        renderRow(provider.Widget)
        expect(await screen.findByText('Projects that could not sync: 2. Open them to see why.')).to.exist
      })

      it('falls back to the account line when the sync state route fails', async function () {
        fetchMock.get(statusUrl, provider.rawLinked)
        fetchMock.get(syncStateUrl, 500)
        renderRow(provider.Widget)
        expect(await screen.findByText('Linked as user@example.com')).to.exist
      })

      describe('when the account is newly linked', function () {
        const startUrl = `/auth/${provider.id}/start-sync`
        const waiting = { state: 'idle', failed: 0, lastSyncedAt: null, awaitingStart: true }
        const waitingLine = 'Linked. Automatic sync of your projects has not been started.'

        afterEach(function () {
          window.history.replaceState(null, '', window.location.pathname)
        })

        it('asks right after linking and starts nothing on Cancel', async function () {
          window.history.replaceState(null, '', `/user/settings?${provider.id}=connected#project-sync`)
          fetchMock.get(statusUrl, provider.rawLinked)
          fetchMock.get(syncStateUrl, waiting)
          fetchMock.post(startUrl, { ok: true })
          renderRow(provider.Widget)
          expect(await screen.findByText('Sync all your projects?')).to.exist
          expect(screen.getByText(new RegExp(`copied to your ${provider.label} account`))).to.exist
          fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
          await waitFor(() => expect(screen.queryByRole('dialog')).to.equal(null))
          expect(fetchMock.callHistory.called(startUrl)).to.equal(false)
          expect(screen.getByText(waitingLine)).to.exist
        })

        it('does not ask on a later visit, and starts from the row after a confirmation', async function () {
          fetchMock.get(statusUrl, provider.rawLinked)
          fetchMock.getOnce(syncStateUrl, waiting)
          fetchMock.get(syncStateUrl, { ...waiting, state: 'syncing', awaitingStart: false })
          fetchMock.post(startUrl, { ok: true })
          renderRow(provider.Widget)
          const start = await screen.findByRole('button', { name: 'Start syncing' })
          expect(screen.queryByRole('dialog')).to.equal(null)
          fireEvent.click(start)
          const dialog = await screen.findByRole('dialog')
          expect(fetchMock.callHistory.called(startUrl)).to.equal(false)
          fireEvent.click(within(dialog).getByRole('button', { name: 'Start syncing' }))
          expect(await screen.findByText('Syncing your projects…')).to.exist
          expect(fetchMock.callHistory.calls(startUrl)).to.have.length(1)
          expect(screen.queryByText(waitingLine)).to.equal(null)
        })

        it('says why the sync could not be started', async function () {
          fetchMock.get(statusUrl, provider.rawLinked)
          fetchMock.get(syncStateUrl, waiting)
          fetchMock.post(startUrl, { status: 401, body: { code: 'reconnect_required' } })
          renderRow(provider.Widget)
          fireEvent.click(await screen.findByRole('button', { name: 'Start syncing' }))
          fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Start syncing' }))
          expect(await screen.findByText(`Access to ${provider.label} expired or was removed. Reconnect to keep syncing.`)).to.exist
        })
      })

      it('does not ask when a reconnected account goes on syncing', async function () {
        window.history.replaceState(null, '', `/user/settings?${provider.id}=connected#project-sync`)
        fetchMock.get(statusUrl, provider.rawLinked)
        fetchMock.get(syncStateUrl, { state: 'idle', failed: 0, lastSyncedAt: null, awaitingStart: false })
        try {
          renderRow(provider.Widget)
          expect(await screen.findByText('All projects are up to date')).to.exist
          expect(screen.queryByRole('dialog')).to.equal(null)
          expect(screen.queryByRole('button', { name: 'Start syncing' })).to.equal(null)
        } finally {
          window.history.replaceState(null, '', window.location.pathname)
        }
      })

      it('shows success after a link callback sends connected', async function () {
        window.history.replaceState(null, '', `/user/settings?${provider.id}=connected#project-sync`)
        fetchMock.get(statusUrl, provider.rawLinked)
        try {
          render(<CloudSyncLinkResult providerId={provider.id} label={provider.label} />)
          expect(await screen.findByText(`Linked to ${provider.label}.`)).to.exist
        } finally {
          window.history.replaceState(null, '', window.location.pathname)
        }
      })

      it('explains a link result from the address bar once and removes it', async function () {
        window.history.replaceState(null, '', `/user/settings?${provider.id}=denied#project-sync`)
        fetchMock.get(statusUrl, provider.rawUnlinked)
        try {
          render(<CloudSyncLinkResult providerId={provider.id} label={provider.label} />)
          expect(await screen.findByText(`Linking ${provider.label} was cancelled.`)).to.exist
          expect(window.location.search).to.equal('')
        } finally {
          window.history.replaceState(null, '', window.location.pathname)
        }
      })
    })
  })

  it('starts the Nextcloud login with the server address and waits for it', async function () {
    setMeta('ol-nextcloudSyncEnabled', true)
    fetchMock.get('/auth/nextcloud/status', { linked: false })
    fetchMock.post('/auth/nextcloud/link', { loginUrl: 'https://cloud.example/login' })
    fetchMock.post('/auth/nextcloud/poll', { linked: false })
    const open = window.open
    window.open = (() => null) as any
    try {
      renderRow(NextcloudSettingsWidget)
      fireEvent.click(await screen.findByRole('button', { name: 'Link' }))
      fireEvent.change(await screen.findByLabelText('Nextcloud server URL'), {
        target: { value: 'https://cloud.example' },
      })
      fireEvent.click(screen.getAllByRole('button', { name: 'Link' }).pop()!)
      expect(await screen.findByText('Waiting for Nextcloud authorization...')).to.exist
      expect(fetchMock.callHistory.called('/auth/nextcloud/link')).to.equal(true)
      await waitFor(() => expect(screen.queryByRole('dialog')).to.equal(null))
    } finally {
      window.open = open
    }
  })

  it('keeps the window open with the reason when the Nextcloud address is refused', async function () {
    setMeta('ol-nextcloudSyncEnabled', true)
    fetchMock.get('/auth/nextcloud/status', { linked: false })
    fetchMock.post('/auth/nextcloud/link', { status: 400, body: { code: 'invalid_url' } })
    renderRow(NextcloudSettingsWidget)
    fireEvent.click(await screen.findByRole('button', { name: 'Link' }))
    fireEvent.change(await screen.findByLabelText('Nextcloud server URL'), {
      target: { value: 'https://10.0.0.1' },
    })
    fireEvent.click(screen.getAllByRole('button', { name: 'Link' }).pop()!)
    expect(await screen.findByText(/This address cannot be used/)).to.exist
    expect(screen.getByRole('dialog')).to.exist
  })
})
