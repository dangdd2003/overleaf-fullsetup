import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import fetchMock from 'fetch-mock'
import WelcomeMessageComponent from '../../../../../frontend/js/features/project-list/components/welcome-message'
import { expect } from 'chai'
import getMeta from '@/utils/meta'
import { SplitTestProvider } from '@/shared/context/split-test-context'

const WelcomeMessage = () => {
  return (
    <SplitTestProvider>
      <WelcomeMessageComponent />
    </SplitTestProvider>
  )
}

describe('Git provider imports from the welcome page', function () {
  afterEach(function () {
    window.metaAttributesCache.delete('ol-gitlabSyncEnabled')
    window.metaAttributesCache.delete('ol-giteaSyncEnabled')
    fetchMock.removeRoutes().clearHistory()
  })

  for (const provider of ['gitlab', 'gitea'] as const) {
    const label = provider === 'gitlab' ? 'GitLab' : 'Gitea'
    const flag = provider === 'gitlab' ? 'ol-gitlabSyncEnabled' : 'ol-giteaSyncEnabled'

    it(`opens the ${label} import modal`, async function () {
      window.metaAttributesCache.set(flag, true)
      fetchMock.get(`/auth/${provider}/status`, { linked: true })
      fetchMock.get(`/auth/${provider}/repos?search=&page=1`, { repos: [], hasMore: false })
      render(<WelcomeMessage />)
      fireEvent.click(screen.getByRole('button', { name: 'Create a new project' }))
      const menuItem = await screen.findByText(label)
      await waitFor(() => expect(menuItem.closest('[aria-disabled="true"]')).to.be.null)
      fireEvent.click(menuItem)
      await screen.findByText(`Select a ${label} repository`)
    })

    it(`hides the ${label} import when its flag is off`, function () {
      window.metaAttributesCache.set(flag, false)
      render(<WelcomeMessage />)
      fireEvent.click(screen.getByRole('button', { name: 'Create a new project' }))
      expect(screen.queryByText(label)).to.be.null
    })
  }
})

