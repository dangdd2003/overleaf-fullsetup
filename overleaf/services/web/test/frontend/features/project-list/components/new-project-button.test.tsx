import { fireEvent, screen, waitFor } from '@testing-library/react'
import { expect } from 'chai'
import fetchMock from 'fetch-mock'
import NewProjectButton from '../../../../../frontend/js/features/project-list/components/new-project-button'
import { renderWithProjectListContext } from '../helpers/render-with-context'
import getMeta from '@/utils/meta'

describe('Git provider imports from the project list', function () {
  afterEach(function () {
    window.metaAttributesCache.delete('ol-gitlabSyncEnabled')
    window.metaAttributesCache.delete('ol-giteaSyncEnabled')
    fetchMock.removeRoutes().clearHistory()
  })

  for (const provider of ['gitlab', 'gitea'] as const) {
    const label = provider === 'gitlab' ? 'GitLab' : 'Gitea'
    const flag = provider === 'gitlab' ? 'ol-gitlabSyncEnabled' : 'ol-giteaSyncEnabled'

    it(`opens and closes the ${label} import modal`, async function () {
      window.metaAttributesCache.set(flag, true)
      fetchMock.get(`/auth/${provider}/status`, { linked: true })
      fetchMock.get(`/auth/${provider}/repos?search=&page=1`, { repos: [], hasMore: false })
      renderWithProjectListContext(<NewProjectButton id="test" />)
      fireEvent.click(screen.getByRole('button', { name: 'New project' }))
      const menuItem = await screen.findByText(label)
      await waitFor(() => expect(menuItem.closest('[aria-disabled="true"]')).to.be.null)
      fireEvent.click(menuItem)
      await screen.findByText(`Select a ${label} repository`)
      fireEvent.click(screen.getByRole('button', { name: 'Close dialog' }))
      expect(screen.queryByRole('dialog')).to.be.null
    })

    it(`hides the ${label} import when its flag is off`, function () {
      window.metaAttributesCache.set(flag, false)
      renderWithProjectListContext(<NewProjectButton id="test" />)
      fireEvent.click(screen.getByRole('button', { name: 'New project' }))
      expect(screen.queryByText(label)).to.be.null
    })
  }
})

