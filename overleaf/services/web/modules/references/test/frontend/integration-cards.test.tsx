import { render as rtlRender, screen, fireEvent, waitFor } from '@testing-library/react'
import { expect } from 'chai'
import fetchMock from 'fetch-mock'
import type { ReactElement } from 'react'
import { SplitTestProvider } from '@/shared/context/split-test-context'
import { UserSettingsProvider } from '@/shared/context/user-settings-context'
import ZoteroIntegrationCard from '../../frontend/js/entry/zotero-integration-card'
import MendeleyIntegrationCard from '../../frontend/js/entry/mendeley-integration-card'

const render = (ui: ReactElement) =>
  rtlRender(ui, {
    wrapper: ({ children }) => (
      <SplitTestProvider>
        <UserSettingsProvider>{children}</UserSettingsProvider>
      </SplitTestProvider>
    ),
  })

const LINKED = {
  accountLinking: true,
  liveReferenceSearch: true,
  librarySync: true,
  providers: { zotero: true, mendeley: false },
  linked: { zotero: true, mendeley: false },
}

const STATUS = 'path:/references/zotero/status'
const ok = { linked: true, state: 'ok', username: 'ada', itemCount: 1234 }
const statusCalls = () => fetchMock.callHistory.calls(STATUS)

function exposed(references: Record<string, unknown> | undefined) {
  window.metaAttributesCache.set('ol-ExposedSettings', {
    appName: 'Overleaf',
    references,
  } as any)
}

const ACCESS = {
  accountLinking: true,
  providers: { zotero: true, mendeley: false },
  linked: { zotero: false, mendeley: false },
}

const openZoteroRow = () =>
  fireEvent.click(screen.getByRole('button', { name: /Zotero/ }))

