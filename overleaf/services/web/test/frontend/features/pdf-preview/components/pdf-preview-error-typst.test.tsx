import { readFileSync } from 'node:fs'
import path from 'node:path'
import { expect } from 'chai'
import sinon from 'sinon'
import { render, screen } from '@testing-library/react'
import PdfPreviewError from '@/features/pdf-preview/components/pdf-preview-error'
import PdfLogEntry from '@/features/pdf-preview/components/pdf-log-entry'
import * as CompileContext from '@/shared/context/detach-compile-context'
import * as FileTreePath from '@/features/file-tree/contexts/file-tree-path'
import * as FileTreeOpen from '@/features/ide-react/context/file-tree-open-context'
import parseTypstLog from '../../../../../frontend/js/ide/log-parser/typst-log-parser'

describe('logs of a Typst project without a PDF', function () {
  let context: sinon.SinonStub

  beforeEach(function () {
    context = sinon.stub(CompileContext, 'useDetachCompileContext')
    sinon.stub(FileTreePath, 'useFileTreePathContext').returns({
      findEntityByPath: sinon.stub().returns(null),
    } as any)
    sinon.stub(FileTreeOpen, 'useFileTreeOpenContext').returns({
      openEntity: sinon.stub(),
    } as any)
  })

  afterEach(function () {
    sinon.restore()
  })

  it('gives the reasons of Typst, not those of LaTeX', function () {
    context.returns({ isTypstProject: true } as any)
    render(<PdfPreviewError error="failure" />)
    screen.getByText(/This compile didn’t produce a PDF/)
    screen.getByText(/There is an error in the Typst code/)
    screen.getByText('output.pdf')
    expect(screen.queryByText(/LaTeX/)).to.equal(null)
  })

  it('keeps the reasons of LaTeX for the other compilers', function () {
    context.returns({ isTypstProject: false } as any)
    render(<PdfPreviewError error="failure" />)
    screen.getByText(/There is an unrecoverable LaTeX error/)
    expect(screen.queryByText(/Typst/)).to.equal(null)
  })

  it('says what to do about each message of clsi', function () {
    context.returns({ isTypstProject: true } as any)
    const clsi = readFileSync(
      path.join(
        __dirname,
        '../../../../../../clsi/app/js/LatexRunner.js'
      ),
      'utf8'
    )
    const messages = [...clsi.matchAll(/['"]error: (.+?)(?:\\n'|")/g)].map(
      match => match[1]
    )
    expect(messages).to.have.length(3)

    for (const message of messages) {
      const [entry] = parseTypstLog(`error: ${message}\n`).errors
      const { container, unmount } = render(
        <PdfLogEntry
          level="error"
          headerTitle={entry.message}
          ruleId={entry.ruleId}
        />
      )
      const content = container.querySelector('.log-entry-formatted-content')
      expect(content?.textContent, message).to.match(/in the settings/)
      unmount()
    }
  })
})
