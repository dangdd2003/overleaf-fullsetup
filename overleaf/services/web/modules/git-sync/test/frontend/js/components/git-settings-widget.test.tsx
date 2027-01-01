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
  cloudUrl: 'https://gitea.com',
  tokenScopes: ['write:user', 'write:repository'],
  enabled: () => true,
  Logo: () => null,
}

// OLButton renders an anchor when it has an href, so match either element.
function linkControl() {
  return screen.getByText('Link').closest('a, button') as HTMLElement
}

// Providers without OAuth ask for the server and token in a window
async function openServerModal(name: string) {
  const button = (await screen.findByRole('button', { name })) as HTMLButtonElement
  await waitFor(() => expect(button.disabled).to.equal(false))
  fireEvent.click(button)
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

  it('enables linking', async function () {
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

  describe('a provider with OAuth and own servers', function () {
    const gitlab: GitProviderUi = {
      id: 'gitlab',
      label: 'GitLab',
      linkUrl: '/auth/gitlab/oauth',
      ownServer: true,
      cloudUrl: 'https://gitlab.com',
      tokenScopes: ['api'],
      enabled: () => true,
      Logo: () => null,
    }

    it('offers the sign-in, and the server form on request', async function () {
      fetchMock.get('/auth/gitlab/status', { linked: false })
      fetchMock.post('/auth/gitlab/link', { ok: true })
      render(<GitSettingsWidget provider={gitlab} />)
      const link = await screen.findByRole('link', { name: 'Link GitLab' })
      expect(link.getAttribute('href')).to.equal('/auth/gitlab/oauth')
      expect(screen.queryByLabelText('Access token')).to.equal(null)
      await openServerModal('Use your own GitLab server')
      fireEvent.change(screen.getByLabelText('Server address'), { target: { value: 'https://git.example.org' } })
      fireEvent.change(screen.getByLabelText('Access token'), { target: { value: 'secret' } })
      fireEvent.click(screen.getByRole('button', { name: 'Save connection' }))
      await waitFor(() => expect(fetchMock.callHistory.called('/auth/gitlab/link')).to.equal(true))
    })

    const address = () => screen.getByLabelText('Server address') as HTMLInputElement

    it('reconnects an own server with the form, not the OAuth sign-in', async function () {
      fetchMock.get('/auth/gitlab/status', {
        linked: true, username: 'octo', serverUrl: 'https://git.example.org', reconnectRequired: true,
      })
      fetchMock.post('/auth/gitlab/link', { ok: true })
      render(<GitSettingsWidget provider={gitlab} />)
      await openServerModal('Reconnect GitLab')
      expect(address().value).to.equal('https://git.example.org')
      fireEvent.change(screen.getByLabelText('Access token'), { target: { value: 'new-token' } })
      fireEvent.click(screen.getByRole('button', { name: 'Save connection' }))
      await waitFor(() => expect(fetchMock.callHistory.called('/auth/gitlab/link')).to.equal(true))
      const call = fetchMock.callHistory.lastCall('/auth/gitlab/link')!
      expect(JSON.parse(call.options.body as string)).to.deep.equal({
        serverUrl: 'https://git.example.org',
        accessToken: 'new-token',
      })
    })

    it('has no reconnect button when an administrator turned it off', async function () {
      fetchMock.get('/auth/gitlab/status', {
        linked: true, serverUrl: 'https://git.example.org', reconnectRequired: true, turnedOff: true,
      })
      render(<GitSettingsWidget provider={gitlab} />)
      expect(await screen.findByText('Your GitLab link needs to be renewed.')).to.exist
      expect(screen.queryByText('Reconnect GitLab')).to.equal(null)
    })

    it('links only an own server when OAuth is unavailable', async function () {
      fetchMock.get('/auth/gitlab/status', { linked: false, oauthUnavailable: true })
      render(<GitSettingsWidget provider={gitlab} />)
      await waitFor(() =>
        expect(screen.queryByText('Use your own GitLab server')).to.equal(null)
      )
      expect(linkControl().getAttribute('href')).to.equal(null)
      await openServerModal('Link GitLab')
      expect(address().value).to.equal('')
      expect(screen.getByText('It must be a public https:// address on port 443.')).to.exist
    })

    it('says that the form is not for gitlab.com', async function () {
      fetchMock.get('/auth/gitlab/status', { linked: false, oauthUnavailable: true })
      fetchMock.post('/auth/gitlab/link', { status: 400, body: { code: 'cloud_server', message: 'raw' } })
      render(<GitSettingsWidget provider={gitlab} />)
      await openServerModal('Link GitLab')
      fireEvent.change(address(), { target: { value: 'https://gitlab.com' } })
      fireEvent.change(screen.getByLabelText('Access token'), { target: { value: 'token' } })
      fireEvent.click(screen.getByRole('button', { name: 'Save connection' }))
      expect(
        await screen.findByText('This form is only for your own GitLab server, not for https://gitlab.com.')
      ).to.exist
    })

    it('reconnects with the form when OAuth is unavailable', async function () {
      fetchMock.get('/auth/gitlab/status', {
        linked: true, username: 'octo', reconnectRequired: true, oauthUnavailable: true,
      })
      render(<GitSettingsWidget provider={gitlab} />)
      await openServerModal('Reconnect GitLab')
      expect(address().value).to.equal('')
    })
  })

  describe('providers without OAuth', function () {
    it('shows a server and token form that never echoes the stored token', async function () {
      fetchMock.get('/auth/gitea/status', { linked: false })
      fetchMock.post('/auth/gitea/link', { ok: true })
      render(<GitSettingsWidget provider={gitea} />)
      expect(screen.queryByLabelText('Access token')).to.equal(null)
      await openServerModal('Link Gitea')
      const token = (await screen.findByLabelText('Access token')) as HTMLInputElement
      expect(token.type).to.equal('password')
      expect(token.value).to.equal('')
      expect(
        screen.getByText('It must be a public https:// address on port 443.')
      ).to.exist
      const hint = document.getElementById(token.getAttribute('aria-describedby')!)
      expect(hint?.textContent).to.equal('The token needs these permissions: write:user, write:repository')
    })

    it('posts the server and token, then clears the token field', async function () {
      fetchMock.get('/auth/gitea/status', { linked: false })
      fetchMock.post('/auth/gitea/link', { ok: true })
      render(<GitSettingsWidget provider={gitea} />)
      await openServerModal('Link Gitea')
      const server = (await screen.findByLabelText('Server address')) as HTMLInputElement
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
      fetchMock.get('/auth/gitea/status', { linked: false })
      fetchMock.post('/auth/gitea/link', {
        status: 401,
        body: { code: 'reconnect_required', message: 'refused' },
      })
      render(<GitSettingsWidget provider={gitea} />)
      await openServerModal('Link Gitea')
      const server = (await screen.findByLabelText('Server address')) as HTMLInputElement
      fireEvent.change(server, { target: { value: 'https://git.example.org' } })
      fireEvent.change(screen.getByLabelText('Access token'), { target: { value: 'wrong' } })
      fireEvent.click(screen.getByRole('button', { name: 'Save connection' }))
      expect(await screen.findByText('Gitea could not be linked. Try again.')).to.exist
    })

    for (const [code, message] of [
      ['token_refused', 'Gitea refused the access token. Check the token and try again.'],
      ['insufficient_scope', 'Gitea denied access. Your account or its access token is missing a permission. A token needs: write:user, write:repository'],
      ['invalid_server_address', 'This address cannot be used. Enter a public https:// address on port 443.'],
      ['invalid_url', 'This address cannot be used. Enter a public https:// address on port 443.'],
      ['blocked_address', 'This address cannot be used. Enter a public https:// address on port 443.'],
      ['dns_error', 'Could not reach the Gitea server. Check the address, or try again later.'],
      ['connection_failed', 'Could not reach the Gitea server. Check the address, or try again later.'],
      ['timeout', 'Could not reach the Gitea server. Check the address, or try again later.'],
      ['tls_error', 'No secure connection to the Gitea server. It needs a certificate from a trusted authority and TLS 1.2 or later.'],
      ['redirect_refused', 'This address redirects to another one. Enter the final address of your Gitea server.'],
    ]) {
      it(`translates the ${code} link error`, async function () {
        fetchMock.get('/auth/gitea/status', { linked: false })
        fetchMock.post('/auth/gitea/link', { status: 400, body: { code, message: 'raw' } })
        render(<GitSettingsWidget provider={gitea} />)
        await openServerModal('Link Gitea')
        fireEvent.change(screen.getByLabelText('Server address'), { target: { value: 'https://git.example.org' } })
        fireEvent.change(screen.getByLabelText('Access token'), { target: { value: 'token' } })
        fireEvent.click(screen.getByRole('button', { name: 'Save connection' }))
        expect(await screen.findByText(message)).to.exist
        expect(screen.queryByText('raw')).to.equal(null)
      })
    }

    it('shows that the account is linked when it has no username', async function () {
      fetchMock.get('/auth/gitea/status', { linked: true, username: null })
      render(<GitSettingsWidget provider={gitea} />)
      expect(await screen.findByText('Connected')).to.exist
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
