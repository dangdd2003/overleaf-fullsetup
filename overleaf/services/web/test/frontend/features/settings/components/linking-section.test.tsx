import { expect } from 'chai'
import { screen, render } from '@testing-library/react'
import fetchMock from 'fetch-mock'
import LinkingSection from '@/features/settings/components/linking-section'
import { UserProvider } from '@/shared/context/user-context'
import { SSOProvider } from '@/features/settings/context/sso-context'
import { SplitTestProvider } from '@/shared/context/split-test-context'
import * as githubWidget from '@modules/github-sync/frontend/js/features/github-sync/components/github-settings-widget'
import * as gitlabWidget from '@modules/gitlab-sync/frontend/js/features/gitlab-sync/components/gitlab-settings-widget'
import * as giteaWidget from '@modules/gitea-sync/frontend/js/features/gitea-sync/components/gitea-settings-widget'
import * as dropboxWidget from '@modules/dropbox-sync/frontend/js/features/dropbox-sync/components/dropbox-settings-widget'
import * as nextcloudWidget from '@modules/nextcloud-sync/frontend/js/features/nextcloud-sync/components/nextcloud-settings-widget'

function renderSectionWithProviders() {
  render(<LinkingSection />, {
    wrapper: ({ children }) => (
      <SplitTestProvider>
        <UserProvider>
          <SSOProvider>{children}</SSOProvider>
        </UserProvider>
      </SplitTestProvider>
    ),
  })
}

const mockOauthProviders = {
  google: {
    descriptionKey: 'login_with_service',
    descriptionOptions: { service: 'Google' },
    name: 'Google',
    linkPath: '/auth/google',
  },
  orcid: {
    descriptionKey: 'oauth_orcid_description',
    descriptionOptions: {
      link: '/blog/434',
      appName: 'Overleaf',
    },
    name: 'ORCID',
    linkPath: '/auth/orcid',
  },
}

describe('<LinkingSection />', function () {
  beforeEach(function () {
    window.metaAttributesCache.set('ol-user', {})

    // suppress integrations and references widgets as they cannot be tested in
    // all environments
    window.metaAttributesCache.set('ol-hideLinkingWidgets', true)

    window.metaAttributesCache.set('ol-thirdPartyIds', {
      google: 'google-id',
    })

    window.metaAttributesCache.set('ol-oauthProviders', mockOauthProviders)
  })

  afterEach(function () {
    fetchMock.removeRoutes().clearHistory()
  })

  it('lists SSO providers', async function () {
    renderSectionWithProviders()
    screen.getByText('Linked accounts')

    screen.getByText('Google')
    screen.getByText('Log in with Google.')
    screen.getByRole('button', { name: 'Unlink Google' })

    screen.getByText('ORCID')
    screen.getByText(
      /Securely establish your identity by linking your ORCID iD/
    )
    const helpLink = screen.getByRole('link', {
      name: 'Learn more about ORCID',
    })
    expect(helpLink.getAttribute('href')).to.equal('/blog/434')
    const linkButton = screen.getByRole('link', { name: 'Link ORCID' })
    expect(linkButton.getAttribute('href')).to.equal('/auth/orcid?intent=link')
  })

  it('shows SSO error message', async function () {
    window.metaAttributesCache.set('ol-ssoErrorMessage', 'You no SSO')
    renderSectionWithProviders()
    screen.getByText('Error linking account: You no SSO')
  })

  it('does not show providers section when empty', async function () {
    window.metaAttributesCache.delete('ol-oauthProviders')
    renderSectionWithProviders()

    expect(screen.queryByText('Linked accounts')).to.not.exist
  })

  it('renders Project Synchronisation section with Google Drive widget when googleDriveSyncEnabled is true', async function () {
    window.metaAttributesCache.set('ol-googleDriveSyncEnabled', true)
    fetchMock.get('/auth/google-drive/status', { isLinked: false })
    renderSectionWithProviders()

    expect(screen.getByText(/Project synchronisation/i)).to.exist
    expect(await screen.findByText('Google Drive')).to.exist
    expect(
      screen.getByText(
        /All projects you own are synced both ways with your Google Drive account automatically/
      )
    ).to.exist
    expect(await screen.findByRole('link', { name: 'Link' })).to.exist
  })

  it('does not render Project Synchronisation section when googleDriveSyncEnabled and gitBridgeEnabled are false and not SaaS', async function () {
    window.metaAttributesCache.set('ol-googleDriveSyncEnabled', false)
    window.metaAttributesCache.set('ol-gitBridgeEnabled', false)
    window.metaAttributesCache.delete('ol-isSaas')
    renderSectionWithProviders()

    expect(screen.queryByText(/Project synchronisation/i)).to.not.exist
    expect(screen.queryByText('Google Drive')).to.not.exist
  })

  it('gives each integration linking widget a unique key', function () {
    // linking-section.tsx keys each widget by the first export name
    const keys = [
      githubWidget,
      gitlabWidget,
      giteaWidget,
      dropboxWidget,
      nextcloudWidget,
    ].map(widgetModule => Object.keys(widgetModule)[0])

    expect(new Set(keys).size).to.equal(keys.length)
  })
})
