import { expect } from 'chai'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import fetchMock from 'fetch-mock'
import GitSyncPanel from '@modules/git-sync/frontend/js/components/git-sync-panel'
import { formatRetryTime } from '@modules/git-sync/frontend/js/utils/git-sync-request'
import { EditorContext } from '@/shared/context/editor-context'
import { SplitTestProvider } from '@/shared/context/split-test-context'
import type { GitProviderUi } from '@modules/git-sync/frontend/js/types/git-sync-types'

const provider: GitProviderUi = {
  id: 'github',
  label: 'GitHub',
  linkUrl: '/auth/github/oauth',
  enabled: () => true,
  Logo: () => null,
}

const PROJECT = '/project/proj1/github'

// The integration row, which opens the sync modal
const ROW = /Sync with a GitHub repository\./

function setMeta() {
  window.metaAttributesCache?.clear()
  document.head.innerHTML =
    '<meta name="ol-project_id" content="proj1">' +
    '<meta name="ol-csrfToken" content="csrf-token-123">'
}

function renderPanel({ isProjectOwner = true, p = provider } = {}) {
  return render(
    <SplitTestProvider>
      <EditorContext.Provider value={{ isProjectOwner } as any}>
        <GitSyncPanel provider={p} />
      </EditorContext.Provider>
    </SplitTestProvider>
  )
}

