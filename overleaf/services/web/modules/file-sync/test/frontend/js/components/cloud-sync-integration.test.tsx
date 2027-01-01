import { expect } from 'chai'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import fetchMock from 'fetch-mock'
import DropboxSyncPanel from '@modules/dropbox-sync/frontend/js/features/dropbox-sync/components/dropbox-sync-panel'
import NextcloudSyncPanel from '@modules/nextcloud-sync/frontend/js/features/nextcloud-sync/components/nextcloud-sync-panel'
import GoogleDrivePanel from '@modules/google-drive-sync/frontend/js/features/google-drive-sync/components/google-drive-panel'
import { EditorContext } from '@/shared/context/editor-context'
import { SplitTestProvider } from '@/shared/context/split-test-context'

// The same project sync window runs for every cloud provider
const providers = [
  { id: 'dropbox', switchKey: 'dropboxSync', label: 'Dropbox', flag: 'ol-dropboxSyncEnabled', Panel: DropboxSyncPanel, unlinkTitle: 'Unlink Dropbox' },
  { id: 'nextcloud', switchKey: 'nextcloudSync', label: 'Nextcloud', flag: 'ol-nextcloudSyncEnabled', Panel: NextcloudSyncPanel, unlinkTitle: 'Unlink Nextcloud' },
  { id: 'google-drive', switchKey: 'googleDrive', label: 'Google Drive', flag: 'ol-googleDriveSyncEnabled', Panel: GoogleDrivePanel, unlinkTitle: 'Unlink Google Drive' },
]

// getMeta caches into window.metaAttributesCache, so it must be cleared
// whenever document.head is rewritten
function setMeta(flag: string, enabled: boolean) {
  window.metaAttributesCache?.clear()
  document.head.innerHTML =
    '<meta name="ol-project_id" content="proj1">' +
    '<meta name="ol-csrfToken" content="csrf-token-123">' +
    (enabled ? `<meta name="${flag}" data-type="boolean" content="">` : '')
}

