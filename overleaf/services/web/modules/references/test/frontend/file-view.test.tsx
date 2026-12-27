import { fireEvent, render, screen } from '@testing-library/react'
import { expect } from 'chai'
import {
  TPRFileViewInfo,
  TPRFileViewNotOriginalImporter,
  TPRFileViewRefreshButton,
  TPRFileViewRefreshError,
} from '../../frontend/js/entry/file-view'

function file(linkedFileData?: Record<string, unknown>) {
  return {
    _id: 'file-1',
    id: 'file-1',
    name: 'refs.bib',
    type: 'file',
    selected: false,
    hash: 'abc',
    created: '2026-01-02T10:00:00.000Z',
    linkedFileData,
  } as any
}

const zoteroFile = (importerId: string) =>
  file({ provider: 'zotero', importer_id: importerId })

describe('reference file view', function () {
  beforeEach(function () {
    window.metaAttributesCache.set('ol-user_id', 'user-1')
  })

  describe('files that are not from a reference manager', function () {
    it('shows nothing extra and keeps the refresh button enabled', function () {
      const plain = file({ provider: 'url', url: 'https://example.com/a.bib' })
      const { container } = render(
        <>
          <TPRFileViewInfo file={plain} />
          <TPRFileViewNotOriginalImporter file={plain} />
        </>
      )
      expect(container.innerHTML).to.equal('')

      const refreshFile = (value: boolean | null) => refreshed.push(value)
      const refreshed: Array<boolean | null> = []
      render(
        <TPRFileViewRefreshButton
          file={plain}
          refreshFile={refreshFile}
          refreshing={false}
        />
      )
      const button = screen.getByRole('button', { name: 'Refresh' })
      expect(button.hasAttribute('disabled')).to.be.false
      fireEvent.click(button)
      expect(refreshed).to.deep.equal([null])
    })

    it('keeps the upstream error text for other providers', function () {
      render(
        <TPRFileViewRefreshError
          file={file({ provider: 'url', url: 'https://example.com' })}
          refreshError="boom"
        />
      )
      screen.getByText('Access Denied: boom')
    })
  })

  describe('Zotero files', function () {
    it('says when and from where the file was imported', function () {
      render(<TPRFileViewInfo file={zoteroFile('user-1')} />)
      screen.getByText(/Imported from Zotero at/)
    })

    it('writes the date in the page language', function () {
      window.metaAttributesCache.set('ol-i18n', { currentLangCode: 'vi' })
      const { container } = render(
        <TPRFileViewInfo file={zoteroFile('user-1')} />
      )
      expect(container.textContent).to.contain('thg 1, 2026')
    })

    it('lets the importer refresh and reindex references', function () {
      const refreshed: Array<boolean | null> = []
      render(
        <TPRFileViewRefreshButton
          file={zoteroFile('user-1')}
          refreshFile={value => refreshed.push(value)}
          refreshing={false}
        />
      )
      fireEvent.click(screen.getByRole('button', { name: 'Refresh' }))
      expect(refreshed).to.deep.equal([true])
    })

    it('disables refresh and explains it for another user', function () {
      const { container } = render(
        <>
          <TPRFileViewRefreshButton
            file={zoteroFile('someone-else')}
            refreshFile={() => {}}
            refreshing={false}
          />
          <TPRFileViewNotOriginalImporter file={zoteroFile('someone-else')} />
        </>
      )
      expect(
        screen.getByRole('button', { name: 'Refresh' }).hasAttribute('disabled')
      ).to.be.true
      expect(container.textContent).to.contain(
        'Only the person who imported this file can refresh it.'
      )
    })

    it('does not explain anything to the importer', function () {
      const { container } = render(
        <TPRFileViewNotOriginalImporter file={zoteroFile('user-1')} />
      )
      expect(container.innerHTML).to.equal('')
    })

    it('asks for a relink when the access expired', function () {
      render(
        <TPRFileViewRefreshError
          file={zoteroFile('user-1')}
          refreshError="relink"
        />
      )
      screen.getByText('Zotero token expired, please re-link your account')
    })

    it('shows the rate limit message', function () {
      render(
        <TPRFileViewRefreshError
          file={zoteroFile('user-1')}
          refreshError="rate_limited"
        />
      )
      screen.getByText(
        'Your reference provider is temporarily rate limited. Please try again later.'
      )
    })
  })
})