async function openModal() {
  fireEvent.click(await screen.findByRole('button', { name: ROW }))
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

const linkedStatus = {
  linked: true,
  repo: { owner: 'octo', name: 'paper' },
  branch: 'main',
  syncState: 'idle',
  incoming: 0,
  canSync: true,
}

function mockStatus(project: object, account: object = { linked: true, username: 'octo' }) {
  fetchMock.get(`${PROJECT}/status`, project)
  fetchMock.get('/auth/github/status', account)
}

describe('GitSyncPanel', function () {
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

  it('renders nothing and makes no request when the provider is disabled', function () {
    mockStatus(linkedStatus)
    const off = { ...provider, enabled: () => false }
    const { container } = renderPanel({ p: off })
    expect(container.firstChild).to.equal(null)
    expect(fetchMock.callHistory.called(`${PROJECT}/status`)).to.equal(false)
  })

  it('shows the card and a loading line before the status arrives', async function () {
    let answer!: (status: object) => void
    fetchMock.get(`${PROJECT}/status`, new Promise<object>(resolve => { answer = resolve }))
    fetchMock.get('/auth/github/status', { linked: true, username: 'octo' })
    renderPanel()
    fireEvent.click(screen.getByRole('button', { name: ROW }))
    expect(await screen.findByText('Loading sync status...')).to.exist
    expect(screen.queryByRole('link', { name: /Go to account settings/ })).to.equal(null)
    answer(linkedStatus)
    expect(await screen.findByRole('button', { name: 'Sync' })).to.exist
    expect(screen.queryByText('Loading sync status...')).to.equal(null)
  })

  for (const id of ['github', 'gitlab', 'gitea'] as const) {
    it(`never shows the ${id} card when the page says an admin turned it off`, function () {
      setSwitches({ [`${id}Sync`]: false })
      const { container } = renderPanel({ p: { ...provider, id } })
      expect(container.firstChild).to.equal(null)
      expect(fetchMock.callHistory.calls()).to.have.length(0)
    })
  }

  it('renders nothing when the account turned the integration off', async function () {
    mockStatus(linkedStatus, { linked: true, username: 'octo', turnedOff: true })
    renderPanel()
    await waitFor(() =>
      expect(fetchMock.callHistory.called('/auth/github/status')).to.equal(true)
    )
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(screen.queryByRole('button', { name: ROW })).to.equal(null)
  })

  it('offers repository creation in the modal when the account is linked and the project is not', async function () {
    mockStatus({ linked: false })
    fetchMock.get('/auth/github/orgs', { username: 'octo', orgs: [{ login: 'acme' }] })
    renderPanel()
    await openModal()
    expect(await screen.findByRole('option', { name: 'acme' })).to.exist
    expect((screen.getByLabelText('Private') as HTMLInputElement).checked).to.equal(true)
  })

  it('lists the account itself once when the orgs include it', async function () {
    mockStatus({ linked: false })
    fetchMock.get('/auth/github/orgs', {
      username: 'octo',
      orgs: [{ login: 'octo' }, { login: 'acme' }],
    })
    renderPanel()
    await openModal()
    await screen.findByRole('option', { name: 'acme' })
    expect(screen.getAllByRole('option', { name: 'octo' })).to.have.length(1)
  })

  it('posts the new repository with the CSRF token', async function () {
    mockStatus({ linked: false })
    fetchMock.get('/auth/github/orgs', { username: 'octo', orgs: [] })
    fetchMock.post(`${PROJECT}/create-repo`, { linked: true })
    renderPanel()
    await openModal()
    fireEvent.change(await screen.findByLabelText('Repository Name'), { target: { value: 'paper' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create repository' }))
    await waitFor(() =>
      expect(fetchMock.callHistory.called(`${PROJECT}/create-repo`)).to.equal(true)
    )
    const call = fetchMock.callHistory.lastCall(`${PROJECT}/create-repo`)!
    expect(new Headers(call.options.headers as HeadersInit).get('X-Csrf-Token')).to.equal('csrf-token-123')
    expect(JSON.parse(call.options.body as string)).to.deep.equal({
      name: 'paper',
      owner: 'octo',
      isPrivate: true,
    })
  })

  it('asks the user to link the account in the modal when it is not linked', async function () {
    mockStatus({ linked: false }, { linked: false })
    renderPanel()
    await openModal()
    const link = await screen.findByRole('link', { name: /Go to account settings/ })
    expect(link.getAttribute('href')).to.equal('/user/settings#project-sync')
    expect(screen.queryByRole('button', { name: 'Create repository' })).to.equal(null)
  })

  it('tells a collaborator on an unlinked project that only the owner can set it up', async function () {
    mockStatus({ linked: false })
    renderPanel({ isProjectOwner: false })
    await openModal()
    expect(
      await screen.findByText('Only the project owner can set up GitHub for this project.')
    ).to.exist
    expect(screen.queryByRole('button', { name: 'Create repository' })).to.equal(null)
    expect(screen.queryByRole('link', { name: /Go to account settings/ })).to.equal(null)
  })

  it('keeps sync controls visible but disabled when the project cannot sync', async function () {
    mockStatus({ ...linkedStatus, canSync: false })
    renderPanel()
    await openModal()
    const sync = (await screen.findByRole('button', { name: 'Sync' })) as HTMLButtonElement
    expect(sync.disabled).to.equal(true)
    expect((screen.getByRole('button', { name: 'Unlink' }) as HTMLButtonElement).disabled).to.equal(false)
  })

  it('disables sync for collaborators and hides unlink', async function () {
    mockStatus(linkedStatus)
    renderPanel({ isProjectOwner: false })
    await openModal()
    const sync = (await screen.findByRole('button', { name: 'Sync' })) as HTMLButtonElement
    expect(sync.disabled).to.equal(true)
    expect(screen.queryByRole('button', { name: 'Unlink' })).to.equal(null)
  })

  it('shows a reconnect link in the modal when the link needs renewing', async function () {
    mockStatus({ ...linkedStatus, canSync: false, reconnectRequired: true })
    renderPanel()
    await openModal()
    const reconnect = await screen.findByRole('link', { name: 'Reconnect GitHub' })
    expect(reconnect.getAttribute('href')).to.equal('/auth/github/oauth')
  })

  it('reconnects an own server in the account settings, not through OAuth', async function () {
    mockStatus(
      { ...linkedStatus, canSync: false, reconnectRequired: true },
      { linked: true, username: 'octo', serverUrl: 'https://git.example.org' }
    )
    renderPanel()
    await openModal()
    const reconnect = await screen.findByRole('link', { name: 'Reconnect GitHub' })
    expect(reconnect.getAttribute('href')).to.equal('/user/settings#project-sync')
  })

  it('explains a changed server', async function () {
    mockStatus({ ...linkedStatus, canSync: false, serverChanged: true })
    renderPanel()
    await openModal()
    expect(
      await screen.findByText('This project was linked to another GitHub server. Unlink it, then link it again.')
    ).to.exist
    expect(
      (screen.getByRole('button', { name: 'Sync' }) as HTMLButtonElement).disabled
    ).to.equal(true)
  })

  it('names the conflict branch after a sync that conflicts', async function () {
    mockStatus(linkedStatus)
    fetchMock.post(`${PROJECT}/sync`, { code: 'conflict', branchName: 'overleaf-sync-2' })
    renderPanel()
    await openModal()
    fireEvent.click(await screen.findByRole('button', { name: 'Sync' }))
    expect(
      await screen.findByText('Changes conflict. They were pushed to overleaf-sync-2 for a manual merge.')
    ).to.exist
    expect(screen.queryByText('Project synced with GitHub.')).to.equal(null)
  })

  it('shows the local retry time for a rate limit error', async function () {
    const retryAt = '2026-12-17T15:30:00.000Z'
    mockStatus(linkedStatus)
    fetchMock.post(`${PROJECT}/sync`, {
      status: 429,
      body: { code: 'rate_limited', message: 'slow down', retryAt },
    })
    renderPanel()
    await openModal()
    fireEvent.click(await screen.findByRole('button', { name: 'Sync' }))
    const expected = formatRetryTime(retryAt)
    expect(await screen.findByText(`GitHub rate limit reached. Try again at ${expected}.`)).to.exist
  })

  it('shows the busy message when a sync is already running', async function () {
    mockStatus(linkedStatus)
    fetchMock.post(`${PROJECT}/sync`, { status: 409, body: { code: 'busy', message: 'busy' } })
    renderPanel()
    await openModal()
    fireEvent.click(await screen.findByRole('button', { name: 'Sync' }))
    expect(await screen.findByText('A sync is already running. Try again in a moment.')).to.exist
  })

  it('offers continue merge while in conflict', async function () {
    mockStatus({ ...linkedStatus, syncState: 'conflict', conflictBranch: 'overleaf-sync-1' })
    renderPanel()
    await openModal()
    expect(await screen.findByRole('button', { name: 'I have manually merged. Continue' })).to.exist
    expect(screen.queryByRole('button', { name: 'Sync' })).to.equal(null)
  })

  it('links the merge request of a conflict', async function () {
    const mergeRequestUrl = 'https://git.example.org/octo/paper/pulls/3'
    mockStatus({ ...linkedStatus, syncState: 'conflict', conflictBranch: 'overleaf-sync-1', mergeRequestUrl })
    renderPanel({ p: { ...provider, mergeRequestName: 'pull' } })
    await openModal()
    const link = await screen.findByRole('link', { name: 'Open the pull request' })
    expect(link.getAttribute('href')).to.equal(mergeRequestUrl)
  })

  it('lists the files a sync left out', async function () {
    mockStatus(linkedStatus)
    fetchMock.post(`${PROJECT}/sync`, {
      code: 'ok',
      warnings: [
        { path: 'link.tex', code: 'github_symlink_error' },
        { path: 'main.tex', code: 'edited_during_sync' },
      ],
    })
    renderPanel()
    await openModal()
    fireEvent.click(await screen.findByRole('button', { name: 'Sync' }))
    const skipped = await screen.findByText('We are unable to sync the following files:')
    expect(skipped.textContent).to.contain('link.tex')
    expect(skipped.textContent).not.to.contain('main.tex')
    const edited = screen.getByText(/^These files were edited during the sync/)
    expect(edited.textContent).to.contain('main.tex')
    expect(screen.getByText('Project synced with GitHub.')).to.exist
  })

  it('says when the project has changes that were not pushed', async function () {
    mockStatus({ ...linkedStatus, outgoing: true })
    renderPanel()
    await openModal()
    expect(
      await screen.findByText('This project has changes that are not in GitHub yet.')
    ).to.exist
  })

  it('shows why the last sync failed', async function () {
    mockStatus({
      ...linkedStatus,
      syncState: 'error',
      lastError: { code: 'error', message: 'remote rejected the push' },
    })
    renderPanel()
    await openModal()
    expect(
      await screen.findByText('The last sync failed: remote rejected the push')
    ).to.exist
  })

  for (const [code, text] of [
    ['error', 'Sorry, something went wrong'],
    ['ENOSPC', 'Sorry, something went wrong'],
    ['connection_failed', 'Could not reach the GitHub server. Check the address, or try again later.'],
  ]) {
    it(`shows a text for a last error of ${code} that has no message`, async function () {
      mockStatus({ ...linkedStatus, syncState: 'error', lastError: { code } })
      renderPanel()
      await openModal()
      expect(await screen.findByText(`The last sync failed: ${text}`)).to.exist
    })
  }

  it('says when the remote history was rewritten', async function () {
    mockStatus(linkedStatus)
    fetchMock.post(`${PROJECT}/sync`, { code: 'ok', warnings: [], historyRewritten: true })
    renderPanel()
    await openModal()
    fireEvent.click(await screen.findByRole('button', { name: 'Sync' }))
    expect(
      await screen.findByText('The history of main was rewritten in GitHub. Your changes were merged onto the new version.')
    ).to.exist
  })

  describe('continuing after a conflict', function () {
    async function continueMerge(result: object) {
      mockStatus({ ...linkedStatus, syncState: 'conflict', conflictBranch: 'overleaf-sync-1' })
      fetchMock.post(`${PROJECT}/continue-merge`, result)
      renderPanel()
      await openModal()
      fireEvent.click(
        await screen.findByRole('button', { name: 'I have manually merged. Continue' })
      )
    }

    it('asks for the merge when the branch is not merged yet', async function () {
      await continueMerge({ code: 'notMerged', branchName: 'overleaf-sync-1' })
      expect(
        await screen.findByText('overleaf-sync-1 is not merged into main yet. Merge it in GitHub, then continue.')
      ).to.exist
      expect(screen.queryByText('Merge continued.')).to.equal(null)
    })

    it('names the branch that still holds the earlier changes', async function () {
      await continueMerge({ code: 'ok', warnings: [], keptBranch: 'overleaf-sync-1' })
      expect(
        await screen.findByText('Merge continued. Your earlier changes are still on overleaf-sync-1.')
      ).to.exist
    })

    it('reports a new conflict', async function () {
      await continueMerge({ code: 'conflict', branchName: 'overleaf-sync-2' })
      expect(
        await screen.findByText('Changes conflict. They were pushed to overleaf-sync-2 for a manual merge.')
      ).to.exist
      expect(screen.queryByText('Merge continued.')).to.equal(null)
    })
  })

  it('syncs with the commit message', async function () {
    mockStatus(linkedStatus)
    fetchMock.post(`${PROJECT}/sync`, { ok: true })
    renderPanel()
    await openModal()
    fireEvent.change(await screen.findByLabelText('Commit message (Optional)'), { target: { value: 'fix typo' } })
    fireEvent.click(screen.getByRole('button', { name: 'Sync' }))
    await waitFor(() => expect(fetchMock.callHistory.called(`${PROJECT}/sync`)).to.equal(true))
    const call = fetchMock.callHistory.lastCall(`${PROJECT}/sync`)!
    expect(JSON.parse(call.options.body as string)).to.deep.equal({ message: 'fix typo' })
  })

  it('confirms in the modal before unlinking', async function () {
    mockStatus(linkedStatus)
    fetchMock.post(`${PROJECT}/unlink`, { ok: true })
    renderPanel()
    await openModal()
    fireEvent.click(await screen.findByRole('button', { name: 'Unlink' }))
    expect(
      await screen.findByText('This project will stop syncing with the repository. Your files and the repository stay as they are.')
    ).to.exist
    expect(fetchMock.callHistory.called(`${PROJECT}/unlink`)).to.equal(false)
    fireEvent.click(screen.getByRole('button', { name: 'Unlink' }))
    await waitFor(() => expect(fetchMock.callHistory.called(`${PROJECT}/unlink`)).to.equal(true))
  })
})
