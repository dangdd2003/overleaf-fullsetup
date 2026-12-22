import { render } from '@testing-library/react'
import { expect } from 'chai'
import { CreateFileMode } from '../../frontend/js/entry/create-file-mode'

function exposed(references: Record<string, unknown> | undefined) {
  window.metaAttributesCache.set('ol-ExposedSettings', {
    appName: 'Overleaf',
    references,
  } as any)
}

const ACCESS = {
  linkedBibFiles: true,
  providers: { zotero: true, mendeley: true },
  linked: { zotero: false, mendeley: false },
}

// A linked mode needs the file tree providers, so only the hidden cases are here
describe('reference manager new file modes', function () {
  it('renders nothing when References is off', function () {
    exposed(undefined)
    const { container } = render(<CreateFileMode />)
    expect(container.innerHTML).to.equal('')
  })

  it('renders nothing until the account is linked', function () {
    exposed(ACCESS)
    const { container } = render(<CreateFileMode />)
    expect(container.innerHTML).to.equal('')
  })

  it('renders nothing for a linked account without linked .bib files', function () {
    exposed({
      ...ACCESS,
      linkedBibFiles: false,
      linked: { zotero: true, mendeley: true },
    })
    const { container } = render(<CreateFileMode />)
    expect(container.innerHTML).to.equal('')
  })
})