describe('Cloud sync project window', function () {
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
      const base = `/project/proj1/${provider.id}`
      const statusUrl = `${base}/status`
      const row = new RegExp(`Sync this project with a ${provider.label} folder\\.`)
      const linkedOwner = { linked: true, isOwner: true, canSync: true, canUnlink: true, folder: 'Thesis' }

      function renderPanel(isProjectOwner = true) {
        return render(
          <SplitTestProvider>
            <EditorContext.Provider value={{ isProjectOwner } as any}>
              <provider.Panel />
            </EditorContext.Provider>
          </SplitTestProvider>
        )
      }

      async function openWindow() {
        fireEvent.click(await screen.findByRole('button', { name: row }))
        expect(await screen.findByText(`Sync with ${provider.label}`)).to.exist
        await waitFor(() =>
          expect(screen.queryByText('Loading sync status...')).to.equal(null)
        )
      }

      function setSwitches(switches: object) {
        document.head.insertAdjacentHTML(
          'beforeend',
          `<meta name="ol-syncSwitches" data-type="json" content='${JSON.stringify(switches)}'>`
        )
      }

      beforeEach(function () {
        setMeta(provider.flag, true)
      })

      it('makes no request when the feature is disabled', function () {
        setMeta(provider.flag, false)
        const { container } = renderPanel()
        expect(container.firstChild).to.equal(null)
        expect(fetchMock.callHistory.called(statusUrl)).to.equal(false)
      })

      it('sends the owner to the account settings when the account is not linked', async function () {
        fetchMock.get(statusUrl, { linked: false, isOwner: true, canSync: false, reconnectRequired: true })
        renderPanel()
        await openWindow()
        expect(
          await screen.findByText(`Link your ${provider.label} account in Account settings to use it with this project.`)
        ).to.exist
        const link = screen.getByRole('link', { name: 'Go to account settings' })
        expect(link.getAttribute('href')).to.equal('/user/settings#project-sync')
        expect(link.getAttribute('target')).to.equal('_blank')
      })

      it('offers to start syncing a project that is not synced', async function () {
        fetchMock.get(statusUrl, { ...linkedOwner, linked: false, folder: undefined, canSync: true })
        fetchMock.post(`${base}/sync`, 202)
        renderPanel()
        await openWindow()
        expect(await screen.findByText(`This project isn't synced with ${provider.label}.`)).to.exist
        fireEvent.click(screen.getByRole('button', { name: 'Start syncing' }))
        expect(await screen.findByText('Sync started. Changes will appear shortly.')).to.exist
      })

      it('says that syncing was stopped for this project, and offers to start again', async function () {
        fetchMock.get(statusUrl, { linked: false, stopped: true, isOwner: true, canSync: true })
        renderPanel()
        await openWindow()
        expect(await screen.findByText(`You stopped syncing this project with ${provider.label}.`)).to.exist
        expect(screen.getByRole('button', { name: 'Start syncing' })).to.exist
        expect(screen.queryByRole('link', { name: 'Go to account settings' })).to.equal(null)
      })

      it('drops the message of the last sync when the project is stopped', async function () {
        fetchMock.get(statusUrl, { ...linkedOwner, lastSyncedAt: '2026-03-04T12:00:00.000Z' })
        fetchMock.post(`${base}/sync`, 202)
        fetchMock.post(`${base}/unlink`, 204)
        renderPanel()
        await openWindow()
        fireEvent.click(await screen.findByRole('button', { name: 'sync this project now' }))
        await screen.findByText('Sync started. Changes will appear shortly.')
        fireEvent.click(screen.getByRole('button', { name: 'Stop syncing this project' }))
        fireEvent.click(await screen.findByRole('button', { name: 'Stop syncing' }))
        await waitFor(() => expect(fetchMock.callHistory.called(`${base}/unlink`)).to.equal(true))
        await waitFor(() =>
          expect(screen.queryByText('Sync started. Changes will appear shortly.')).to.equal(null)
        )
      })

      it('shows the folder, its link and the last sync time', async function () {
        fetchMock.get(statusUrl, {
          ...linkedOwner,
          folderUrl: 'https://files.example/Thesis',
          lastSyncedAt: '2026-03-04T12:00:00.000Z',
        })
        renderPanel()
        await openWindow()
        expect(
          await screen.findByText(
            (_, el) => el?.tagName === 'P' && el.textContent === `This project is in your ${provider.label} folder at Thesis.`
          )
        ).to.exist
        expect(screen.getByText(/Up to date/)).to.exist
        expect(screen.getByText(/Last synced: .*2026/)).to.exist
        const link = screen.getByRole('link', { name: 'Thesis' })
        expect(link.getAttribute('href')).to.equal('https://files.example/Thesis')
        expect(link.getAttribute('rel')).to.equal('noopener noreferrer')
        expect(link.getAttribute('target')).to.equal('_blank')
        expect(screen.queryByRole('button', { name: `Open folder in ${provider.label}` })).to.equal(null)
      })

      it('starts a sync with the CSRF token', async function () {
        fetchMock.get(statusUrl, { ...linkedOwner, lastSyncedAt: '2026-03-04T12:00:00.000Z' })
        fetchMock.post(`${base}/sync`, 202)
        renderPanel()
        await openWindow()
        fireEvent.click(await screen.findByRole('button', { name: 'sync this project now' }))
        await waitFor(() => expect(fetchMock.callHistory.called(`${base}/sync`)).to.equal(true))
        const call = fetchMock.callHistory.lastCall(`${base}/sync`)
        expect(new Headers(call?.options?.headers).get('X-Csrf-Token')).to.equal('csrf-token-123')
        expect(await screen.findByText('Sync started. Changes will appear shortly.')).to.exist
      })

      it('tells the user when a manual sync is too soon', async function () {
        fetchMock.get(statusUrl, { ...linkedOwner, lastSyncedAt: '2026-03-04T12:00:00.000Z' })
        fetchMock.post(`${base}/sync`, { status: 429, body: { code: 'rate_limited', retryAt: '2026-03-04T13:00:00.000Z' } })
        renderPanel()
        await openWindow()
        fireEvent.click(await screen.findByRole('button', { name: 'sync this project now' }))
        expect(await screen.findByText(/Try again at/)).to.exist
      })

      it('explains a deleted folder with the shared message', async function () {
        fetchMock.get(statusUrl, { ...linkedOwner, lastError: { code: 'folder_missing' } })
        renderPanel()
        await openWindow()
        expect(
          await screen.findByText(
            `The ${provider.label} folder of this project was deleted or moved. Create it again to keep syncing.`
          )
        ).to.exist
      })

      it('offers to create the folder again as the main action when it is missing', async function () {
        fetchMock.get(statusUrl, { ...linkedOwner, lastSyncedAt: '2026-03-04T12:00:00.000Z', lastError: { code: 'folder_missing' } })
        fetchMock.post(`${base}/sync`, 202)
        renderPanel()
        await openWindow()
        fireEvent.click(await screen.findByRole('button', { name: 'Create folder again' }))
        await waitFor(() => expect(fetchMock.callHistory.called(`${base}/sync`)).to.equal(true))
      })

      it('shows the help line with the sync link inside the sentence', async function () {
        fetchMock.get(statusUrl, { ...linkedOwner, lastSyncedAt: '2026-03-04T12:00:00.000Z' })
        renderPanel()
        await openWindow()
        expect(
          await screen.findByText(
            (_, el) =>
              el?.tagName === 'P' &&
              el.textContent === `Changes not appearing in ${provider.label}? Please wait a few minutes. If they still don't appear, you can sync this project now.`
          )
        ).to.exist
      })

      it('keeps only the Close button in the footer', async function () {
        fetchMock.get(statusUrl, { ...linkedOwner, lastSyncedAt: '2026-03-04T12:00:00.000Z' })
        renderPanel()
        await openWindow()
        const footer = document.querySelector('.modal-footer') as HTMLElement
        expect(footer).to.not.equal(null)
        expect(footer.querySelectorAll('button')).to.have.length(1)
        expect(footer.textContent).to.equal('Close')
      })

      it('lets a collaborator see the status with an info box and no sync button', async function () {
        fetchMock.get(statusUrl, { linked: true, isOwner: false, folder: 'Thesis', lastSyncedAt: '2026-03-04T12:00:00.000Z' })
        renderPanel(false)
        await openWindow()
        expect(
          await screen.findByText('Only the project owner can sync this project or unlink it. You can see its status here.')
        ).to.exist
        expect(screen.queryByRole('button', { name: 'sync this project now' })).to.equal(null)
        expect(screen.queryByRole('button', { name: 'Stop syncing this project' })).to.equal(null)
      })

      it('lists conflicts with a dismiss action, only when there are conflicts', async function () {
        fetchMock.get(statusUrl, {
          ...linkedOwner,
          conflicts: [{ path: 'main.tex', copyPath: 'main (conflict copy).tex' }],
        })
        renderPanel()
        await openWindow()
        expect(await screen.findByText('main.tex → main (conflict copy).tex')).to.exist
        expect(screen.getByRole('button', { name: 'Dismiss conflicts' })).to.exist
      })

      it('shows no conflict or warning block when there are none', async function () {
        fetchMock.get(statusUrl, { ...linkedOwner, lastSyncedAt: '2026-03-04T12:00:00.000Z' })
        renderPanel()
        await openWindow()
        expect(screen.queryByText(/Conflicts detected/)).to.equal(null)
        expect(screen.queryByText(/Some files were not synced/)).to.equal(null)
      })

      it('unlinks the project only after confirmation', async function () {
        fetchMock.get(statusUrl, { ...linkedOwner, lastSyncedAt: '2026-03-04T12:00:00.000Z' })
        fetchMock.post(`${base}/unlink`, 204)
        renderPanel()
        await openWindow()
        fireEvent.click(screen.getByRole('button', { name: 'Stop syncing this project' }))
        expect(
          await screen.findByText(`This project will stop syncing with ${provider.label}. Your files stay as they are.`)
        ).to.exist
        expect(fetchMock.callHistory.called(`${base}/unlink`)).to.equal(false)
        fireEvent.click(screen.getByRole('button', { name: 'Stop syncing' }))
        await waitFor(() => expect(fetchMock.callHistory.called(`${base}/unlink`)).to.equal(true))
      })

      if (provider.id === 'dropbox') {
        it('shows the Apps folder of the app in the path, as the folder link has it', async function () {
          fetchMock.get(statusUrl, {
            ...linkedOwner,
            folder: 'Overleaf/Thesis',
            folderUrl: 'https://www.dropbox.com/home/Apps/Overleaf%20App/Overleaf/Thesis',
          })
          renderPanel()
          await openWindow()
          const link = screen.getByRole('link', { name: 'Apps/Overleaf App/Overleaf/Thesis' })
          expect(link.getAttribute('href')).to.equal('https://www.dropbox.com/home/Apps/Overleaf%20App/Overleaf/Thesis')
        })
      }

      it('shows the card and a loading line before the status arrives', async function () {
        let answer!: (status: object) => void
        fetchMock.get(statusUrl, new Promise<object>(resolve => { answer = resolve }))
        renderPanel()
        fireEvent.click(screen.getByRole('button', { name: row }))
        expect(await screen.findByText('Loading sync status...')).to.exist
        expect(screen.queryByText(`This project isn't synced with ${provider.label}.`)).to.equal(null)
        answer({ ...linkedOwner, lastSyncedAt: '2026-03-04T12:00:00.000Z' })
        expect(await screen.findByText(/Up to date/)).to.exist
      })

      it('never shows the card when the page says an admin turned it off', function () {
        setSwitches({ [provider.switchKey]: false })
        const { container } = renderPanel()
        expect(container.firstChild).to.equal(null)
        expect(fetchMock.callHistory.called(statusUrl)).to.equal(false)
      })

      it('renders nothing when an admin turned the integration off', async function () {
        fetchMock.get(statusUrl, { ...linkedOwner, turnedOff: true })
        renderPanel()
        await waitFor(() => expect(fetchMock.callHistory.called(statusUrl)).to.equal(true))
        await new Promise(resolve => setTimeout(resolve, 50))
        expect(screen.queryByRole('button', { name: row })).to.equal(null)
      })
    })
  })
})