describe('<NewProjectButton />', function () {
  beforeEach(function () {
    fetchMock.removeRoutes().clearHistory()
  })

  describe('for every user (affiliated and non-affiliated)', function () {
    beforeEach(function () {
      Object.assign(getMeta('ol-ExposedSettings'), {
        templateLinks: [
          {
            name: 'Journal articles',
            url: '/gallery/tagged/academic-journal',
          },
          {
            name: 'View All',
            url: '/latex/templates',
          },
        ],
      })

      renderWithProjectListContext(<NewProjectButton id="test" />)

      const newProjectButton = screen.getByRole('button', {
        name: 'New project',
      })
      fireEvent.click(newProjectButton)
    })

    it('shows the correct dropdown menu', function () {
      // Section headers
      screen.getByText('Import')
      screen.getByText('Templates')

      // Items
      screen.getByText('Blank project')
      screen.getByText('Existing project (.zip)')
      screen.getByText('Example project')

      // "More templates" trigger is present (templateLinks exist in beforeEach)
      screen.getByText('More templates')

      // Template links are NOT directly visible — they're inside the sub-dropdown
      expect(screen.queryByText('Journal articles')).to.be.null
      expect(screen.queryByText('View All')).to.be.null
    })

    it('shows template links in More templates sub-dropdown on hover', async function () {
      const moreTrigger = screen.getByRole('menuitem', {
        name: 'More templates',
      })
      fireEvent.mouseEnter(moreTrigger)
      // After hovering the trigger, template links should appear
      await screen.findByText('Journal articles')
      screen.getByText('View All')
    })

    it('open new project modal when clicking at Blank project', function () {
      fireEvent.click(screen.getByRole('menuitem', { name: 'Blank project' }))

      screen.getByLabelText(/Project name/i)
    })

    it('open new project modal when clicking at Example project', function () {
      fireEvent.click(screen.getByRole('menuitem', { name: 'Example project' }))

      screen.getByLabelText(/Project name/i)
    })

    it('close the new project modal when clicking at the top right "x" button', function () {
      fireEvent.click(screen.getByRole('menuitem', { name: 'Blank project' }))
      fireEvent.click(screen.getByRole('button', { name: 'Close dialog' }))

      expect(screen.queryByRole('dialog')).to.be.null
    })

    it('close the new project modal when clicking at the Cancel button', function () {
      fireEvent.click(screen.getByRole('menuitem', { name: 'Blank project' }))
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))

      expect(screen.queryByRole('dialog')).to.be.null
    })
  })

  describe('for affiliated user with custom templates', function () {
    beforeEach(function () {
      Object.assign(getMeta('ol-ExposedSettings'), {
        templateLinks: [
          {
            name: 'Journal articles',
            url: '/gallery/tagged/academic-journal',
          },
          {
            name: 'View All',
            url: '/latex/templates',
          },
        ],
      })

      window.metaAttributesCache.set('ol-portalTemplates', [
        {
          name: 'Affiliation 1',
          url: '/edu/test-new-template',
        },
      ])
    })

    it('shows the correct dropdown menu', function () {
      renderWithProjectListContext(<NewProjectButton id="test" />)

      const newProjectButton = screen.getByRole('button', {
        name: 'New project',
      })

      fireEvent.click(newProjectButton)
      // Section headers
      screen.getByText('Import')
      screen.getByText('Templates')

      // Items
      screen.getByText('Blank project')
      screen.getByText('Existing project (.zip)')
      screen.getByText('Example project')

      // dynamic menu based on portalTemplates
      const affiliationTemplate = screen.getByRole('menuitem', {
        name: 'Affiliation 1 Template',
      })
      expect(affiliationTemplate.getAttribute('href')).to.equal(
        '/edu/test-new-template#templates'
      )

      // "More templates" trigger is present (templateLinks exist in beforeEach)
      screen.getByText('More templates')

      // Template links are NOT directly visible — they're inside the sub-dropdown
      expect(screen.queryByText('Journal articles')).to.be.null
      expect(screen.queryByText('View All')).to.be.null
    })
  })
})

describe('Typst projects in the New project menu', function () {
  afterEach(function () {
    window.metaAttributesCache.delete('ol-safeCompilers')
    fetchMock.removeRoutes().clearHistory()
  })

  const openMenu = () => {
    renderWithProjectListContext(<NewProjectButton id="test" />)
    fireEvent.click(screen.getByRole('button', { name: 'New project' }))
  }

  it('hides the entries when Typst is not available', function () {
    window.metaAttributesCache.set('ol-safeCompilers', ['pdflatex'])
    openMenu()
    expect(screen.queryByText(/typst/i)).to.be.null
  })

  for (const [name, template] of [
    ['Blank Typst project', 'blank_typst'],
    ['Example Typst project', 'example_typst'],
  ]) {
    it(`creates a project from the ${template} template`, async function () {
      window.metaAttributesCache.set('ol-safeCompilers', ['typst'])
      // never answers, so the page is not left
      fetchMock.post('/project/new', new Promise(() => {}))
      openMenu()

      fireEvent.click(screen.getByRole('menuitem', { name }))
      fireEvent.change(screen.getByLabelText(/Project name/i), {
        target: { value: 'My paper' },
      })
      fireEvent.click(screen.getByRole('button', { name: 'Create' }))

      await waitFor(() =>
        expect(fetchMock.callHistory.called('/project/new')).to.be.true
      )
      const [call] = fetchMock.callHistory.calls('/project/new')
      expect(JSON.parse(call.options.body as string)).to.deep.equal({
        projectName: 'My paper',
        template,
      })
    })
  }
})
