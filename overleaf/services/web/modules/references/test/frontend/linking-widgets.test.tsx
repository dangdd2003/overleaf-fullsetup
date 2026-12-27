import { fireEvent, render, screen } from '@testing-library/react'
import { expect } from 'chai'
import { ZoteroLinkingWidget } from '../../frontend/js/entry/zotero-linking-widget'
import { MendeleyLinkingWidget } from '../../frontend/js/entry/mendeley-linking-widget'
import { UserSettingsProvider } from '@/shared/context/user-settings-context'

function exposed(references: Record<string, unknown> | undefined) {
  window.metaAttributesCache.set('ol-ExposedSettings', {
    appName: 'Overleaf',
    references,
  } as any)
}

const ACCESS = {
  accountLinking: true,
  library: true,
  librarySync: false,
  linkedBibFiles: true,
  citeAutocomplete: true,
  referencePicker: true,
  liveReferenceSearch: false,
  visualBibEditor: true,
  librarySizeBytes: 0,
  providers: { zotero: true, mendeley: false },
  linked: { zotero: false, mendeley: false },
}

describe('reference linking widgets', function () {
  it('renders nothing when the site has no References access', function () {
    exposed(undefined)
    const { container } = render(<ZoteroLinkingWidget />)
    expect(container.innerHTML).to.equal('')
  })

  it('renders nothing when account linking is off', function () {
    exposed({ ...ACCESS, accountLinking: false })
    const { container } = render(<ZoteroLinkingWidget />)
    expect(container.innerHTML).to.equal('')
  })

  it('renders nothing for a provider that is not configured', function () {
    exposed(ACCESS)
    const { container } = render(<MendeleyLinkingWidget />)
    expect(container.innerHTML).to.equal('')
  })

  it('offers to link when the account is not linked', function () {
    exposed(ACCESS)
    render(<ZoteroLinkingWidget />)
    const link = screen.getByRole('link', { name: /Link/ })
    expect(link.getAttribute('href')).to.equal('/auth/zotero/oauth')
    expect(screen.queryByText('Connected')).to.be.null
  })

  it('offers to unlink after confirmation when the account is linked', function () {
    exposed({ ...ACCESS, linked: { zotero: true, mendeley: false } })
    render(
      <UserSettingsProvider>
        <ZoteroLinkingWidget />
      </UserSettingsProvider>
    )
    expect(screen.getByText('Connected')).to.exist
    expect(screen.queryByRole('link', { name: /Link/ })).to.be.null
    fireEvent.click(screen.getByRole('button', { name: /Unlink/ }))
    return screen
      .findByText(
        'Warning: When you unlink your account from this provider you will not be able to import references into your projects.'
      )
      .then(() => {
        const form = document.querySelector('form[action="/auth/zotero/unlink"]')
        expect(form).to.not.be.null
      })
  })
})
