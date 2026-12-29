import { expect } from 'chai'
import { fireEvent, render, screen } from '@testing-library/react'
import { TexGptPromptBar } from '../../../../frontend/js/features/ai-assist/components/texgpt/texgpt-prompt-bar'
import { GeneratorMenu } from '../../../../frontend/js/features/ai-assist/components/texgpt/texgpt-menu'
import { WritingToolsMenu } from '../../../../frontend/js/features/ai-assist/components/writing-tools/writing-tools-menu'

describe('texgpt: prompt bar and menus', function () {
  beforeEach(function () {
    document.body.innerHTML = ''
  })

  it('sends on Enter, keeps Shift+Enter for new lines, and stops while running', function () {
    const calls: string[] = []
    const bar = (running: boolean) => (
      <TexGptPromptBar
        value="Make a table"
        placeholder="Ask"
        running={running}
        onChange={() => {}}
        onSend={() => calls.push('send')}
        onStop={() => calls.push('stop')}
      />
    )
    const { rerender } = render(bar(false))
    const input = screen.getByPlaceholderText('Ask')
    expect(document.activeElement).to.equal(input)
    fireEvent.keyDown(input, { key: 'Enter', shiftKey: true })
    expect(calls).to.deep.equal([])
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(calls).to.deep.equal(['send'])
    rerender(bar(true))
    fireEvent.click(screen.getByRole('button', { name: 'Stop (Esc)' }))
    expect(calls).to.deep.equal(['send', 'stop'])
  })

  it('cannot send a blank prompt', function () {
    render(
      <TexGptPromptBar
        value="   "
        placeholder="Ask"
        running={false}
        onChange={() => {}}
        onSend={() => {}}
        onStop={() => {}}
      />
    )
    expect(
      (screen.getByRole('button', { name: 'Send' }) as HTMLButtonElement).disabled
    ).to.equal(true)
  })

  it('lists the three generators', function () {
    const chosen: string[] = []
    render(<GeneratorMenu onChoose={id => chosen.push(id)} />)
    expect(
      screen
        .getAllByRole('menuitem')
        .map(
          item =>
            item.querySelector('.ai-texgpt-menu-item-label')?.textContent ??
            item.textContent
        )
    ).to.deep.equal([
      'Title Generator',
      'Abstract Generator',
      'Keywords Generator',
    ])
    fireEvent.click(screen.getByRole('menuitem', { name: 'Keywords Generator' }))
    expect(chosen).to.deep.equal(['keywords'])
  })

  it('renders the writing tools list inline without taking the focus', function () {
    render(
      <>
        <input aria-label="bar" autoFocus />
        <WritingToolsMenu
          inline
          actions={['rephrase']}
          onChoose={() => {}}
          onClose={() => {}}
        />
      </>
    )
    expect(document.activeElement?.getAttribute('aria-label')).to.equal('bar')
    expect(document.querySelector('.ai-writing-tools-menu-inline')).to.not.equal(null)
  })

  describe('in a narrow window', function () {
    const proto = window.HTMLElement.prototype
    let originalRect: typeof proto.getBoundingClientRect
    let originalWidth: PropertyDescriptor | undefined
    let originalInnerWidth: number
    let anchorLeft = 0

    beforeEach(function () {
      originalInnerWidth = window.innerWidth
      originalRect = proto.getBoundingClientRect
      originalWidth = Object.getOwnPropertyDescriptor(proto, 'offsetWidth')
      Object.defineProperty(window, 'innerWidth', {
        configurable: true,
        value: 500,
      })
      proto.getBoundingClientRect = function () {
        return { left: anchorLeft, right: anchorLeft + 220, top: 0, bottom: 0 } as DOMRect
      }
      Object.defineProperty(proto, 'offsetWidth', {
        configurable: true,
        get: () => 220,
      })
    })

    afterEach(function () {
      Object.defineProperty(window, 'innerWidth', {
        configurable: true,
        value: originalInnerWidth,
      })
      proto.getBoundingClientRect = originalRect
      Object.defineProperty(proto, 'offsetWidth', originalWidth!)
    })

    const openTranslate = () => {
      render(
        <WritingToolsMenu
          actions={['translate']}
          onChoose={() => {}}
          onClose={() => {}}
        />
      )
      fireEvent.click(screen.getByRole('menuitem', { name: /translate/i }))
      return [
        document.querySelector<HTMLElement>('.ai-writing-tools-menu')!,
        document.querySelector<HTMLElement>('.ai-texgpt-submenu')!,
      ]
    }

    it('keeps the menu inside the window', function () {
      anchorLeft = 400
      const [menu] = openTranslate()
      // 500 - 8 margin - 220 wide = 272, from an anchor at 400
      expect(parseFloat(menu.style.left)).to.be.below(-100)
    })

    it('lays the flyout over the menu when neither side has room', function () {
      anchorLeft = 140
      const [, submenu] = openTranslate()
      const left = anchorLeft + parseFloat(submenu.style.left)
      expect(left).to.be.at.least(0)
      expect(left + 220).to.be.at.most(500)
    })
  })
})
