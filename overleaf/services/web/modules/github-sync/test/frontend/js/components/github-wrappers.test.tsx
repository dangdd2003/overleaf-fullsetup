import { expect } from 'chai'
import { render, screen, waitFor, fireEvent } from '@testing-library/react'
import fetchMock from 'fetch-mock'
import { EditorContext } from '@/shared/context/editor-context'
import { SplitTestProvider } from '@/shared/context/split-test-context'
import GithubSyncPanel from '../../../../frontend/js/features/github-sync/components/github-sync-panel'
import { GithubSettingsWidget } from '../../../../frontend/js/features/github-sync/components/github-settings-widget'
import NewProjectGithubMenu from '../../../../frontend/js/features/github-sync/components/new-project-github-menu'

function setMeta(enabled: boolean) {
  window.metaAttributesCache?.clear()
  document.head.innerHTML =
    '<meta name="ol-project_id" content="proj1">' +
    '<meta name="ol-csrfToken" content="csrf-token-123">' +
    (enabled ? '<meta name="ol-githubSyncEnabled" data-type="boolean" content="">' : '')
}

describe('GitHub sync wrappers', function () {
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

  it('renders nothing and makes no request when the GitHub flag is off', function () {
    setMeta(false)
    fetchMock.get('/project/proj1/github/status', { linked: true })
    fetchMock.get('/auth/github/status', { linked: true })
    const { container } = render(
      <EditorContext.Provider value={{ isProjectOwner: true } as any}>
        <GithubSyncPanel />
        <GithubSettingsWidget />
      </EditorContext.Provider>
    )
    expect(container.firstChild).to.equal(null)
    expect(fetchMock.callHistory.called()).to.equal(false)
  })

  it('shows GitHub sync controls for a linked project', async function () {
    setMeta(true)
    fetchMock.get('/project/proj1/github/status', {
      linked: true,
      repo: { owner: 'octo', name: 'paper' },
      branch: 'main',
      syncState: 'idle',
      incoming: 0,
      canSync: true,
    })
    fetchMock.get('/auth/github/status', { linked: true, username: 'octo' })
    render(
      <SplitTestProvider>
        <EditorContext.Provider value={{ isProjectOwner: true } as any}>
          <GithubSyncPanel />
        </EditorContext.Provider>
      </SplitTestProvider>
    )
    fireEvent.click(await screen.findByRole('button', { name: /Sync with a GitHub repository\./ }))
    expect(await screen.findByText('octo/paper (main)')).to.exist
    expect(screen.getByRole('button', { name: 'Pull changes from GitHub' })).to.exist
  })

  it('offers GitHub account linking through the OAuth route', async function () {
    setMeta(true)
    fetchMock.get('/auth/github/status', { linked: false })
    render(<GithubSettingsWidget />)
    await waitFor(() => expect(screen.getByText('Link to your GitHub account').closest('a')?.getAttribute('href')).to.equal('/auth/github/oauth'))
  })

  it('lists GitHub in the new project menu', async function () {
    setMeta(true)
    fetchMock.get('/auth/github/status', { linked: true })
    render(<NewProjectGithubMenu onClick={() => {}} />, { wrapper: SplitTestProvider })
    expect(await screen.findByText('GitHub')).to.exist
  })
})
