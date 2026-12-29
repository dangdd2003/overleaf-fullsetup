import { fireEvent, render, screen } from '@testing-library/react'
import { expect } from 'chai'
import fetchMock from 'fetch-mock'
import ReferenceSearchSetting from '../../frontend/js/entry/reference-search-setting'
import { ReferenceSearchSettingsForm } from '../../frontend/js/providers/reference-search-settings-modal'
import { EditorProviders } from '../../../../test/frontend/helpers/editor-providers'

const ACCESS = {
  accountLinking: true,
  library: true,
  librarySync: true,
  linkedBibFiles: true,
  citeAutocomplete: true,
  referencePicker: true,
  liveReferenceSearch: true,
  visualBibEditor: true,
  librarySizeBytes: 0,
  providers: { zotero: true, mendeley: true },
  linked: { zotero: true, mendeley: true },
}

const ZOTERO_LIBRARIES = {
  libraries: [
    {
      libraryType: 'user',
      libraryId: '1',
      name: 'My Library',
      collections: [],
    },
    {
      libraryType: 'group',
      libraryId: '42',
      name: 'Lab group',
      collections: [],
    },
  ],
}

function setup(
  ui: React.ReactElement,
  {
    references = ACCESS,
    userSettings = {},
  }: {
    references?: Record<string, unknown> | null
    userSettings?: Record<string, unknown>
  } = {}
) {
  window.metaAttributesCache.set('ol-ExposedSettings', {
    appName: 'Overleaf',
    references: references ?? undefined,
  } as any)
  // The server always sends both
  const provider = { enabled: true, disablePersonalLibrary: false, groups: [] }
  return render(
    <EditorProviders
      userSettings={{
        referencesSearchMode: 'advanced',
        zotero: provider,
        mendeley: provider,
        ...userSettings,
      }}
    >
      {ui}
    </EditorProviders>
  )
}

const form = <ReferenceSearchSettingsForm />

function lastSavedSettings() {
  const call = fetchMock.callHistory.lastCall('/user/settings')
  return JSON.parse(String(call?.options?.body))
}

describe('reference search setting', function () {
  beforeEach(function () {
    fetchMock.removeRoutes().clearHistory()
    fetchMock.post('/user/settings', 200)
    fetchMock.get('/references/zotero/libraries', ZOTERO_LIBRARIES)
  })

  afterEach(function () {
    fetchMock.removeRoutes().clearHistory()
  })

  it('is one row with a Settings button', function () {
    setup(<ReferenceSearchSetting />)
    expect(screen.getByText('Reference search')).to.exist
    expect(screen.getByRole('button', { name: /^(Settings|Reference search)$/ }))
      .to.exist
    expect(screen.queryByRole('checkbox')).to.be.null
  })

  it('is hidden when neither the reference picker nor citation completion is on', function () {
    setup(<ReferenceSearchSetting />, {
      references: { ...ACCESS, referencePicker: false, citeAutocomplete: false },
    })
    expect(screen.queryByText('Reference search')).to.be.null
  })

  it('is hidden when References is off on the site', function () {
    setup(<ReferenceSearchSetting />, { references: null })
    expect(screen.queryByText('Reference search')).to.be.null
  })

  it('stays on simple search without live search', function () {
    setup(form, {
      references: { ...ACCESS, liveReferenceSearch: false },
    })
    const select = screen.getByDisplayValue('Simple search')
    expect((select as HTMLInputElement).disabled).to.be.true
    screen.getByText('Search .bib files and Library, by citekey.')
    expect(screen.queryByRole('checkbox')).to.be.null
  })

  it('saves the search style', function () {
    setup(form)
    fireEvent.click(screen.getByDisplayValue('Advanced reference search'))
    fireEvent.click(screen.getByRole('option', { name: /Simple search/ }))
    expect(lastSavedSettings()).to.deep.equal({ referencesSearchMode: 'simple' })
  })

  it('includes or leaves out each linked reference manager', function () {
    setup(form)
    fireEvent.click(
      screen.getByLabelText('Include results from your Mendeley account')
    )
    expect(lastSavedSettings()).to.deep.equal({
      mendeley: { enabled: false, disablePersonalLibrary: false, groups: [] },
    })
  })

  it('only lists linked reference managers', function () {
    setup(form, {
      references: { ...ACCESS, linked: { zotero: true, mendeley: false } },
    })
    expect(screen.getAllByRole('checkbox')).to.have.length(1)
  })

  it('links to the account settings when none is linked', function () {
    setup(form, {
      references: { ...ACCESS, linked: { zotero: false, mendeley: false } },
    })
    expect(
      screen.getByRole('link', { name: /enable one/ }).getAttribute('href')
    ).to.equal('/user/settings#references')
  })

  it('chooses the Zotero libraries to search', async function () {
    setup(form)
    fireEvent.click(screen.getByRole('button', { name: /Zotero/ }))
    fireEvent.click(
      await screen.findByRole('menuitemcheckbox', { name: /Lab group/ })
    )
    expect(lastSavedSettings()).to.deep.equal({
      zotero: {
        enabled: true,
        disablePersonalLibrary: false,
        groups: [{ id: '42' }],
      },
    })
    fireEvent.click(
      screen.getByRole('menuitemcheckbox', { name: /Personal library/ })
    )
    expect(lastSavedSettings().zotero.disablePersonalLibrary).to.be.true
    // Without the group, the personal library is searched again
    fireEvent.click(screen.getByRole('menuitemcheckbox', { name: /Lab group/ }))
    expect(lastSavedSettings().zotero).to.deep.equal({
      enabled: true,
      disablePersonalLibrary: false,
      groups: [],
    })
  })

  it('selects the personal library when none is, and keeps it selected', async function () {
    setup(form, {
      userSettings: {
        zotero: { enabled: true, disablePersonalLibrary: true, groups: [] },
      },
    })
    const select = screen.getByRole('button', { name: /Zotero/ })
    expect(select.textContent).to.contain('Personal library')
    expect(lastSavedSettings().zotero.disablePersonalLibrary).to.be.false

    fireEvent.click(select)
    const personal = await screen.findByRole('menuitemcheckbox', {
      name: /Personal library/,
    })
    fireEvent.click(personal)
    expect(personal.getAttribute('aria-checked')).to.equal('true')
    expect(lastSavedSettings().zotero.disablePersonalLibrary).to.be.false
  })
})
