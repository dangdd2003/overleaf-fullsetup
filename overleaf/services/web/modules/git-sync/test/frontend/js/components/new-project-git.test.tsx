import { expect } from 'chai'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import fetchMock from 'fetch-mock'
import NewProjectGitMenu from '@modules/git-sync/frontend/js/components/new-project-git-menu'
import NewProjectGitModalWrapper from '@modules/git-sync/frontend/js/components/new-project-git-modal-wrapper'
import { SplitTestProvider } from '@/shared/context/split-test-context'
import { formatRetryTime } from '@modules/git-sync/frontend/js/utils/git-sync-request'
import type { GitProviderUi } from '@modules/git-sync/frontend/js/types/git-sync-types'
import type { ReactElement } from 'react'

const provider: GitProviderUi = {
  id: 'gitlab',
  label: 'GitLab',
  linkUrl: '/auth/gitlab/oauth',
  enabled: () => true,
  Logo: () => null,
}

// The dropdown item may nest its label, so find the closest interactive element.
const menuItem = (label: string) =>
  screen.getByText(label).closest('button, a, [role]') as HTMLElement

// Dropdown items mark a locked state with disabled, aria-disabled or a class.
const isLocked = (el: HTMLElement) =>
  el.hasAttribute('disabled') ||
  el.getAttribute('aria-disabled') === 'true' ||
  el.classList.contains('disabled')

const wrap = (ui: ReactElement) => render(ui, { wrapper: SplitTestProvider })

const repo = (name: string, owner = 'octo', empty = false) => ({
  name,
  owner: { login: owner },
  private: true,
  default_branch: 'main',
  empty,
})

describe('NewProjectGitMenu', function () {
  let originalHead: string
  let originalCache: typeof window.metaAttributesCache
  beforeEach(function () {
    originalHead = document.head.innerHTML
    originalCache = new Map(window.metaAttributesCache)
    fetchMock.removeRoutes().clearHistory()
    window.metaAttributesCache?.clear()
    document.head.innerHTML = '<meta name="ol-csrfToken" content="csrf-token-123">'
  })
  afterEach(function () {
    document.head.innerHTML = originalHead
    window.metaAttributesCache = originalCache
    fetchMock.removeRoutes().clearHistory()
  })

  it('renders nothing when the provider is disabled', function () {
    const off = { ...provider, enabled: () => false }
    const { container } = wrap(<NewProjectGitMenu provider={off} onClick={() => {}} />)
    expect(container.firstChild).to.equal(null)
  })

  it('stays visible and disabled until the status is known', function () {
    fetchMock.get('/auth/gitlab/status', { linked: true })
    wrap(<NewProjectGitMenu provider={provider} onClick={() => {}} />)
    expect(isLocked(menuItem('GitLab'))).to.equal(true)
  })

  it('stays disabled when an admin turned the integration off', async function () {
    fetchMock.get('/auth/gitlab/status', { linked: true, turnedOff: true })
    wrap(<NewProjectGitMenu provider={provider} onClick={() => {}} />)
    await waitFor(() =>
      expect(fetchMock.callHistory.called('/auth/gitlab/status')).to.equal(true)
    )
    expect(isLocked(menuItem('GitLab'))).to.equal(true)
  })

  it('enables the item and calls onClick when linked', async function () {
    fetchMock.get('/auth/gitlab/status', { linked: true })
    let clicked = false
    wrap(<NewProjectGitMenu provider={provider} onClick={() => (clicked = true)} />)
    await waitFor(() => expect(isLocked(menuItem('GitLab'))).to.equal(false))
    fireEvent.click(menuItem('GitLab'))
    expect(clicked).to.equal(true)
  })
})

