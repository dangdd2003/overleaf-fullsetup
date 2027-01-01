import { expect } from 'chai'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import fetchMock from 'fetch-mock'
import { EditorContext } from '@/shared/context/editor-context'
import { SplitTestProvider } from '@/shared/context/split-test-context'
import GiteaSyncPanel from '../../../../frontend/js/features/gitea-sync/components/gitea-sync-panel'
import { GiteaSettingsWidget } from '../../../../frontend/js/features/gitea-sync/components/gitea-settings-widget'

function setMeta(enabled: boolean) {
  window.metaAttributesCache?.clear()
  document.head.innerHTML =
    '<meta name="ol-project_id" content="proj1">' +
    '<meta name="ol-csrfToken" content="csrf-token-123">' +
    (enabled ? '<meta name="ol-giteaSyncEnabled" data-type="boolean" content="">' : '')
}

describe('Gitea sync wrappers', function () {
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

  it('stays off by default: no markup and no request without the flag', function () {
    setMeta(false)
    fetchMock.get('/project/proj1/gitea/status', { linked: true })
    fetchMock.get('/auth/gitea/status', { linked: true })
    const { container } = render(
      <EditorContext.Provider value={{ isProjectOwner: true } as any}>
        <GiteaSyncPanel />
        <GiteaSettingsWidget />
      </EditorContext.Provider>
    )
    expect(container.firstChild).to.equal(null)
    expect(fetchMock.callHistory.called()).to.equal(false)
  })

  it('shows the Gitea panel for a linked project when the flag is on', async function () {
    setMeta(true)
    fetchMock.get('/project/proj1/gitea/status', {
      linked: true,
      repo: { owner: 'team', name: 'paper' },
      syncState: 'idle',
      incoming: 2,
      canSync: true,
    })
    fetchMock.get('/auth/gitea/status', { linked: true, username: 'dev' })
    render(
      <SplitTestProvider>
        <EditorContext.Provider value={{ isProjectOwner: true } as any}>
          <GiteaSyncPanel />
        </EditorContext.Provider>
      </SplitTestProvider>
    )
    fireEvent.click(await screen.findByRole('button', { name: /Sync with a Gitea repository\./ }))
    expect(await screen.findByText('team/paper')).to.exist
    expect(await screen.findByText('2 new commits in Gitea')).to.exist
  })
})

describe('Gitea settings', function () {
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

  it('shows the server and token form when gitea.com is not set up', async function () {
    window.metaAttributesCache?.clear()
    document.head.innerHTML =
      '<meta name="ol-csrfToken" content="csrf-token-123">' +
      '<meta name="ol-giteaSyncEnabled" data-type="boolean" content="">'
    fetchMock.get('/auth/gitea/status', { linked: false, oauthUnavailable: true })
    render(<GiteaSettingsWidget />)
    const link = screen.getByRole('button', { name: 'Link Gitea' }) as HTMLButtonElement
    await waitFor(() => expect(link.disabled).to.equal(false))
    fireEvent.click(link)
    expect(await screen.findByLabelText('Access token')).to.exist
    expect(screen.getByLabelText('Server address')).to.exist
  })

  it('signs in at gitea.com, or links an own server', async function () {
    window.metaAttributesCache?.clear()
    document.head.innerHTML = '<meta name="ol-giteaSyncEnabled" data-type="boolean" content="">'
    fetchMock.get('/auth/gitea/status', { linked: false })
    render(<GiteaSettingsWidget />)
    const link = await screen.findByRole('link', { name: 'Link Gitea' })
    expect(link.getAttribute('href')).to.equal('/auth/gitea/oauth')
    expect(screen.getByRole('button', { name: 'Use your own Gitea server' })).to.exist
  })
})
