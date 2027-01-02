import { expect } from 'chai'
import sinon from 'sinon'
import { fireEvent, render, screen } from '@testing-library/react'
import PdfCompileButton from '@/features/pdf-preview/components/pdf-compile-button'
import DetachCompileButton from '@/features/pdf-preview/components/detach-compile-button'
import * as CompileContext from '@/shared/context/detach-compile-context'
import * as LayoutContext from '@/shared/context/layout-context'
import * as CommandProvider from '@/features/ide-react/hooks/use-command-provider'
import * as StopOnFirstError from '@/shared/hooks/use-stop-on-first-error'
import * as eventTracking from '@/infrastructure/event-tracking'

// the items of the dropdown without Current page
const ITEMS = [
  'On',
  'Off',
  'Normal',
  'Fast [draft]',
  'Check syntax before compile',
  'Don’t check syntax',
  'Stop on first error',
  'Try to compile despite errors',
  'Stop compilation',
  'Recompile from scratch',
]

describe('<PdfCompileButton/>', function () {
  let context: any
  let commands: any[]

  beforeEach(function () {
    context = {
      autoCompile: true,
      compiling: false,
      currentPageMode: false,
      draft: false,
      hasChanges: false,
      stopOnFirstError: false,
      stopOnValidationError: true,
      isNetworkStalled: false,
      setAutoCompile: sinon.stub(),
      setCurrentPageMode: sinon.stub(),
      setDraft: sinon.stub(),
      setStopOnFirstError: sinon.stub(),
      setStopOnValidationError: sinon.stub(),
      startCompile: sinon.stub(),
      stopCompile: sinon.stub(),
      recompileFromScratch: sinon.stub(),
    }
    sinon
      .stub(CompileContext, 'useDetachCompileContext')
      .callsFake(() => context)
    sinon.stub(StopOnFirstError, 'useStopOnFirstError').returns({
      enableStopOnFirstError: sinon.stub(),
      disableStopOnFirstError: sinon.stub(),
    })
    sinon.stub(LayoutContext, 'useLayoutContext').returns({} as any)
    sinon
      .stub(CommandProvider, 'useCommandProvider')
      .callsFake((factory: () => any) => {
        commands = factory()
      })
    sinon.stub(eventTracking, 'sendMB')
  })

  afterEach(function () {
    sinon.restore()
  })

  function renderButton({ available = true }: { available?: boolean } = {}) {
    context.currentPageCompileAvailable = available
    render(<PdfCompileButton />)
    fireEvent.click(
      screen.getByRole('button', { name: 'Toggle compile options menu' })
    )
  }

  const itemTexts = () =>
    screen
      .getAllByRole('menuitem')
      .map(item =>
        item.textContent
          ?.replace(/^check|check$/g, '')
          .replace(/\s+/g, ' ')
          .trim()
      )

  const item = (name: RegExp) => screen.getByRole('menuitem', { name })
  const isChecked = (name: RegExp) =>
    item(name).querySelector('.dropdown-item-trailing-icon') !== null

  it('is unchanged when current page compile is not available', function () {
    renderButton({ available: false })

    expect(itemTexts()).to.deep.equal(ITEMS)
    expect(screen.queryByText('Current page')).to.be.null
    screen.getByRole('button', { name: 'Recompile' })
    expect(commands[0].label).to.equal('Recompile')
  })

  it('adds Current page as the last compile mode, with Normal checked', function () {
    renderButton()

    const texts = itemTexts()
    expect(texts).to.have.length(ITEMS.length + 1)
    expect(texts[2]).to.equal('Normal')
    expect(texts[3]).to.equal('Fast [draft]')
    expect(texts[4]).to.match(/^Current page/)
    expect(isChecked(/^Normal/)).to.be.true
    expect(isChecked(/^Current page/)).to.be.false
    screen.getByText(
      'Faster. Compiles just the pages you’re viewing.'
    )
  })

  it('has no LaTeX-only choices for a Typst project', function () {
    context.isTypstProject = true
    renderButton({ available: false })

    expect(itemTexts()).to.deep.equal([
      'On',
      'Off',
      'Normal',
      'Fast [draft]',
      'Stop compilation',
      'Recompile from scratch',
    ])
  })

  it('switches the mode', function () {
    renderButton()

    fireEvent.click(item(/^Current page/))
    expect(context.setDraft).to.have.been.calledOnceWith(false)
    expect(context.setCurrentPageMode).to.have.been.calledOnceWith(true)
  })

  it('goes back to Normal from Current page', function () {
    context.currentPageMode = true
    renderButton()

    fireEvent.click(item(/^Normal/))
    expect(context.setDraft).to.have.been.calledOnceWith(false)
    expect(context.setCurrentPageMode).to.have.been.calledOnceWith(false)
  })

  it('compiles the page in Current page mode', function () {
    context.currentPageMode = true
    renderButton()

    expect(isChecked(/^Current page/)).to.be.true
    expect(isChecked(/^Normal/)).to.be.false
    expect(screen.queryByRole('button', { name: 'Recompile' })).to.be.null
    fireEvent.click(screen.getByRole('button', { name: 'Compile page' }))
    expect(context.startCompile).to.have.been.calledOnceWithExactly()
    expect(commands[0].label).to.equal('Compile page')
    commands[0].handler()
    expect(context.startCompile).to.have.been.calledTwice
  })

  it('uses the same text on the detached button', function () {
    context.currentPageMode = true
    render(<DetachCompileButton />)

    fireEvent.click(screen.getByRole('button', { name: 'Compile page' }))
    expect(context.startCompile).to.have.been.calledOnce
  })
})
