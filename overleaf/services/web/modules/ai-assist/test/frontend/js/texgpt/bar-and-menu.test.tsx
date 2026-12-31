import { expect } from 'chai'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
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

  it('takes the keyboard into the language list and back', async function () {
    let closed = 0
    let chosen: string | undefined
    render(
      <WritingToolsMenu
        actions={['translate']}
        onChoose={(_action, language) => (chosen = language)}
        onClose={() => closed++}
      />
    )
    const row = screen.getByRole('menuitem', { name: /translate/i })
    const search = () => screen.getByRole('textbox') as HTMLInputElement
    const press = (key: string) =>
      fireEvent.keyDown(document.activeElement!, { key })

    fireEvent.keyDown(row, { key: 'ArrowRight' })
    await waitFor(() => expect(document.activeElement).to.equal(search()))
    const languages = [
      ...document.querySelectorAll<HTMLElement>('.ai-texgpt-language'),
    ]
    press('ArrowUp')
    expect(document.activeElement).to.equal(languages[languages.length - 1])
    press('ArrowDown')
    expect(document.activeElement).to.equal(languages[0])
    press('ArrowLeft')
    expect(document.activeElement).to.equal(row)
    expect(screen.queryByRole('textbox')).to.equal(null)

    fireEvent.keyDown(row, { key: 'Enter' })
    await waitFor(() => expect(document.activeElement).to.equal(search()))
    press('Escape')
    expect(document.activeElement).to.equal(row)
    expect(closed).to.equal(0)

    fireEvent.keyDown(row, { key: 'ArrowRight' })
    await waitFor(() => expect(document.activeElement).to.equal(search()))
    fireEvent.change(search(), { target: { value: 'french' } })
    press('Enter')
    expect(chosen).to.equal('French')
  })

  it('opens upward above the selected text, not over it', function () {
    const proto = window.HTMLElement.prototype
    const rect = proto.getBoundingClientRect
    const height = Object.getOwnPropertyDescriptor(proto, 'offsetHeight')!
    // The button is at the bottom of the window, the text above it
    proto.getBoundingClientRect = () =>
      ({
        left: 0,
        right: 100,
        top: window.innerHeight - 60,
        bottom: window.innerHeight - 30,
      }) as DOMRect
    Object.defineProperty(proto, 'offsetHeight', {
      configurable: true,
      get: () => 200,
    })
    try {
      render(
        <WritingToolsMenu
          actions={['rephrase']}
          onChoose={() => {}}
          onClose={() => {}}
          textTop={() => window.innerHeight - 100}
        />
      )
      const menu = document.querySelector<HTMLElement>('.ai-writing-tools-menu')!
      expect(menu.style.bottom).to.equal('calc(100% + 44px)')
    } finally {
      proto.getBoundingClientRect = rect
      Object.defineProperty(proto, 'offsetHeight', height)
    }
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
        return {
          x: anchorLeft,
          y: 0,
          left: anchorLeft,
          right: anchorLeft + 220,
          width: 220,
          top: 0,
          bottom: 0,
          height: 0,
        } as DOMRect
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

    it('lays the flyout over the menu when neither side has room', async function () {
      anchorLeft = 140
      const root = document.documentElement
      Object.defineProperty(root, 'clientWidth', { configurable: true, value: 500 })
      Object.defineProperty(root, 'clientHeight', { configurable: true, value: 300 })
      try {
        const [, submenu] = openTranslate()
        await waitFor(() => expect(submenu.style.visibility).to.equal(''))
        const left = parseFloat(
          /translate\((-?[\d.]+)px/.exec(submenu.style.transform)![1]
        )
        expect(left).to.be.at.least(0)
        expect(left + 220).to.be.at.most(500)
        // Kept to the window's height, so the search box stays in view
        const height = submenu.style.getPropertyValue('--ai-floating-max-height')
        expect(parseFloat(height)).to.be.within(1, 300)
      } finally {
        delete (root as any).clientWidth
        delete (root as any).clientHeight
      }
    })
  })
})
