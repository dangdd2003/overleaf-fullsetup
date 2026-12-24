import { render, screen, fireEvent, waitFor, act } from '@testing-library/react'
import { expect } from 'chai'
import sinon from 'sinon'
import fetchMock from 'fetch-mock'
import { GoogleDriveLinkingWidget } from '@/features/settings/components/linking/google-drive-widget'
import GoogleDriveLogo from '@/shared/svgs/google-drive-logo'

function isFetchCalled(url: string): boolean {
  if (
    fetchMock.callHistory &&
    typeof fetchMock.callHistory.called === 'function'
  ) {
    return fetchMock.callHistory.called(url)
  }
  return Boolean((fetchMock as any).called?.(url))
}

function getFetchLastCall(url: string): any {
  if (
    fetchMock.callHistory &&
    typeof fetchMock.callHistory.lastCall === 'function'
  ) {
    const call = fetchMock.callHistory.lastCall(url)
    return call
  }
  const call = (fetchMock as any).lastCall?.(url)
  return call
}

describe('<GoogleDriveLogo />', function () {
  it('renders Google Drive logo svg with default size 24', function () {
    const { container } = render(<GoogleDriveLogo />)
    const svg = container.querySelector('svg')
    expect(svg).to.exist
    expect(svg?.getAttribute('width')).to.equal('24')
    expect(svg?.getAttribute('height')).to.equal('24')
    expect(svg?.getAttribute('viewBox')).to.equal('0 0 87.3 78')
  })

  it('renders Google Drive logo svg with custom size', function () {
    const { container } = render(<GoogleDriveLogo size={48} />)
    const svg = container.querySelector('svg')
    expect(svg).to.exist
    expect(svg?.getAttribute('width')).to.equal('48')
    expect(svg?.getAttribute('height')).to.equal('48')
  })
})

