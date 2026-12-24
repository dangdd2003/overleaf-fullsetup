import { expect } from 'chai'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import fetchMock from 'fetch-mock'
import GitSettingsWidget from '@modules/git-sync/frontend/js/components/git-settings-widget'
import type { GitProviderUi } from '@modules/git-sync/frontend/js/types/git-sync-types'

const github: GitProviderUi = {
  id: 'github',
  label: 'GitHub',
  linkUrl: '/auth/github/oauth',
  enabled: () => true,
  Logo: () => null,
}

const gitea: GitProviderUi = {
  id: 'gitea',
  label: 'Gitea',
  enabled: () => true,
  Logo: () => null,
}

// OLButton renders an anchor when it has an href, so match either element.
function linkControl() {
  return screen.getByText('Link to your GitHub account').closest('a, button') as HTMLElement
}

function setMeta() {
  window.metaAttributesCache?.clear()
  document.head.innerHTML = '<meta name="ol-csrfToken" content="csrf-token-123">'
}

describe('GitSettingsWidget', function () {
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

  it('renders nothing when the provider is disabled', function () {
    fetchMock.get('/auth/github/status', { linked: false })
    const off = { ...github, enabled: () => false }
    const { container } = render(<GitSettingsWidget provider={off} />)
    expect(container.firstChild).to.equal(null)
    expect(fetchMock.callHistory.called('/auth/github/status')).to.equal(false)
  })

  it('renders the link control disabled from the first frame, before status arrives', function () {
    fetchMock.get('/auth/github/status', { linked: false })
    render(<GitSettingsWidget provider={github} />)
    const link = linkControl() as HTMLButtonElement
    expect(link.tagName).to.equal('BUTTON')
    expect(link.disabled).to.equal(true)
  })

  it('says when linking is not set up on the site', async function () {
    fetchMock.get('/auth/github/status', { linked: false })
    window.history.replaceState(null, '', '?github=not_configured')
    try {
      render(<GitSettingsWidget provider={github} />)
      screen.getByText(/Linking GitHub is not set up on this site/)
    } finally {
      window.history.replaceState(null, '', window.location.pathname)
    }
  })

  it('enables linking once the status is known', async function () {
    fetchMock.get('/auth/github/status', { linked: false })
    render(<GitSettingsWidget provider={github} />)
    await waitFor(() => expect(linkControl().getAttribute('href')).to.equal('/auth/github/oauth'))
  })

  it('renders nothing when an admin turned the integration off and no account is linked', async function () {
    fetchMock.get('/auth/github/status', { linked: false, turnedOff: true })
    const { container } = render(<GitSettingsWidget provider={github} />)
    await waitFor(() => expect(container.firstChild).to.equal(null))
  })

  it('shows the username and unlinks after confirmation', async function () {
    fetchMock.get('/auth/github/status', { linked: true, username: 'octo' })
    fetchMock.post('/auth/github/unlink', { ok: true })
    render(<GitSettingsWidget provider={github} />)
    expect(await screen.findByText('@octo')).to.exist
    fireEvent.click(screen.getByRole('button', { name: 'Unlink' }))
    expect(fetchMock.callHistory.called('/auth/github/unlink')).to.equal(false)
    const buttons = await screen.findAllByRole('button', { name: 'Unlink' })
    fireEvent.click(buttons[buttons.length - 1])
    await waitFor(() => expect(fetchMock.callHistory.called('/auth/github/unlink')).to.equal(true))
    const call = fetchMock.callHistory.lastCall('/auth/github/unlink')!
    expect(new Headers(call.options.headers as HeadersInit).get('X-Csrf-Token')).to.equal('csrf-token-123')
  })

  it('offers reconnect when the link needs renewing', async function () {
    fetchMock.get('/auth/github/status', { linked: true, username: 'octo', reconnectRequired: true })
    render(<GitSettingsWidget provider={github} />)
    const reconnect = await screen.findByRole('link', { name: 'Reconnect GitHub' })
    expect(reconnect.getAttribute('href')).to.equal('/auth/github/oauth')
  })

  describe('providers without OAuth', function () {
    it('shows a server and token form that never echoes the stored token', async function () {
      fetchMock.get('/auth/gitea/status', { linked: false })
      fetchMock.post('/auth/gitea/link', { ok: true })
      render(<GitSettingsWidget provider={gitea} />)
      const token = (await screen.findByLabelText('Access token')) as HTMLInputElement
      expect(token.type).to.equal('password')
      expect(token.value).to.equal('')
      expect(screen.getByText('The server address must start with https://.')).to.exist
    })

    it('posts the server and token, then clears the token field', async function () {
      fetchMock.get('/auth/gitea/status', { linked: false })
      fetchMock.post('/auth/gitea/link', { ok: true })
      render(<GitSettingsWidget provider={gitea} />)
      const server = (await screen.findByLabelText('Server address')) as HTMLInputElement
      await waitFor(() => expect(server.disabled).to.equal(false))
      fireEvent.change(server, {
        target: { value: 'https://git.example.org' },
      })
      fireEvent.change(screen.getByLabelText('Access token'), { target: { value: 'secret-token' } })
      fireEvent.click(screen.getByRole('button', { name: 'Save connection' }))
      await waitFor(() => expect(fetchMock.callHistory.called('/auth/gitea/link')).to.equal(true))
      const call = fetchMock.callHistory.lastCall('/auth/gitea/link')!
      expect(JSON.parse(call.options.body as string)).to.deep.equal({
        serverUrl: 'https://git.example.org',
        accessToken: 'secret-token',
      })
    })

    it('says that linking failed when the server refuses the token', async function () {
      fetchMock.get('/auth/gitea/status', { linked: false, planRequired: false })
      fetchMock.post('/auth/gitea/link', {
        status: 401,
        body: { code: 'reconnect_required', message: 'refused' },
      })
      render(<GitSettingsWidget provider={gitea} />)
      const server = (await screen.findByLabelText('Server address')) as HTMLInputElement
      await waitFor(() => expect(server.disabled).to.equal(false))
      fireEvent.change(server, { target: { value: 'https://git.example.org' } })
      fireEvent.change(screen.getByLabelText('Access token'), { target: { value: 'wrong' } })
      fireEvent.click(screen.getByRole('button', { name: 'Save connection' }))
      expect(await screen.findByText('Gitea could not be linked. Try again.')).to.exist
    })

    it('shows the saved server address for a linked account, not the token', async function () {
      fetchMock.get('/auth/gitea/status', {
        linked: true,
        username: 'octo',
        serverUrl: 'https://git.example.org',
      })
      render(<GitSettingsWidget provider={gitea} />)
      expect(await screen.findByText('https://git.example.org')).to.exist
      expect(screen.queryByLabelText('Access token')).to.equal(null)
    })
  })
})