describe('reference manager integration cards', function () {
  beforeEach(function () {
    fetchMock.get(STATUS, ok, { name: 'status' })
    fetchMock.get('/library/sync', { running: false, providers: {} }, { name: 'sync' })
  })

  afterEach(function () {
    fetchMock.removeRoutes().clearHistory()
  })

  it('renders nothing when References is off', function () {
    exposed(undefined)
    const { container } = render(<ZoteroIntegrationCard />)
    expect(container.innerHTML).to.equal('')
  })

  it('renders nothing when an admin turned account linking off', function () {
    exposed({ ...ACCESS, accountLinking: false })
    const { container } = render(<ZoteroIntegrationCard />)
    expect(container.innerHTML).to.equal('')
  })

  it('renders nothing for a reference manager the site has not set up', function () {
    exposed(ACCESS)
    const { container } = render(<MendeleyIntegrationCard />)
    expect(container.innerHTML).to.equal('')
  })

  it('shows the card of a reference manager that can be linked', function () {
    exposed(ACCESS)
    render(<ZoteroIntegrationCard />)
    screen.getByRole('button', { name: /Zotero/ })
    screen.getByText('Cite directly or import references')
  })

  it('opens a Zotero modal with the title and a link to account settings when not linked', function () {
    exposed(ACCESS)
    render(<ZoteroIntegrationCard />)

    openZoteroRow()

    const modal = screen.getByTestId('zotero-references-modal')
    expect(modal).to.exist
    expect(
      document.getElementById('zotero-references-modal-title')!.textContent
    ).to.contain('Zotero')
    const settingsLink = screen.getByRole('link', {
      name: /Go to account settings/,
    })
    expect(settingsLink.getAttribute('href')).to.equal(
      '/user/settings#references'
    )
    expect(screen.queryByRole('button', { name: 'Unlink' })).to.be.null
  })

  it('shows the account, its size and what it is used for when Zotero is linked', async function () {
    exposed(LINKED)
    render(<ZoteroIntegrationCard />)
    expect(statusCalls()).to.be.empty

    openZoteroRow()

    await screen.findByText('Connected')
    screen.getByText('ada')
    screen.getByText('1,234')
    screen.getByText('On')
    await screen.findByText('No collection selected')
    expect(statusCalls()).to.have.length(1)
    expect(screen.queryByRole('link', { name: /Re-link your account/ })).to.be
      .null
    expect(screen.getByRole('button', { name: 'Unlink' })).to.exist
    expect(screen.queryByRole('link', { name: /Go to account settings/ })).to
      .be.null
  })

  it('shows the same for a linked Mendeley account', async function () {
    fetchMock.get('path:/references/mendeley/status', {
      ...ok,
      username: 'Ada Lovelace',
    })
    exposed({
      ...LINKED,
      providers: { zotero: false, mendeley: true },
      linked: { zotero: false, mendeley: true },
    })
    render(<MendeleyIntegrationCard />)
    fireEvent.click(screen.getByRole('button', { name: /Mendeley/ }))

    await screen.findByText('Connected')
    screen.getByText('Ada Lovelace')
    screen.getByText('References in Mendeley')
    screen.getByText('1,234')
    await screen.findByText('No collection selected')
    expect(statusCalls()).to.be.empty
  })

  it('says when Zotero refuses the key and offers to link it again', async function () {
    fetchMock.modifyRoute('status', { response: { linked: true, state: 'relink' } })
    exposed(LINKED)
    render(<ZoteroIntegrationCard />)
    openZoteroRow()

    await screen.findByText(/Zotero token expired/)
    expect(screen.queryByText('Connected')).to.be.null
    const link = screen.getByRole('link', { name: /Re-link your account/ })
    expect(link.getAttribute('href')).to.equal('/auth/zotero/oauth')

    // Linked again in the other tab
    fetchMock.modifyRoute('status', { response: ok })
    document.dispatchEvent(new Event('visibilitychange'))
    await screen.findByText('Connected')
  })

  it('tells a key without library access from an invalid one', async function () {
    fetchMock.modifyRoute('status', {
      response: { linked: true, state: 'no_library_access', username: 'ada' },
    })
    exposed(LINKED)
    render(<ZoteroIntegrationCard />)
    openZoteroRow()
    await screen.findByText(/allow library access/)
    screen.getByRole('link', { name: /Re-link your account/ })
  })

  it('does not ask to link again when Zotero is only out of reach', async function () {
    fetchMock.modifyRoute('status', { response: 500 })
    exposed(LINKED)
    render(<ZoteroIntegrationCard />)
    openZoteroRow()
    await screen.findByText(/We couldn’t reach Zotero/)
    expect(screen.queryByRole('link', { name: /Re-link your account/ })).to.be
      .null

    fetchMock.modifyRoute('status', { response: ok })
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }))
    await screen.findByText('Connected')
    expect(statusCalls().at(-1)!.url).to.contain('force=true')
  })

  it('shows the last Library sync and starts one', async function () {
    fetchMock.modifyRoute('sync', {
      response: {
        running: false,
        providers: {
          zotero: {
            libraries: [
              {
                libraryType: 'user',
                libraryId: '1',
                collections: [],
                lastSyncedAt: '2026-12-25T10:00:00.000Z',
                error: null,
              },
            ],
          },
        },
      },
    })
    fetchMock.post('/library/sync', { status: 202, body: { queued: true } })
    exposed(LINKED)
    render(<ZoteroIntegrationCard />)
    openZoteroRow()
    await screen.findByText(/Last synced: Dec 25, 2026/)
    await screen.findByText('Connected')
    fireEvent.click(screen.getByRole('button', { name: 'Sync now' }))
    await waitFor(() =>
      expect(
        fetchMock.callHistory.calls('/library/sync', { method: 'POST' })
      ).to.have.length(1)
    )
  })

  it('asks for confirmation before unlinking and can cancel', function () {
    exposed({ ...ACCESS, linked: { zotero: true, mendeley: false } })
    render(<ZoteroIntegrationCard />)
    openZoteroRow()

    fireEvent.click(screen.getByRole('button', { name: 'Unlink' }))

    expect(screen.getByRole('button', { name: 'Cancel' })).to.exist
    expect(screen.getByRole('button', { name: 'Unlink' })).to.exist
    expect(fetchMock.callHistory.calls('/auth/zotero/unlink')).to.be.empty

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))

    screen.getByText('Loading sync status...')
    expect(fetchMock.callHistory.calls('/auth/zotero/unlink')).to.be.empty
  })

  it('unlinks Zotero after confirmation and shows the unlinked state', async function () {
    fetchMock.post('/auth/zotero/unlink', { status: 200, body: {} })
    exposed({ ...ACCESS, linked: { zotero: true, mendeley: false } })
    render(<ZoteroIntegrationCard />)
    openZoteroRow()

    fireEvent.click(screen.getByRole('button', { name: 'Unlink' }))
    fireEvent.click(screen.getByRole('button', { name: 'Unlink' }))

    await waitFor(() => {
      expect(
        screen.getByRole('link', { name: /Go to account settings/ })
      ).to.exist
    })
    expect(
      fetchMock.callHistory.calls('/auth/zotero/unlink', { method: 'POST' })
    ).to.have.length(1)
    expect(screen.queryByText('Connected')).to.be.null
  })
})