describe('<GoogleDriveLinkingWidget />', function () {
  beforeEach(function () {
    fetchMock.removeRoutes().clearHistory()
    window.metaAttributesCache.delete('ol-googleDrive')
    window.metaAttributesCache.set('ol-csrfToken', 'test-csrf-token')
  })

  afterEach(function () {
    fetchMock.removeRoutes().clearHistory()
    window.metaAttributesCache.delete('ol-googleDrive')
    window.metaAttributesCache.delete('ol-csrfToken')
    sinon.restore()
  })

  describe('Unlinked State', function () {
    it('renders unlinked state with description and link button that opens oauth popup', async function () {
      const openStub = sinon.stub(window, 'open').returns({
        focus: sinon.spy(),
        closed: false,
      } as any)

      render(<GoogleDriveLinkingWidget initialIsLinked={false} />)

      expect(screen.getByText('Google Drive')).to.exist
      expect(
        screen.getByText(
          /Keep your Overleaf projects in sync with your Google Drive account/
        )
      ).to.exist

      const linkButton = screen.getByRole('button', { name: /Link/ })
      expect(linkButton).to.exist
      fireEvent.click(linkButton)

      expect(openStub.calledOnce).to.be.true
      expect(openStub.firstCall.args[0]).to.equal(
        '/auth/google-drive/oauth?popup=true'
      )
      expect(openStub.firstCall.args[1]).to.equal('google_drive_oauth')
    })

    it('updates to linked state when receiving oauth success postMessage', async function () {
      fetchMock.get('/auth/google-drive/status', {
        isLinked: true,
        googleEmail: 'linked-via-popup@example.com',
      })

      render(<GoogleDriveLinkingWidget initialIsLinked={false} />)

      window.dispatchEvent(
        new MessageEvent('message', {
          origin: window.location.origin,
          data: { type: 'google-drive:oauth-success' },
        })
      )

      await waitFor(() => {
        expect(screen.getByText('linked-via-popup@example.com')).to.exist
      })
    })

    it('dismisses an OAuth action error after the notice timeout', function () {
      const clock = sinon.useFakeTimers()
      render(<GoogleDriveLinkingWidget initialIsLinked={false} />)
      act(() => {
        window.dispatchEvent(new MessageEvent('message', {
          origin: window.location.origin,
          data: { type: 'google-drive:oauth-error', error: 'google_drive_oauth_denied' },
        }))
      })
      expect(screen.getByText('Google Drive access was not granted')).to.exist
      act(() => { clock.tick(6000) })
      expect(screen.queryByText('Google Drive access was not granted')).to.be.null
      expect(screen.getByRole('button', { name: /Link/ })).to.exist
    })

    it('displays error message when receiving oauth error postMessage', async function () {
      render(<GoogleDriveLinkingWidget initialIsLinked={false} />)

      window.dispatchEvent(
        new MessageEvent('message', {
          origin: window.location.origin,
          data: {
            type: 'google-drive:oauth-error',
            error: 'google_drive_oauth_denied',
          },
        })
      )

      await waitFor(() => {
        expect(screen.getByText('Google Drive access was not granted')).to.exist
      })
    })

    it('says when Google Drive is not set up on the site', function () {
      window.history.replaceState(null, '', '?error=google_drive_not_configured')
      try {
        render(<GoogleDriveLinkingWidget initialIsLinked={false} />)
        screen.getByText(/Linking Google Drive is not set up on this site/)
      } finally {
        window.history.replaceState(null, '', window.location.pathname)
      }
    })

    it('displays a generic error message for an unrecognised error code', async function () {
      render(<GoogleDriveLinkingWidget initialIsLinked={false} />)

      window.dispatchEvent(
        new MessageEvent('message', {
          origin: window.location.origin,
          data: {
            type: 'google-drive:oauth-error',
            error: 'something_unexpected',
          },
        })
      )

      await waitFor(() => {
        expect(screen.getByText('Failed to link Google Drive account')).to.exist
      })
    })
  })

  describe('Turned off by a site admin', function () {
    it('renders nothing when no account is linked', async function () {
      fetchMock.get('/auth/google-drive/status', {
        isLinked: false,
        turnedOff: true,
      })
      render(<GoogleDriveLinkingWidget />)

      await waitFor(() => {
        expect(screen.queryByTestId('google-drive-linking-widget')).to.be.null
      })
    })

    it('only offers to unlink a linked account', async function () {
      fetchMock.get('/auth/google-drive/status', {
        isLinked: true,
        googleEmail: 'researcher@gmail.com',
        turnedOff: true,
      })
      fetchMock.get('/auth/google-drive/bulk-sync', { job: null })
      fetchMock.get('/auth/google-drive/import-job', { job: null })
      render(<GoogleDriveLinkingWidget />)

      await screen.findByText('researcher@gmail.com')
      expect(screen.getByRole('button', { name: /Unlink/ })).to.exist
      expect(screen.queryByTestId('google-drive-scan-button')).to.be.null
      expect(screen.queryByTestId('google-drive-bulk-sync-button')).to.be.null
    })
  })

  describe('Linked State', function () {
    it('renders linked state with account email and unlink button', async function () {
      render(
        <GoogleDriveLinkingWidget
          initialIsLinked={true}
          initialGoogleEmail="researcher@gmail.com"
          initialLinkedAt="2026-08-30T10:00:00.000Z"
        />
      )

      expect(screen.getByText('Google Drive')).to.exist
      expect(screen.getByText(/Linked to Google Drive as/)).to.exist
      expect(screen.getByText('researcher@gmail.com')).to.exist

      const unlinkButton = screen.getByRole('button', {
        name: /Unlink/,
      })
      expect(unlinkButton).to.exist
    })

    it('opens confirmation modal when clicking unlink button', async function () {
      render(
        <GoogleDriveLinkingWidget
          initialIsLinked={true}
          initialGoogleEmail="researcher@gmail.com"
        />
      )

      const unlinkButton = screen.getByRole('button', {
        name: /Unlink/,
      })
      fireEvent.click(unlinkButton)

      await waitFor(() => {
        expect(screen.getByText('Unlink Google Drive Account')).to.exist
        expect(
          screen.getByText(
            /Any projects that you have synced with Google Drive will be disconnected/
          )
        ).to.exist
      })
    })

    it('cancels unlink and closes modal when cancel button is clicked', async function () {
      render(
        <GoogleDriveLinkingWidget
          initialIsLinked={true}
          initialGoogleEmail="researcher@gmail.com"
        />
      )

      fireEvent.click(screen.getByRole('button', { name: /Unlink/ }))

      await waitFor(() => {
        expect(screen.getByText('Unlink Google Drive Account')).to.exist
      })

      const cancelBtn = screen.getByRole('button', { name: 'Cancel' })
      fireEvent.click(cancelBtn)

      await waitFor(() => {
        expect(
          screen.queryByText(
            /Any projects that you have synced with Google Drive/
          )
        ).to.not.exist
      })
    })

    it('performs unlink request on confirm, updates UI to unlinked state, and calls onUnlinkSuccess', async function () {
      fetchMock.post('/auth/google-drive/unlink', {
        status: 200,
        body: { success: true },
      })
      const onUnlinkSuccess = sinon.spy()

      render(
        <GoogleDriveLinkingWidget
          initialIsLinked={true}
          initialGoogleEmail="researcher@gmail.com"
          onUnlinkSuccess={onUnlinkSuccess}
        />
      )

      fireEvent.click(screen.getByRole('button', { name: /Unlink/ }))

      await waitFor(() => {
        expect(screen.getByText('Unlink Google Drive Account')).to.exist
      })

      const modal = screen.getByRole('dialog')
      const confirmBtn = modal.querySelector('.btn-danger-ghost') as HTMLElement
      fireEvent.click(confirmBtn)

      await waitFor(() => {
        expect(isFetchCalled('/auth/google-drive/unlink')).to.be.true
        const call = getFetchLastCall('/auth/google-drive/unlink')
        const token =
          call?.args?.[1]?.headers?.['X-Csrf-Token'] ||
          call?.options?.headers?.['x-csrf-token'] ||
          call?.[1]?.headers?.['X-Csrf-Token']
        expect(token).to.equal('test-csrf-token')
      })

      await waitFor(() => {
        expect(screen.getByRole('button', { name: /Link/ })).to.exist
        expect(screen.queryByText('researcher@gmail.com')).to.not.exist
        expect(onUnlinkSuccess.calledOnce).to.be.true
      })
    })

    it('renders a "Scan for existing projects" button', async function () {
      render(
        <GoogleDriveLinkingWidget
          initialIsLinked={true}
          initialGoogleEmail="researcher@gmail.com"
        />
      )

      expect(screen.getByRole('button', { name: 'Scan for existing projects' }))
        .to.exist
    })



    it('handles unlink error and displays user-facing error message', async function () {
      fetchMock.post('/auth/google-drive/unlink', {
        status: 500,
        body: { message: 'Server failed to revoke token' },
      })
      const onUnlinkError = sinon.spy()

      render(
        <GoogleDriveLinkingWidget
          initialIsLinked={true}
          initialGoogleEmail="researcher@gmail.com"
          onUnlinkError={onUnlinkError}
        />
      )

      fireEvent.click(screen.getByRole('button', { name: /Unlink/ }))

      await waitFor(() => {
        expect(screen.getByText('Unlink Google Drive Account')).to.exist
      })

      const modal = screen.getByRole('dialog')
      const confirmBtn = modal.querySelector('.btn-danger-ghost') as HTMLElement
      fireEvent.click(confirmBtn)

      await waitFor(() => {
        expect(screen.getByText('Server failed to revoke token')).to.exist
        expect(onUnlinkError.calledOnce).to.be.true
      })
    })
  })

  describe('Sync projects to Google Drive', function () {
    const projects = [
      {
        id: 'project-1',
        name: 'Thesis',
        lastUpdated: '2026-09-10T10:00:00.000Z',
        linked: true,
        lastSyncedAt: '2026-09-01T10:00:00.000Z',
      },
      {
        id: 'project-2',
        name: 'Paper draft',
        lastUpdated: '2026-09-09T10:00:00.000Z',
        linked: false,
        lastSyncedAt: null,
      },
    ]

    function runningJob(status = 'running') {
      return {
        id: 'job-1',
        status,
        total: 2,
        syncedCount: 0,
        failedCount: 0,
        projects: [
          {
            projectId: 'project-1',
            name: 'Thesis',
            status: 'syncing',
            error: null,
          },
          {
            projectId: 'project-2',
            name: 'Paper draft',
            status: 'queued',
            error: null,
          },
        ],
      }
    }

    function renderLinked() {
      return render(
        <GoogleDriveLinkingWidget
          initialIsLinked={true}
          initialGoogleEmail="researcher@gmail.com"
        />
      )
    }

    beforeEach(function () {
      fetchMock.get('/auth/google-drive/projects', { projects })
    })

    it('orders the buttons unlink, scan, then sync projects', async function () {
      fetchMock.get('/auth/google-drive/bulk-sync', { job: null })
      const { container } = renderLinked()

      const labels = Array.from(
        container.querySelectorAll('.settings-widget-container button')
      ).map(button => button.textContent)
      expect(labels).to.deep.equal([
        'Unlink',
        'Scan for existing projects',
        'Sync projects to Google Drive',
      ])
      expect(screen.queryByTestId('google-drive-bulk-sync-panel')).to.be.null
    })

    it('lists projects and queues the selected ones in the background', async function () {
      fetchMock.get('/auth/google-drive/bulk-sync', { job: null })
      fetchMock.post('/auth/google-drive/bulk-sync', {
        status: 202,
        body: { job: runningJob('queued') },
      })
      renderLinked()

      fireEvent.click(
        screen.getByRole('button', { name: 'Sync projects to Google Drive' })
      )

      await screen.findByText('Thesis')
      expect(screen.getByText('Paper draft')).to.exist
      expect(screen.getByText('Not synced yet')).to.exist

      const syncNow = screen.getByTestId('google-drive-bulk-sync-now')
      expect(syncNow.hasAttribute('disabled')).to.be.true

      fireEvent.click(screen.getByTestId('google-drive-bulk-sync-select-all'))
      expect(
        screen
          .getAllByRole('checkbox')
          .every(checkbox => (checkbox as HTMLInputElement).checked)
      ).to.be.true

      fireEvent.click(syncNow)

      await waitFor(() => {
        expect(isFetchCalled('/auth/google-drive/bulk-sync')).to.be.true
        expect(
          screen
            .getByTestId('google-drive-bulk-sync-button')
            .getAttribute('data-ol-loading')
        ).to.equal('true')
      })

      const call = getFetchLastCall('/auth/google-drive/bulk-sync')
      const body = call?.options?.body || call?.[1]?.body
      expect(JSON.parse(body as string)).to.deep.equal({
        projectIds: ['project-1', 'project-2'],
      })
    })

    it('shows the sync button loading when a sync is already running', async function () {
      fetchMock.get('/auth/google-drive/bulk-sync', { job: runningJob() })
      renderLinked()

      await waitFor(() => {
        expect(
          screen
            .getByTestId('google-drive-bulk-sync-button')
            .getAttribute('data-ol-loading')
        ).to.equal('true')
      })
    })

    it('cancel stops a running sync and closes the table', async function () {
      fetchMock.get('/auth/google-drive/bulk-sync', { job: null })
      fetchMock.post('/auth/google-drive/bulk-sync', {
        status: 202,
        body: { job: runningJob() },
      })
      fetchMock.post('/auth/google-drive/bulk-sync/cancel', {
        job: runningJob('cancelled'),
      })
      renderLinked()

      fireEvent.click(
        screen.getByRole('button', { name: 'Sync projects to Google Drive' })
      )
      await screen.findByText('Thesis')
      fireEvent.click(screen.getByRole('checkbox', { name: 'Thesis' }))
      fireEvent.click(screen.getByTestId('google-drive-bulk-sync-now'))
      await screen.findByText('Queued')

      fireEvent.click(screen.getByTestId('google-drive-bulk-sync-cancel'))

      await waitFor(() => {
        expect(isFetchCalled('/auth/google-drive/bulk-sync/cancel')).to.be.true
        expect(screen.queryByTestId('google-drive-bulk-sync-panel')).to.be.null
      })
      expect(
        screen
          .getByTestId('google-drive-bulk-sync-button')
          .getAttribute('data-ol-loading')
      ).to.equal('false')
    })

    it('cancel just closes the table when nothing is running', async function () {
      fetchMock.get('/auth/google-drive/bulk-sync', { job: null })
      renderLinked()

      fireEvent.click(
        screen.getByRole('button', { name: 'Sync projects to Google Drive' })
      )
      await screen.findByText('Thesis')
      fireEvent.click(screen.getByTestId('google-drive-bulk-sync-cancel'))

      await waitFor(() => {
        expect(screen.queryByTestId('google-drive-bulk-sync-panel')).to.be.null
      })
      expect(isFetchCalled('/auth/google-drive/bulk-sync/cancel')).to.be.false
    })
  })


  describe('Scan for existing projects (Import table)', function () {
    const folders = [
      {
        folderId: 'f-1',
        name: 'Drive Thesis',
        linked: false,
        projectId: null,
        lastSyncedAt: null,
      },
      {
        folderId: 'f-2',
        name: 'Drive Paper',
        linked: true,
        projectId: 'p-2',
        lastSyncedAt: '2026-09-01T10:00:00.000Z',
      },
    ]

    function runningImportJob(status = 'running') {
      return {
        id: 'import-job-1',
        status,
        total: 2,
        importedCount: 0,
        failedCount: 0,
        folders: [
          {
            folderId: 'f-1',
            name: 'Drive Thesis',
            status: 'importing',
            error: null,
            projectId: null,
          },
          {
            folderId: 'f-2',
            name: 'Drive Paper',
            status: 'queued',
            error: null,
            projectId: 'p-2',
          },
        ],
      }
    }

    it('lists folders from Drive and queues import job when Import now is clicked', async function () {
      fetchMock.get('/auth/google-drive/import-job', { job: null })
      fetchMock.get('/auth/google-drive/import-folders', { folders })
      fetchMock.post('/auth/google-drive/import-job', {
        status: 202,
        body: { job: runningImportJob() },
      })

      render(
        <GoogleDriveLinkingWidget
          initialIsLinked={true}
          initialGoogleEmail="researcher@gmail.com"
        />
      )

      fireEvent.click(
        screen.getByRole('button', { name: 'Scan for existing projects' })
      )

      await screen.findByText('Drive Thesis')
      expect(screen.getByText('Drive Paper')).to.exist
      expect(screen.getByText('New in Google Drive')).to.exist
      expect(screen.getByText(/Already linked/)).to.exist

      // Click import now
      fireEvent.click(screen.getByTestId('google-drive-import-now'))

      await waitFor(() => {
        expect(isFetchCalled('/auth/google-drive/import-job')).to.be.true
      })
    })

    it('shows scan button loading when an import job is active', async function () {
      fetchMock.get('/auth/google-drive/import-job', { job: runningImportJob() })
      render(
        <GoogleDriveLinkingWidget
          initialIsLinked={true}
          initialGoogleEmail="researcher@gmail.com"
        />
      )

      await waitFor(() => {
        expect(
          screen
            .getByTestId('google-drive-scan-button')
            .getAttribute('data-ol-loading')
        ).to.equal('true')
      })
    })

    it('cancel closes the import table', async function () {
      fetchMock.get('/auth/google-drive/import-job', { job: null })
      fetchMock.get('/auth/google-drive/import-folders', { folders })

      render(
        <GoogleDriveLinkingWidget
          initialIsLinked={true}
          initialGoogleEmail="researcher@gmail.com"
        />
      )

      fireEvent.click(
        screen.getByRole('button', { name: 'Scan for existing projects' })
      )

      await screen.findByText('Drive Thesis')
      fireEvent.click(screen.getByTestId('google-drive-import-cancel'))

      await waitFor(() => {
        expect(screen.queryByTestId('google-drive-import-panel')).to.be.null
      })
    })
  })

  describe('Status Fetch on Mount', function () {
    it('fetches status from endpoint on mount when not supplied via props/meta', async function () {
      fetchMock.get('/auth/google-drive/status', {
        isLinked: true,
        googleEmail: 'auto-fetched@example.com',
        linkedAt: '2026-08-30T10:00:00.000Z',
      })

      render(<GoogleDriveLinkingWidget />)

      await waitFor(() => {
        expect(isFetchCalled('/auth/google-drive/status')).to.be.true
        expect(screen.getByText('auto-fetched@example.com')).to.exist
      })
    })

    it('displays reauth message and switches to unlinked state when token decryption fails', async function () {
      fetchMock.get('/auth/google-drive/status', {
        isLinked: false,
        needsReauth: true,
        error: 'token_decryption_failed',
        googleEmail: 'user@example.com',
      })

      render(<GoogleDriveLinkingWidget />)

      await waitFor(() => {
        expect(isFetchCalled('/auth/google-drive/status')).to.be.true
        expect(
          screen.getByText(
            'Your Google Drive authorization has expired or the server encryption key has changed. Please link your account again.'
          )
        ).to.exist
        expect(screen.getByRole('button', { name: /Link/ })).to.exist
      })
    })
  })

  describe('Status Refresh on Tab Focus', function () {
    it('re-fetches status when the tab becomes visible again while unlinked, as a fallback', async function () {
      render(<GoogleDriveLinkingWidget initialIsLinked={false} />)

      fetchMock.get('/auth/google-drive/status', {
        isLinked: true,
        googleEmail: 'came-back@example.com',
      })

      Object.defineProperty(document, 'visibilityState', {
        value: 'visible',
        configurable: true,
      })
      document.dispatchEvent(new Event('visibilitychange'))

      await waitFor(() => {
        expect(isFetchCalled('/auth/google-drive/status')).to.be.true
        expect(screen.getByText('came-back@example.com')).to.exist
      })
    })

    it('does not re-fetch status on tab focus once already linked', async function () {
      render(
        <GoogleDriveLinkingWidget
          initialIsLinked={true}
          initialGoogleEmail="researcher@gmail.com"
        />
      )

      Object.defineProperty(document, 'visibilityState', {
        value: 'visible',
        configurable: true,
      })
      document.dispatchEvent(new Event('visibilitychange'))

      expect(isFetchCalled('/auth/google-drive/status')).to.be.false
    })
  })
})
