import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { expect } from 'chai'
import fetchMock from 'fetch-mock'
import sinon from 'sinon'
import { location } from '@/shared/components/location'
import type { TFunction } from 'i18next'
import { resetMeta } from '../../../../../test/frontend/helpers/reset-meta'
import LibraryRoot from '../../../frontend/js/library/library-root'
import TrashPageTabs from '@/features/project-list/components/trash/trash-page-tabs'
import { ProjectListProvider } from '@/features/project-list/context/project-list-context'
import referencesTrashTab from '../../../frontend/js/entry/trash-page-tab'

const LIST = '/library/references?trashed=false'

function enableLibrary(library: boolean) {
  window.metaAttributesCache.set('ol-ExposedSettings', {
    ...window.metaAttributesCache.get('ol-ExposedSettings'),
    references: {
      library,
      librarySync: false,
      accountLinking: false,
      providers: { zotero: false, mendeley: false },
      linked: { zotero: false, mendeley: false },
      librarySizeBytes: 10 * 1024 * 1024,
    },
  })
}

describe('My Library page', function () {
  beforeEach(function () {
    resetMeta()
    enableLibrary(true)
    window.metaAttributesCache.set('ol-libraryView', 'library')
    window.metaAttributesCache.set('ol-user', { _id: 'u1', email: 'a@b.c' })
    window.metaAttributesCache.set('ol-tags', [])
    window.metaAttributesCache.set('ol-navbar', { items: [] })
    window.metaAttributesCache.set('ol-prefetchedProjectsBlob', {
      totalSize: 0,
      projects: [],
    })
    window.metaAttributesCache.set('ol-footer', {
      showThinFooter: true,
      translatedLanguages: {},
      subdomainLang: {},
    })
    fetchMock.get(LIST, {
      entries: [],
      usedBytes: 0,
      limitBytes: 10 * 1024 * 1024,
    })
    fetchMock.catch({})
  })

  afterEach(function () {
    fetchMock.removeRoutes().clearHistory()
  })

  it('shows how much of the Library size is used next to the heading', async function () {
    fetchMock.removeRoutes()
    fetchMock.catch({})
    fetchMock.get(LIST, {
      entries: [],
      usedBytes: 2.5 * 1024 * 1024,
      limitBytes: 10 * 1024 * 1024,
    })
    render(<LibraryRoot trashed={false} />)
    const [bar] = await screen.findAllByRole('progressbar', {
      name: 'Library storage',
    })
    expect(bar.getAttribute('aria-valuenow')).to.equal('25')
    expect(bar.getAttribute('aria-valuetext')).to.equal('2.5 MB of 10 MB used')
  })

  it('shows no usage bar without a limit', async function () {
    fetchMock.removeRoutes()
    fetchMock.catch({})
    fetchMock.get(LIST, {
      entries: [],
      usedBytes: 2.5 * 1024 * 1024,
      limitBytes: null,
    })
    render(<LibraryRoot trashed={false} />)
    await waitFor(() => expect(fetchMock.callHistory.called(LIST)).to.be.true)
    await fetchMock.callHistory.flush(true)
    expect(screen.queryByRole('progressbar', { name: 'Library storage' })).to.not
      .exist
    expect(screen.queryByText('Maximum Library storage reached')).to.not.exist
  })

  it('counts the projects per tag in the sidebar when they are not in the page', async function () {
    window.metaAttributesCache.delete('ol-prefetchedProjectsBlob')
    window.metaAttributesCache.set('ol-tags', [
      { _id: 't1', name: 'Thesis', project_ids: ['p1', 'p2'] },
    ])
    fetchMock.removeRoutes()
    fetchMock.get(LIST, { entries: [], usedBytes: 0, limitBytes: 1024 })
    fetchMock.post('/api/project', {
      totalSize: 3,
      projects: ['p1', 'p2', 'p3'].map(id => ({
        id,
        name: id,
        archived: false,
        trashed: false,
      })),
    })
    fetchMock.catch({})
    render(<LibraryRoot trashed={false} />)
    const tag = await screen.findByRole('button', { name: /^Thesis/ })
    await waitFor(() => expect(tag.textContent).to.contain('(2)'))
    expect(
      screen.getByRole('button', { name: /^Uncategorized/ }).textContent
    ).to.contain('(1)')
  })

  describe('when a sync stopped because the Library is full', function () {
    it('says that the maximum is reached', async function () {
      window.metaAttributesCache.get('ol-ExposedSettings').references = {
        ...window.metaAttributesCache.get('ol-ExposedSettings').references,
        librarySync: true,
        providers: { zotero: true, mendeley: false },
        linked: { zotero: true, mendeley: false },
      }
      fetchMock.removeRoutes()
      fetchMock.catch({})
      fetchMock.get(LIST, {
        entries: [],
        usedBytes: 5 * 1024 * 1024,
        limitBytes: 5 * 1024 * 1024,
      })
      fetchMock.post('/library/sync', { queued: false })
      fetchMock.get('/library/sync', {
        running: false,
        providers: {
          zotero: {
            libraries: [
              {
                libraryType: 'user',
                libraryId: '1',
                collections: [],
                lastSyncedAt: null,
                error: 'library_full',
              },
            ],
          },
        },
      })
      render(<LibraryRoot trashed={false} />)
      expect(await screen.findByText('Maximum Library storage reached')).to.exist
      expect(screen.getByText(/Sync stopped/)).to.exist
    })
  })

  describe('sync badge for a reference manager', function () {
    const syncWith = (linked: boolean) => {
      window.metaAttributesCache.get('ol-ExposedSettings').references = {
        ...window.metaAttributesCache.get('ol-ExposedSettings').references,
        librarySync: true,
        providers: { zotero: true, mendeley: false },
        linked: { zotero: linked, mendeley: false },
      }
      fetchMock.removeRoutes()
      fetchMock.catch({})
      fetchMock.get(LIST, {
        entries: [],
        usedBytes: 0,
        limitBytes: 10 * 1024 * 1024,
      })
      fetchMock.post('/library/sync', { queued: false })
      fetchMock.get('/library/sync', {
        running: false,
        providers: { zotero: { libraries: [] } },
      })
    }

    it('says no collection is selected when linked with none ticked', async function () {
      syncWith(true)
      render(<LibraryRoot trashed={false} />)
      expect(
        (await screen.findAllByText('No collection selected')).length
      ).to.be.above(0)
    })

    it('says disconnected when not linked', async function () {
      syncWith(false)
      render(<LibraryRoot trashed={false} />)
      expect((await screen.findAllByText('Disconnected')).length).to.be.above(
        0
      )
      expect(screen.queryByText('No collection selected')).to.not.exist
    })
  })

  it('says that the Library is full without a sync', async function () {
    fetchMock.removeRoutes()
    fetchMock.catch({})
    fetchMock.get(LIST, {
      entries: [],
      usedBytes: 2 * 1024 * 1024,
      limitBytes: 2 * 1024 * 1024,
    })
    render(<LibraryRoot trashed={false} />)
    expect(await screen.findByText('Maximum Library storage reached')).to.exist
    expect(screen.queryByText(/Sync stopped/)).to.not.exist
  })

  it('opens the dashboard from the project filters in the sidebar', async function () {
    const stub = sinon.stub(location, 'assign')
    try {
      render(<LibraryRoot trashed={false} />)
      fireEvent.click(await screen.findByRole('button', { name: 'Your projects' }))
      expect(stub).to.have.been.calledWith('/project/owned')
    } finally {
      stub.restore()
    }
  })

  describe('uploading a file', function () {
    const upload = (size: number) => {
      const file = new File(['@misc{k, title = {T}}'], 'a.bib')
      Object.defineProperty(file, 'size', { value: size })
      Object.defineProperty(file, 'text', { value: async () => 'text' })
      fireEvent.change(
        document.querySelector('input[type="file"]') as HTMLInputElement,
        { target: { files: [file] } }
      )
    }

    it('says the limit is reached when the file is too large to send', async function () {
      fetchMock.post('/library/references/parse', 413)
      render(<LibraryRoot trashed={false} />)
      await screen.findAllByRole('progressbar')
      upload(20 * 1024 * 1024)
      await screen.findByText(/reached its size limit of 10 MB/)
    })

    it('marks an entry that was cut off', async function () {
      fetchMock.post('/library/references/parse', {
        entries: [
          { type: 'misc', key: 'k', fields: { title: 'T' }, unclosed: true },
        ],
        errors: [],
      })
      fetchMock.post('/library/references/match', { matches: [false] })
      render(<LibraryRoot trashed={false} />)
      await screen.findAllByRole('progressbar')
      upload(10)
      await screen.findByText(/This entry may be incomplete/)
    })
  })

  it('shows the empty state with an add action', async function () {
    render(<LibraryRoot trashed={false} />)
    expect(
      await screen.findByText('Your references, ready to use anywhere.')
    ).to.exist
    expect(screen.getByRole('button', { name: 'Add references' })).to.exist
    expect(screen.queryByText(/Give feedback/)).to.not.exist
  })

  it('offers paste, upload and manual entry from the add menu', async function () {
    render(<LibraryRoot trashed={false} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Add references' }))
    expect(screen.getByRole('menuitem', { name: /Paste references/ })).to.exist
    expect(screen.getByRole('menuitem', { name: 'Upload .bib file' })).to.exist

    fireEvent.click(screen.getByRole('menuitem', { name: 'Enter manually' }))
    const dialog = await screen.findByRole('dialog')
    expect(dialog.textContent).to.contain('Add reference')
  })

  it('lists references as cards and opens one in the preview panel', async function () {
    fetchMock.removeRoutes()
    fetchMock.catch({})
    fetchMock.get(LIST, {
      body: {
        entries: [
          {
            id: 'e1',
            source: 'manual',
            type: 'article',
            key: 'knuth1984',
            fields: {
              author: 'Knuth, Donald',
              title: 'Literate Programming',
              year: '1984',
            },
            createdAt: '2026-01-01T00:00:00Z',
            updatedAt: '2026-01-01T00:00:00Z',
          },
        ],
        usedBytes: 0,
        limitBytes: 10 * 1024 * 1024,
      },
    })
    render(<LibraryRoot trashed={false} />)
    expect(await screen.findByText('Literate Programming')).to.exist
    expect(screen.getByText('1 reference')).to.exist

    fireEvent.click(screen.getByRole('checkbox', { name: 'Select entry' }))
    expect(screen.getByRole('button', { name: 'Delete' })).to.exist
    expect(screen.getByRole('button', { name: 'Clear selection' })).to.exist

    fireEvent.click(screen.getByText('Literate Programming'))
    const panel = screen.getByRole('region', { name: 'Edit reference' })
    expect(panel.className).to.contain('bibtex-entry-preview-panel-open')
    expect(screen.getByRole('tab', { name: 'Details' })).to.exist
    expect(screen.getByRole('tab', { name: 'Abstract' })).to.exist
  })
})

describe('References trash tab', function () {
  const renderTabs = (tabs: React.ReactElement) =>
    render(<ProjectListProvider>{tabs}</ProjectListProvider>)

  beforeEach(function () {
    resetMeta()
    window.metaAttributesCache.set('ol-prefetchedProjectsBlob', {
      totalSize: 3,
      projects: [
        { id: 'p1', name: 'One', trashed: true, archived: false },
        { id: 'p2', name: 'Two', trashed: true, archived: false },
        { id: 'p3', name: 'Three', trashed: false, archived: false },
      ],
    })
    fetchMock.get('/library/references/trashed-count', { count: 4 })
  })

  afterEach(function () {
    fetchMock.removeRoutes().clearHistory()
  })

  it('is hidden when the Library is off', function () {
    enableLibrary(false)
    expect(referencesTrashTab(((key: string) => key) as TFunction)).to.be.null
    const { container } = renderTabs(<TrashPageTabs activeTab="projects" />)
    expect(container.querySelector('.trash-page-tabs')).to.be.null
    expect(
      fetchMock.callHistory.called('/library/references/trashed-count')
    ).to.be.false
  })

  it('shows how many projects and references are in the trash', async function () {
    enableLibrary(true)
    renderTabs(<TrashPageTabs activeTab="projects" />)
    expect(await screen.findByRole('link', { name: 'References (4)' })).to.exist
    const active = screen.getByRole('link', { current: 'page' })
    expect(active.textContent).to.equal('Projects (2)')
  })

  it('shows no number when the references cannot be counted', async function () {
    fetchMock.removeRoutes().clearHistory()
    fetchMock.get('/library/references/trashed-count', 500)
    enableLibrary(true)
    renderTabs(<TrashPageTabs activeTab="projects" />)
    await fetchMock.callHistory.flush(true)
    expect(screen.getByRole('link', { name: 'References' })).to.exist
  })

  it('is listed next to Projects when the Library is on', function () {
    enableLibrary(true)
    renderTabs(<TrashPageTabs activeTab="references" referencesCount={1} />)
    const active = screen.getByRole('link', { current: 'page' })
    expect(active.textContent).to.equal('References (1)')
    expect(active.getAttribute('href')).to.equal('/library/trashed')
    expect(
      fetchMock.callHistory.called('/library/references/trashed-count')
    ).to.be.false
  })
})
