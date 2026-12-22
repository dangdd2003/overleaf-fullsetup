import sinon from 'sinon'
import { render, screen } from '@testing-library/react'
import PdfPreviewError from '@/features/pdf-preview/components/pdf-preview-error'
import * as CompileContext from '@/shared/context/detach-compile-context'
import * as FileTreePath from '@/features/file-tree/contexts/file-tree-path'
import * as FileTreeOpen from '@/features/ide-react/context/file-tree-open-context'

describe('<PdfPreviewError/> resource-limit', function () {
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

  function renderError({ owner }: { owner: boolean }) {
    context.returns({
      isProjectOwner: owner,
      startCompile: sinon.stub(),
      lastCompileOptions: {},
      setAnimateCompileDropdownArrow: sinon.stub(),
    })
    return render(<PdfPreviewError error="resource-limit" />)
  }

  it('tells the owner that the project used too much memory', function () {
    renderError({ owner: true })
    screen.getByText('Compile stopped')
    screen.getByText(
      'Your project used more memory than the compile server allows, so the compile was stopped.'
    )
  })

  it('tells a collaborator that the project used too much memory', function () {
    renderError({ owner: false })
    screen.getByText(
      'This project used more memory than the compile server allows, so the compile was stopped.'
    )
  })
})
