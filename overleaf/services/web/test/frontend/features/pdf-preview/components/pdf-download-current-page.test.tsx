import { fireEvent, render, screen } from '@testing-library/react'
import { expect } from 'chai'
import sinon from 'sinon'
import PdfHybridDownloadButton from '@/features/pdf-preview/components/pdf-hybrid-download-button'
import { DetachCompileContext } from '@/shared/context/detach-compile-context'
import { EditorProviders } from '../../../helpers/editor-providers'

describe('<PdfHybridDownloadButton /> in Current page mode', function () {
  afterEach(function () {
    sinon.restore()
  })

  function renderButton(currentPageMode: boolean) {
    const wholeDocumentReady = sinon.stub().resolves('/download/whole.pdf')
    render(
      <EditorProviders>
        <DetachCompileContext.Provider
          value={
            {
              pdfDownloadUrl: '/download/shown.pdf',
              currentPageMode,
              wholeDocumentReady,
            } as any
          }
        >
          <PdfHybridDownloadButton />
        </DetachCompileContext.Provider>
      </EditorProviders>
    )
    return wholeDocumentReady
  }

  it('finishes the whole document, then downloads it', async function () {
    const clicked: string[] = []
    sinon
      .stub(window.HTMLAnchorElement.prototype, 'click')
      .callsFake(function (this: HTMLAnchorElement) {
        clicked.push(this.getAttribute('href')!)
      })
    const ready = renderButton(true)

    const notPrevented = fireEvent.click(
      screen.getByLabelText('Download PDF')
    )
    await Promise.resolve()

    expect(notPrevented).to.equal(false)
    expect(ready).to.have.been.calledOnce
    expect(clicked).to.deep.equal(['/download/whole.pdf'])
  })

  it('is a plain link with the mode off', function () {
    const ready = renderButton(false)
    const link = screen.getByLabelText('Download PDF')

    expect(link.getAttribute('href')).to.equal('/download/shown.pdf')
    expect(fireEvent.click(link)).to.equal(true)
    expect(ready).not.to.have.been.called
  })
})
