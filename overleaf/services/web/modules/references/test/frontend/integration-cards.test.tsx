import { render as rtlRender, screen, fireEvent, waitFor } from '@testing-library/react'
import { expect } from 'chai'
import fetchMock from 'fetch-mock'
import type { ReactElement } from 'react'
import { SplitTestProvider } from '@/shared/context/split-test-context'
import ZoteroIntegrationCard from '../../frontend/js/entry/zotero-integration-card'
import MendeleyIntegrationCard from '../../frontend/js/entry/mendeley-integration-card'

const render = (ui: ReactElement) =>
  rtlRender(ui, { wrapper: SplitTestProvider })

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

  it('shows the linked state with an Unlink button when Zotero is linked', function () {
    exposed({ ...ACCESS, linked: { zotero: true, mendeley: false } })
    render(<ZoteroIntegrationCard />)

    openZoteroRow()

    screen.getByText('Your Zotero account is linked.')
    expect(screen.getByRole('button', { name: 'Unlink' })).to.exist
    expect(screen.queryByRole('link', { name: /Go to account settings/ })).to
      .be.null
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

    screen.getByText('Your Zotero account is linked.')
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
    expect(screen.queryByText('Your Zotero account is linked.')).to.be.null
  })
})