describe('NewProjectGitModalWrapper', function () {
  let originalHead: string
  let originalCache: typeof window.metaAttributesCache
  beforeEach(function () {
    originalHead = document.head.innerHTML
    originalCache = new Map(window.metaAttributesCache)
    fetchMock.removeRoutes().clearHistory()
    window.metaAttributesCache?.clear()
    document.head.innerHTML = '<meta name="ol-csrfToken" content="csrf-token-123">'
  })
  afterEach(function () {
    document.head.innerHTML = originalHead
    window.metaAttributesCache = originalCache
    fetchMock.removeRoutes().clearHistory()
  })

  it('renders nothing when the provider is disabled', function () {
    const off = { ...provider, enabled: () => false }
    const { container } = wrap(<NewProjectGitModalWrapper provider={off} onHide={() => {}} />)
    expect(container.firstChild).to.equal(null)
    expect(fetchMock.callHistory.called()).to.equal(false)
  })

  it('lists repositories from the server search', async function () {
    fetchMock.get('/auth/gitlab/repos?search=&page=1', { repos: [repo('paper')], hasMore: false })
    wrap(<NewProjectGitModalWrapper provider={provider} onHide={() => {}} />)
    expect(await screen.findByRole('button', { name: 'Import octo/paper' })).to.exist
  })

  it('continues from the page after the server scan', async function () {
    fetchMock.get('/auth/gitlab/repos?search=&page=1', { repos: [], hasMore: true, nextPage: 11 })
    fetchMock.get('/auth/gitlab/repos?search=&page=11', { repos: [repo('paper')], hasMore: false })
    wrap(<NewProjectGitModalWrapper provider={provider} onHide={() => {}} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Load more' }))
    expect(await screen.findByRole('button', { name: 'Import octo/paper' })).to.exist
  })

  it('distinguishes a failed load from an empty result', async function () {
    fetchMock.get('/auth/gitlab/repos?search=&page=1', { status: 500, body: { message: 'boom' } })
    wrap(<NewProjectGitModalWrapper provider={provider} onHide={() => {}} />)
    expect(await screen.findByText('Could not load repositories. Try again.')).to.exist
    expect(screen.queryByText('No repositories found.')).to.equal(null)
  })

  it('shows the empty message when there are no repositories', async function () {
    fetchMock.get('/auth/gitlab/repos?search=&page=1', { repos: [], hasMore: false })
    wrap(<NewProjectGitModalWrapper provider={provider} onHide={() => {}} />)
    expect(await screen.findByText('No repositories found.')).to.exist
  })

  it('searches after a debounce and sends the query', async function () {
    fetchMock.get('/auth/gitlab/repos?search=&page=1', { repos: [], hasMore: false })
    fetchMock.get('/auth/gitlab/repos?search=pap&page=1', { repos: [], hasMore: false })
    wrap(<NewProjectGitModalWrapper provider={provider} onHide={() => {}} />)
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'pap' } })
    await waitFor(() => expect(fetchMock.callHistory.called('/auth/gitlab/repos?search=pap&page=1')).to.equal(true))
  })

  it('preselects the default branch and imports the selected repository', async function () {
    fetchMock.get('/auth/gitlab/repos?search=&page=1', { repos: [repo('paper')], hasMore: false })
    fetchMock.get('/auth/gitlab/branches?owner=octo&name=paper&page=1', { branches: ['dev', 'main'], hasMore: false })
    fetchMock.post('/auth/gitlab/import', { projectId: 'new1' })
    wrap(<NewProjectGitModalWrapper provider={provider} onHide={() => {}} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Import octo/paper' }))
    const branch = (await screen.findByLabelText('Branch')) as HTMLSelectElement
    expect(branch.value).to.equal('main')
    const importButton = (await screen.findByRole('button', { name: 'Import' })) as HTMLButtonElement
    await waitFor(() => expect(importButton.disabled).to.equal(false))
    fireEvent.click(importButton)
    await waitFor(() => expect(fetchMock.callHistory.called('/auth/gitlab/import')).to.equal(true))
    const call = fetchMock.callHistory.lastCall('/auth/gitlab/import')!
    expect(JSON.parse(call.options.body as string)).to.deep.equal({
      repoOwner: 'octo',
      repoName: 'paper',
      branch: 'main',
      projectName: 'paper',
    })
  })

  const options = () =>
    Array.from((screen.getByLabelText('Branch') as HTMLSelectElement).options, o => o.value)
  const open = async (name: string) =>
    fireEvent.click(await screen.findByRole('button', { name: `Import octo/${name}` }))
  const branchesUrl = (name: string, page = 1) =>
    `/auth/gitlab/branches?owner=octo&name=${name}&page=${page}`

  it('keeps a default branch from a later page selected and lists it once', async function () {
    fetchMock.get('/auth/gitlab/repos?search=&page=1', { repos: [repo('paper')], hasMore: false })
    fetchMock.get(branchesUrl('paper'), { branches: ['alpha', 'beta'], hasMore: true })
    fetchMock.get(branchesUrl('paper', 2), { branches: ['main', 'zeta'], hasMore: false })
    wrap(<NewProjectGitModalWrapper provider={provider} onHide={() => {}} />)
    await open('paper')
    await screen.findByRole('option', { name: 'alpha' })
    const select = screen.getByLabelText('Branch') as HTMLSelectElement
    expect(select.value).to.equal('main')
    fireEvent.click(screen.getByRole('button', { name: 'Load more' }))
    await screen.findByRole('option', { name: 'zeta' })
    expect(options()).to.deep.equal(['main', 'alpha', 'beta', 'zeta'])
    expect(select.value).to.equal('main')
  })

  it('falls back to the first branch when the full list lacks the default', async function () {
    fetchMock.get('/auth/gitlab/repos?search=&page=1', { repos: [repo('paper')], hasMore: false })
    fetchMock.get(branchesUrl('paper'), { branches: ['alpha'], hasMore: false })
    wrap(<NewProjectGitModalWrapper provider={provider} onHide={() => {}} />)
    await open('paper')
    await screen.findByRole('option', { name: 'alpha' })
    expect(options()).to.deep.equal(['alpha'])
    expect((screen.getByLabelText('Branch') as HTMLSelectElement).value).to.equal('alpha')
  })

  // A response the test releases when it wants to
  const held = (body: object) => {
    let release = () => {}
    const response = new Promise(resolve => {
      release = () => resolve(body)
    })
    return { response, release: () => release() }
  }
  const settle = () => new Promise(resolve => window.setTimeout(resolve, 20))

  for (const page of [1, 2]) {
    it(`ignores a late page ${page} of branches of an earlier repository`, async function () {
      fetchMock.get('/auth/gitlab/repos?search=&page=1', { repos: [repo('a'), repo('b')], hasMore: false })
      const late = held({ branches: ['old'], hasMore: false })
      if (page === 2) fetchMock.get(branchesUrl('a'), { branches: ['main'], hasMore: true })
      fetchMock.get(branchesUrl('a', page), late.response)
      fetchMock.get(branchesUrl('b'), { branches: ['main'], hasMore: false })
      wrap(<NewProjectGitModalWrapper provider={provider} onHide={() => {}} />)
      await open('a')
      if (page === 2) fireEvent.click(await screen.findByRole('button', { name: 'Load more' }))
      fireEvent.click(screen.getByRole('button', { name: 'Back' }))
      await open('b')
      await screen.findByRole('option', { name: 'main' })
      late.release()
      await settle()
      expect(options()).to.deep.equal(['main'])
      expect((screen.getByLabelText('Branch') as HTMLSelectElement).value).to.equal('main')
    })
  }

  it('marks a repository without branches as empty and does not import it', async function () {
    fetchMock.get('/auth/gitlab/repos?search=&page=1', { repos: [repo('blank')], hasMore: false })
    fetchMock.get('/auth/gitlab/branches?owner=octo&name=blank&page=1', { branches: [], hasMore: false })
    wrap(<NewProjectGitModalWrapper provider={provider} onHide={() => {}} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Import octo/blank' }))
    expect(await screen.findByText(/\(empty\)/)).to.exist
    const importButton = (await screen.findByRole('button', { name: 'Import' })) as HTMLButtonElement
    expect(importButton.disabled).to.equal(true)
  })

  it('goes back from a repository to the list', async function () {
    fetchMock.get('/auth/gitlab/repos?search=&page=1', { repos: [repo('paper'), repo('thesis')], hasMore: false })
    fetchMock.get('/auth/gitlab/branches?owner=octo&name=paper&page=1', { branches: ['main'], hasMore: false })
    wrap(<NewProjectGitModalWrapper provider={provider} onHide={() => {}} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Import octo/paper' }))
    expect(await screen.findByLabelText('Branch')).to.exist
    expect(screen.queryByRole('button', { name: 'Import octo/thesis' })).to.equal(null)
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    expect(screen.getByRole('button', { name: 'Import octo/thesis' })).to.exist
    expect(screen.queryByLabelText('Branch')).to.equal(null)
  })

  it('lists the files an import left out before opening the project', async function () {
    fetchMock.get('/auth/gitlab/repos?search=&page=1', { repos: [repo('paper')], hasMore: false })
    fetchMock.get('/auth/gitlab/branches?owner=octo&name=paper&page=1', { branches: ['main'], hasMore: false })
    fetchMock.post('/auth/gitlab/import', {
      projectId: 'new1',
      warnings: [{ path: 'huge.zip', code: 'gitlab_large_files_error' }],
    })
    wrap(<NewProjectGitModalWrapper provider={provider} onHide={() => {}} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Import octo/paper' }))
    const importButton = (await screen.findByRole('button', { name: 'Import' })) as HTMLButtonElement
    await waitFor(() => expect(importButton.disabled).to.equal(false))
    fireEvent.click(importButton)
    expect(await screen.findByText('huge.zip')).to.exist
    expect(screen.getByRole('button', { name: 'Open Project' })).to.exist
  })

  it('asks the user to link the account when the search needs reconnecting', async function () {
    fetchMock.get('/auth/gitlab/repos?search=&page=1', {
      status: 401,
      body: { code: 'reconnect_required', message: 'relink' },
    })
    wrap(<NewProjectGitModalWrapper provider={provider} onHide={() => {}} />)
    expect(await screen.findByText('Link your GitLab account to choose a repository.')).to.exist
    expect(screen.queryByRole('button', { name: /^Import/ })).to.equal(null)
    const settings = screen.getByRole('link', { name: 'Open account settings' })
    expect(settings.getAttribute('href')).to.equal('/user/settings#project-sync')
  })

  it('explains a rate limit with the local retry time', async function () {
    const retryAt = '2026-12-17T15:30:00.000Z'
    fetchMock.get('/auth/gitlab/repos?search=&page=1', { repos: [repo('paper')], hasMore: false })
    fetchMock.get('/auth/gitlab/branches?owner=octo&name=paper&page=1', { branches: ['main'], hasMore: false })
    fetchMock.post('/auth/gitlab/import', {
      status: 429,
      body: { code: 'rate_limited', message: 'slow', retryAt },
    })
    wrap(<NewProjectGitModalWrapper provider={provider} onHide={() => {}} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Import octo/paper' }))
    const importButton = (await screen.findByRole('button', { name: 'Import' })) as HTMLButtonElement
    await waitFor(() => expect(importButton.disabled).to.equal(false))
    fireEvent.click(importButton)
    const time = formatRetryTime(retryAt)
    expect(await screen.findByText(`GitLab rate limit reached. Try again at ${time}.`)).to.exist
  })
})