describe('<WelcomeMessage />', function () {
  beforeEach(function () {
    window.metaAttributesCache.set('ol-splitTestVariants', {
      'import-docx': 'enabled',
    })

    Object.assign(getMeta('ol-ExposedSettings'), {
      isOverleaf: true,
      wikiEnabled: true,
      templatesEnabled: true,
      enablePandocConversions: true,
    })
  })

  it('renders welcome page correctly', function () {
    render(<WelcomeMessage />)

    screen.getByText('Welcome to Overleaf')
    screen.getByText('Create a new project')
    screen.getByText('Learn LaTeX with a tutorial')
    screen.getByText('Browse templates')
  })

  it('shows correct dropdown when clicking create a new project', function () {
    render(<WelcomeMessage />)

    const button = screen.getByRole('button', {
      name: 'Create a new project',
    })

    fireEvent.click(button)

    screen.getByText('Blank project')
    screen.getByText('Example project')
    screen.getByText('Existing project (.zip)')
    screen.getByText('Import Word document')
    screen.getByText('Import from GitHub')
  })

  it('does not show the import from Word document when the feature is disabled', function () {
    getMeta('ol-ExposedSettings').enablePandocConversions = false
    render(<WelcomeMessage />)

    const button = screen.getByRole('button', {
      name: 'Create a new project',
    })

    fireEvent.click(button)

    screen.getByText('Blank project')
    expect(screen.queryByText('Import Word document')).to.not.exist
  })

  it('show the correct dropdown menu for affiliated users', function () {
    window.metaAttributesCache.set('ol-portalTemplates', [
      {
        name: 'Affiliation 1',
        url: '/edu/test-new-template',
      },
    ])

    render(<WelcomeMessage />)

    const button = screen.getByRole('button', {
      name: 'Create a new project',
    })

    fireEvent.click(button)
    // static menu
    screen.getByText('Blank project')
    screen.getByText('Example project')
    screen.getByText('Existing project (.zip)')
    screen.getByText('Import from GitHub')

    // static text for institution templates
    screen.getByText('Institution Templates')

    // dynamic menu based on portalTemplates
    const affiliationTemplate = screen.getByRole('menuitem', {
      name: 'Affiliation 1',
    })

    expect(affiliationTemplate.getAttribute('href')).to.equal(
      '/edu/test-new-template#templates'
    )
  })

  it('shows correct dropdown when clicking create a new project with a portal template', function () {
    render(<WelcomeMessage />)

    const button = screen.getByRole('button', {
      name: 'Create a new project',
    })

    fireEvent.click(button)

    screen.getByText('Blank project')
    screen.getByText('Example project')
    screen.getByText('Existing project (.zip)')
    screen.getByText('Import from GitHub')
  })

  it('shows correct link for latex tutorial menu', function () {
    render(<WelcomeMessage />)

    const link = screen.getByRole('link', {
      name: 'Learn LaTeX with a tutorial',
    })

    expect(link.getAttribute('href')).to.equal(
      '/learn/latex/Learn_LaTeX_in_30_minutes'
    )
  })

  it('shows correct link for browse templates menu', function () {
    render(<WelcomeMessage />)

    const link = screen.getByRole('link', {
      name: 'Browse templates',
    })

    expect(link.getAttribute('href')).to.equal('/templates')
  })

  describe('GitHub sync on the welcome page', function () {
    beforeEach(function () {
      getMeta('ol-ExposedSettings').isOverleaf = false
      window.metaAttributesCache.set('ol-githubSyncEnabled', true)
    })

    afterEach(function () {
      fetchMock.removeRoutes().clearHistory()
      window.metaAttributesCache.delete('ol-githubSyncEnabled')
    })

    it('opens the import flow', async function () {
      fetchMock.get('/auth/github/status', { linked: true })
      fetchMock.get('/auth/github/repos?search=&page=1', { repos: [], hasMore: false })
      render(<WelcomeMessage />)
      fireEvent.click(screen.getByRole('button', { name: 'Create a new project' }))
      const item = screen.getByRole('menuitem', { name: 'GitHub' })
      await waitFor(() => expect(item.classList.contains('disabled')).to.equal(false))
      fireEvent.click(item)
      expect(await screen.findByRole('dialog')).to.exist
    })
  })

  describe('when not in SaaS', function () {
    beforeEach(function () {
      getMeta('ol-ExposedSettings').isOverleaf = false
    })

    it('renders welcome page correctly', function () {
      render(<WelcomeMessage />)

      screen.getByText('Welcome to Overleaf')
      screen.getByText('Create a new project')
      screen.getByText('Learn LaTeX with a tutorial')
      screen.getByText('Browse templates')
    })

    it("doesn't display github in the dropdown when clicking create a new project", function () {
      render(<WelcomeMessage />)

      const button = screen.getByRole('button', {
        name: 'Create a new project',
      })

      fireEvent.click(button)

      screen.getByText('Blank project')
      screen.getByText('Example project')
      screen.getByText('Existing project (.zip)')
      expect(screen.queryByText('Import from GitHub')).to.not.exist
    })

    it('does not render the tutorial link when the learn wiki is not configured', function () {
      getMeta('ol-ExposedSettings').wikiEnabled = false
      render(<WelcomeMessage />)

      expect(screen.queryByText('Learn LaTeX with a tutorial')).to.not.exist
    })

    it('does not render the templates link when templates are not configured', function () {
      getMeta('ol-ExposedSettings').templatesEnabled = false
      render(<WelcomeMessage />)

      expect(screen.queryByText('Browse templates')).to.not.exist
    })
  })
})

describe('Typst projects on the welcome page', function () {
  afterEach(function () {
    window.metaAttributesCache.delete('ol-safeCompilers')
  })

  const openMenu = (compilers: string[]) => {
    window.metaAttributesCache.set('ol-safeCompilers', compilers)
    render(<WelcomeMessage />)
    fireEvent.click(screen.getByRole('button', { name: 'Create a new project' }))
  }

  it('hides the entries when Typst is not available', function () {
    openMenu(['pdflatex'])
    expect(screen.queryByText(/typst/i)).to.be.null
  })

  it('opens the new project modal from both entries', function () {
    openMenu(['typst'])
    const entries = screen.getAllByRole('menuitem', { name: /typst/i })
    expect(entries).to.have.length(2)
    fireEvent.click(entries[1])
    screen.getByLabelText(/Project name/i)
  })
})
