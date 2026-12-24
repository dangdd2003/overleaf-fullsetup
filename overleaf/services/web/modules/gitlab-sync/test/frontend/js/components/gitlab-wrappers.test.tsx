import { expect } from 'chai'
import { render, screen, fireEvent } from '@testing-library/react'
import fetchMock from 'fetch-mock'
import { EditorContext } from '@/shared/context/editor-context'
import { SplitTestProvider } from '@/shared/context/split-test-context'
import GitLabSyncPanel from '../../../../frontend/js/features/gitlab-sync/components/gitlab-sync-panel'
import { GitLabSettingsWidget } from '../../../../frontend/js/features/gitlab-sync/components/gitlab-settings-widget'

function setMeta(enabled: boolean) {
  window.metaAttributesCache?.clear()
  document.head.innerHTML =
    '<meta name="ol-project_id" content="proj1">' +
    '<meta name="ol-csrfToken" content="csrf-token-123">' +
    (enabled ? '<meta name="ol-gitlabSyncEnabled" data-type="boolean" content="">' : '')
}

describe('GitLab sync wrappers', function () {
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
    fetchMock.get('/project/proj1/gitlab/status', { linked: true })
    fetchMock.get('/auth/gitlab/status', { linked: true })
    const { container } = render(
      <EditorContext.Provider value={{ isProjectOwner: true } as any}>
        <GitLabSyncPanel />
        <GitLabSettingsWidget />
      </EditorContext.Provider>
    )
    expect(container.firstChild).to.equal(null)
    expect(fetchMock.callHistory.called()).to.equal(false)
  })

  it('shows the GitLab panel for a linked project when the flag is on', async function () {
    setMeta(true)
    fetchMock.get('/project/proj1/gitlab/status', {
      linked: true,
      repo: { owner: 'team', name: 'paper' },
      syncState: 'idle',
      incoming: 2,
      canSync: true,
    })
    fetchMock.get('/auth/gitlab/status', { linked: true, username: 'dev' })
    render(
      <SplitTestProvider>
        <EditorContext.Provider value={{ isProjectOwner: true } as any}>
          <GitLabSyncPanel />
        </EditorContext.Provider>
      </SplitTestProvider>
    )
    fireEvent.click(await screen.findByRole('button', { name: /Sync with a GitLab repository\./ }))
    expect(await screen.findByText('team/paper')).to.exist
    expect(await screen.findByText('2 new commits in GitLab')).to.exist
  })
})
