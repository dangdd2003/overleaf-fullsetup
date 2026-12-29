import { expect } from 'chai'
import sinon from 'sinon'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import {
  MarkdownContent,
  copyTextToClipboard,
} from '../../../../../frontend/js/features/ai-assist/components/agent/markdown-content'
import { holdBackIncomplete } from '../../../../../frontend/js/features/ai-assist/hooks/use-stream-reveal'
import { resetDocumentFocus } from '../../helpers/document-focus'

describe('MarkdownContent', function () {
  // copyTextToClipboard focuses a textarea and removes it again. The removal
  // leaves jsdom reporting document.hasFocus() as true for later tests.
  afterEach(function () {
    resetDocumentFocus()
  })

  it('renders bold, italic, and paragraphs', function () {
    const { container } = render(
      <MarkdownContent content="This is **bold** and *italic* text." />
    )

    expect(container.querySelector('strong')?.textContent).to.equal('bold')
    expect(container.querySelector('em')?.textContent).to.equal('italic')
    expect(container.querySelector('p')).to.exist
  })

  it('shows a managed hint for a generated code action and cleans it up on replacement', async function () {
    // jsdom-global doesn't expose the ShadowRoot constructor Bootstrap checks.
    const original = Object.getOwnPropertyDescriptor(globalThis, 'ShadowRoot')
    Object.defineProperty(globalThis, 'ShadowRoot', { configurable: true, value: window.ShadowRoot })
    try {
      const { container, rerender } = render(<MarkdownContent content={'```tex\nx\n```'} />)
      const button = container.querySelector<HTMLButtonElement>('.ai-assist-code-copy-btn')!
      expect(button.hasAttribute('title')).to.equal(false)
      fireEvent.focusIn(button)
      const hint = await screen.findByRole('tooltip')
      expect(hint.textContent).to.equal(button.dataset.bsTitle)
      fireEvent.keyDown(button, { key: 'Escape' })
      await waitFor(() => expect(screen.queryByRole('tooltip')).to.equal(null))
      fireEvent.focusOut(button)
      fireEvent.mouseOver(button)
      await screen.findByRole('tooltip')
      rerender(<MarkdownContent content="Plain text" />)
      expect(screen.queryByRole('tooltip')).to.equal(null)
    } finally {
      if (original) Object.defineProperty(globalThis, 'ShadowRoot', original)
      else Reflect.deleteProperty(globalThis, 'ShadowRoot')
    }
  })

  it('renders inline code and code blocks', function () {
    const md = [
      'Here is `\\section{intro}`:',
      '```latex',
      '\\section{Conclusion}',
      '\\label{sec:conclusion}',
      '```',
    ].join('\n')

    const { container } = render(<MarkdownContent content={md} />)

    const inlineCode = container.querySelector('p > code')
    expect(inlineCode?.textContent).to.equal('\\section{intro}')

    const root = container.querySelector('.ai-assist-markdown') as HTMLElement
    expect(root?.style.getPropertyValue('--editor-bg')).to.exist
    expect(root?.style.getPropertyValue('--gutter-bg')).to.exist

    const pre = container.querySelector('pre')
    expect(pre).to.exist
    const blockCode = pre?.querySelector('code')
    expect(blockCode?.className).to.contain('language-latex')
    expect(blockCode?.textContent).to.contain('\\section{Conclusion}')

    const lines = container.querySelectorAll('.ai-assist-code-line')
    expect(lines).to.have.length(2)
    const lineNums = container.querySelectorAll('.ai-assist-code-line-num')
    expect(lineNums).to.have.length(2)
    expect(lineNums[0].textContent).to.equal('1')
    expect(lineNums[1].textContent).to.equal('2')
    const lineContents = container.querySelectorAll('.ai-assist-code-line-content')
    expect(lineContents[0].textContent).to.contain('\\section{Conclusion}')
    expect(lineContents[1].textContent).to.contain('\\label{sec:conclusion}')
  })

  it('renders ordered and unordered lists', function () {
    const md = ['- Item A', '- Item B', '1. First', '2. Second'].join('\n')
    const { container } = render(<MarkdownContent content={md} />)

    expect(container.querySelectorAll('ul > li')).to.have.length(2)
    expect(container.querySelectorAll('ol > li')).to.have.length(2)
  })

  it('adds target="_blank" and rel to links', function () {
    const { container } = render(
      <MarkdownContent content="[Overleaf](https://www.overleaf.com)" />
    )

    const link = container.querySelector('a')
    expect(link).to.exist
    expect(link?.getAttribute('href')).to.equal('https://www.overleaf.com')
    expect(link?.getAttribute('target')).to.equal('_blank')
    expect(link?.getAttribute('rel')).to.equal('noreferrer noopener')
  })

  it('resolves relative URLs against baseUrl to valid external links', function () {
    const { container } = render(
      <MarkdownContent
        content="[Hanoi](/wiki/Hanoi) and [Section](#early_life)"
        baseUrl="https://en.wikipedia.org/wiki/Test_Page"
      />
    )

    const links = container.querySelectorAll('a')
    expect(links).to.have.length(2)
    expect(links[0].getAttribute('href')).to.equal(
      'https://en.wikipedia.org/wiki/Hanoi'
    )
    expect(links[0].getAttribute('target')).to.equal('_blank')
    expect(links[0].getAttribute('rel')).to.equal('noreferrer noopener')

    expect(links[1].getAttribute('href')).to.equal(
      'https://en.wikipedia.org/wiki/Test_Page#early_life'
    )
  })

  it('sanitizes malicious script tags and event handlers', function () {
    const malicious =
      'Hello <script>alert("xss")</script><img src="x" onerror="alert(1)">'
    const { container } = render(<MarkdownContent content={malicious} />)

    expect(container.querySelector('script')).to.not.exist
    expect(container.querySelector('img')).to.not.exist
    expect(container.textContent).to.contain('Hello')
  })

  it('shows inline code as written, and never as markup', function () {
    const { container } = render(
      <MarkdownContent
        content={'`a < "b" & c` and `<img src=x onerror=alert(1)>` and `&lt;b&gt;`'}
      />
    )
    const codes = [...container.querySelectorAll('code')].map(
      code => code.textContent
    )
    expect(codes).to.deep.equal([
      'a < "b" & c',
      '<img src=x onerror=alert(1)>',
      '&lt;b&gt;',
    ])
    expect(container.querySelector('img')).to.equal(null)
  })

  it('renders nothing for empty or null content', function () {
    const { container } = render(<MarkdownContent content="" />)
    expect(container.firstChild).to.be.null
  })

  it('renders markdown tables with wrapper and headers', function () {
    const md = [
      '| Section | Statement | Suggested citation type |',
      '| :--- | :--- | :--- |',
      '| Contributions | "Novel algorithm" | Theoretical |',
    ].join('\n')

    const { container } = render(<MarkdownContent content={md} />)

    expect(container.querySelector('.ai-assist-table-wrapper')).to.exist
    expect(container.querySelector('table')).to.exist
    expect(container.querySelectorAll('th')).to.have.length(3)
    expect(container.querySelectorAll('td')).to.have.length(3)
    expect(container.querySelector('th')?.textContent).to.equal('Section')
    expect(container.querySelector('td')?.textContent).to.equal('Contributions')
  })

  it('renders a copy button on code blocks that sends code to device clipboard', async function () {
    const md = [
      '```latex',
      '\\begin{equation}',
      '  E = mc^2',
      '\\end{equation}',
      '```',
    ].join('\n')

    const writeTextStub = sinon.stub().resolves()
    const originalClipboard = (navigator as any).clipboard
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: writeTextStub },
      configurable: true,
      writable: true,
    })

    try {
      const { container } = render(<MarkdownContent content={md} />)

      const block = container.querySelector('.ai-assist-code-block')
      expect(block).to.exist

      const langSpan = block?.querySelector('.ai-assist-code-lang')
      expect(langSpan?.textContent).to.equal('latex')

      const copyBtn = block?.querySelector(
        '.ai-assist-code-copy-btn'
      ) as HTMLButtonElement
      expect(copyBtn).to.exist
      expect(copyBtn.querySelector('.ai-assist-icon-copy')).to.exist
      expect(copyBtn.querySelector('.ai-assist-icon-check')).to.exist
      expect(copyBtn.textContent).to.contain('Copy')

      fireEvent.click(copyBtn)

      // Wait for promise resolution
      await new Promise(r => setTimeout(r, 10))

      expect(writeTextStub.calledOnce).to.be.true
      expect(writeTextStub.firstCall.args[0]).to.contain('E = mc^2')
      expect(writeTextStub.firstCall.args[0]).to.contain('\\begin{equation}')

      expect(copyBtn.classList.contains('is-copied')).to.be.true
      expect(copyBtn.textContent).to.contain('Copied!')
    } finally {
      Object.defineProperty(navigator, 'clipboard', {
        value: originalClipboard,
        configurable: true,
        writable: true,
      })
    }
  })

  it('copyTextToClipboard falls back when navigator.clipboard fails', async function () {
    const originalClipboard = (navigator as any).clipboard
    Object.defineProperty(navigator, 'clipboard', {
      value: undefined,
      configurable: true,
      writable: true,
    })

    const originalExecCommand = (document as any).execCommand
    const execCommandStub = sinon.stub().returns(true)
    ;(document as any).execCommand = execCommandStub

    try {
      const res = await copyTextToClipboard('\\section{Test}')
      expect(res).to.be.true
      expect(execCommandStub.calledWith('copy')).to.be.true
    } finally {
      ;(document as any).execCommand = originalExecCommand
      Object.defineProperty(navigator, 'clipboard', {
        value: originalClipboard,
        configurable: true,
        writable: true,
      })
    }
  })

  it('renders display math equations as human readable formulas instead of raw code', function () {
    const md = [
      'The Fourier transform is:',
      '$$\\hat{f}(\\xi) = \\int_{-\\infty}^{\\infty} f(t) e^{-2\\pi i t \\xi} , dt$$',
    ].join('\n')

    const { container } = render(<MarkdownContent content={md} />)

    expect(container.textContent).to.not.contain('$$\\hat{f}(\\xi)')
    const katexDisplay = container.querySelector('.katex-display')
    expect(katexDisplay).to.exist
    expect(katexDisplay?.querySelector('.katex-html')).to.exist
  })

  it('renders inline math and bracket/environment delimiters with KaTeX', function () {
    const md = [
      'Inline formula $E = mc^2$ and parenthesized \\( \\alpha + \\beta \\).',
      'Bracket style:',
      '\\[ \\sum_{k=1}^n k = \\frac{n(n+1)}{2} \\]',
      'Environment style:',
      '\\begin{equation}',
      '  a^2 + b^2 = c^2',
      '\\end{equation}',
    ].join('\n')

    const { container } = render(<MarkdownContent content={md} />)

    expect(container.textContent).to.not.contain('$E = mc^2$')
    expect(container.textContent).to.not.contain('\\[')
    expect(container.querySelectorAll('.katex')).to.have.length.at.least(3)
  })

  it('renders markdown task list checkboxes', function () {
    const md = ['- [ ] Pending item', '- [x] Completed item'].join('\n')

    const { container } = render(<MarkdownContent content={md} />)

    const checkboxes = container.querySelectorAll('input[type="checkbox"]')
    expect(checkboxes).to.have.length(2)
    expect((checkboxes[0] as HTMLInputElement).checked).to.be.false
    expect((checkboxes[1] as HTMLInputElement).checked).to.be.true
    expect((checkboxes[0] as HTMLInputElement).disabled).to.be.true
  })

  it('renders an insert button on code blocks that dispatches insertion events', function () {
    const md = [
      '```latex',
      '\\begin{table}',
      '  \\caption{Sample}',
      '\\end{table}',
      '```',
    ].join('\n')

    let snippetEvent: any = null
    let symbolEventCount = 0

    const snippetListener = (e: any) => {
      snippetEvent = e.detail
    }
    const symbolListener = () => {
      symbolEventCount++
    }

    window.addEventListener('aiAssist:insertSnippet', snippetListener)
    window.addEventListener('editor:insert-symbol', symbolListener)

    try {
      const { container } = render(<MarkdownContent content={md} />)

      const insertBtn = container.querySelector(
        '.ai-assist-code-insert-btn'
      ) as HTMLButtonElement
      expect(insertBtn).to.exist
      expect(insertBtn.textContent).to.contain('Insert')

      fireEvent.click(insertBtn)

      expect(snippetEvent).to.deep.equal({
        text: '\\begin{table}\n  \\caption{Sample}\n\\end{table}',
      })
      // Must not dispatch editor:insert-symbol to avoid duplicate insertion in CodeMirror
      expect(symbolEventCount).to.equal(0)
      expect(insertBtn.classList.contains('is-inserted')).to.be.true
      expect(insertBtn.textContent).to.contain('Inserted!')
    } finally {
      window.removeEventListener('aiAssist:insertSnippet', snippetListener)
      window.removeEventListener('editor:insert-symbol', symbolListener)
    }
  })

  it('renders an insert button on markdown tables and converts to LaTeX on click', function () {
    const md = [
      '| Section | Claim | Suggested Citation |',
      '| :--- | :--- | :--- |',
      '| Intro | Transformers | Vaswani et al. |',
      '| Method | LSTMs | Hochreiter |',
    ].join('\n')

    let snippetEvent: any = null
    const snippetListener = (e: any) => {
      snippetEvent = e.detail
    }
    window.addEventListener('aiAssist:insertSnippet', snippetListener)

    try {
      const { container } = render(<MarkdownContent content={md} />)

      const tableInsertBtn = container.querySelector(
        '.ai-assist-table-insert-btn'
      ) as HTMLButtonElement
      expect(tableInsertBtn).to.exist
      expect(tableInsertBtn.textContent).to.contain('Insert')

      fireEvent.click(tableInsertBtn)

      expect(snippetEvent).to.exist
      expect(snippetEvent.text).to.contain('\\begin{table}[htbp]')
      expect(snippetEvent.text).to.contain('\\begin{tabular}{lll}')
      expect(snippetEvent.text).to.contain('Transformers')
      expect(snippetEvent.text).to.contain('Vaswani et al.')
      expect(snippetEvent.text).to.contain('\\bottomrule')

      expect(tableInsertBtn.classList.contains('is-inserted')).to.be.true
      expect(tableInsertBtn.textContent).to.contain('Inserted!')
    } finally {
      window.removeEventListener('aiAssist:insertSnippet', snippetListener)
    }
  })

  it('detects mentioned files in AI responses and opens them on click or enter', function () {
    const md =
      'That text is located in sections/discussion.tex under the subsection "The Emergence of Heuristics". Also see main.tex:42 and references.bib.'

    const openFileStub = sinon.stub()
    const { container } = render(
      <MarkdownContent content={md} onOpenFile={openFileStub} />
    )

    const fileButtons = container.querySelectorAll<HTMLButtonElement>(
      '.ai-assist-file-mention'
    )
    expect(fileButtons).to.have.length(3)

    expect(fileButtons[0].getAttribute('data-path')).to.equal(
      'sections/discussion.tex'
    )
    expect(fileButtons[1].getAttribute('data-path')).to.equal('main.tex')
    expect(fileButtons[1].getAttribute('data-line')).to.equal('42')
    expect(fileButtons[2].getAttribute('data-path')).to.equal('references.bib')

    // Click on sections/discussion.tex
    fireEvent.click(fileButtons[0])
    expect(openFileStub.calledOnce).to.be.true
    expect(openFileStub.firstCall.args[0]).to.equal('sections/discussion.tex')
    expect(openFileStub.firstCall.args[1]).to.be.undefined

    // Press Enter on main.tex:42
    fireEvent.keyDown(fileButtons[1], { key: 'Enter' })
    expect(openFileStub.calledTwice).to.be.true
    expect(openFileStub.secondCall.args[0]).to.equal('main.tex')
    expect(openFileStub.secondCall.args[1]).to.equal(42)
  })

  it('renders file mentions as clean inline link buttons without svg icons', function () {
    const md = 'Check out main.tex and src/table.tex:15 for details.'
    const { container } = render(<MarkdownContent content={md} />)

    const fileMentions = container.querySelectorAll('.ai-assist-file-mention')
    expect(fileMentions).to.have.length(2)

    fileMentions.forEach(mention => {
      expect(mention.querySelector('svg')).to.not.exist
      expect(mention.querySelector('.ai-assist-file-icon')).to.not.exist
    })

    expect(fileMentions[0].textContent).to.equal('main.tex')
    expect(fileMentions[1].textContent).to.equal('src/table.tex:15')
  })

  it('reveals live text progressively, fading in the new words', async function () {
    const { container } = render(
      <MarkdownContent
        content="First clause, second clause. Still arriving"
        isLive={true}
      />
    )

    expect(container.textContent).to.not.contain('Still')
    await waitFor(() =>
      expect(container.textContent).to.contain('second clause.')
    )
    const markdown = container.querySelector('.ai-assist-markdown')
    expect(markdown?.classList.contains('is-streaming')).to.be.true
    expect(
      container.querySelectorAll('.ai-assist-stream-fade').length
    ).to.be.greaterThan(0)
    expect(container.querySelector('.ai-assist-stream-word')).to.not.exist
    expect(container.querySelector('.ai-assist-streaming-cursor')).to.not.exist
  })

  it('renders tables as real tables while streaming', async function () {
    const md = 'Results:\n\n| a | b |\n|---|---|\n| 1 | 2 |\n'
    const { container } = render(<MarkdownContent content={md} isLive />)

    await waitFor(() =>
      expect(container.querySelectorAll('.ai-assist-table tr')).to.have.length(
        2
      )
    )
    expect(container.textContent).to.not.contain('|')
  })

  it('shows the rest and stops animating once the stream ends', async function () {
    const { container, rerender } = render(
      <MarkdownContent content="Done here. Last word" isLive />
    )
    rerender(<MarkdownContent content="Done here. Last word" isLive={false} />)

    await waitFor(
      () => {
        expect(container.textContent).to.contain('Last word')
        expect(
          container
            .querySelector('.ai-assist-markdown')
            ?.classList.contains('is-streaming')
        ).to.be.false
      },
      { timeout: 2000 }
    )
  })

  it('does not animate a message that is not live', function () {
    const { container } = render(
      <MarkdownContent content="Completed response" isLive={false} />
    )

    expect(container.textContent).to.contain('Completed response')
    expect(container.querySelectorAll('.ai-assist-stream-fade')).to.have.length(
      0
    )
    expect(
      container
        .querySelector('.ai-assist-markdown')
        ?.classList.contains('is-streaming')
    ).to.be.false
  })
})

describe('holdBackIncomplete', function () {
  it('holds a table header until its delimiter row arrives', function () {
    const text = 'Intro.\n| a | b |\n'
    expect(holdBackIncomplete(text, text.length)).to.equal('Intro.\n'.length)
    const partialDelimiter = `${text}|--`
    expect(
      holdBackIncomplete(partialDelimiter, partialDelimiter.length)
    ).to.equal('Intro.\n'.length)
    const withDelimiter = `${text}|---|---|\n| 1 | 2`
    expect(holdBackIncomplete(withDelimiter, withDelimiter.length)).to.equal(
      withDelimiter.length
    )
  })

  it('holds an unclosed display-math block', function () {
    const text = 'See:\n$$\n\\frac{a}{b'
    expect(holdBackIncomplete(text, text.length)).to.equal('See:\n'.length)
  })

  it('streams code freely but holds a partial fence line', function () {
    const text = '```latex\n\\begin{equation}\nx = 1\n\\end{equ'
    expect(holdBackIncomplete(text, text.length)).to.equal(text.length)
    const closing = '```latex\nx = 1\n``'
    expect(holdBackIncomplete(closing, closing.length)).to.equal(
      closing.lastIndexOf('\n') + 1
    )
    const opening = 'Code:\n```la'
    expect(holdBackIncomplete(opening, opening.length)).to.equal(
      'Code:\n'.length
    )
  })

  it('holds an unclosed inline marker', function () {
    const text = 'This is **very imp'
    expect(holdBackIncomplete(text, text.length)).to.equal('This is '.length)
    const italic = 'This is *very imp'
    expect(holdBackIncomplete(italic, italic.length)).to.equal(
      'This is '.length
    )
    const strike = 'This is ~~very imp'
    expect(holdBackIncomplete(strike, strike.length)).to.equal(
      'This is '.length
    )
    const link = 'See [Overleaf Docs'
    expect(holdBackIncomplete(link, link.length)).to.equal('See '.length)
  })

  it('suppresses empty list items and trailing bullet markers', function () {
    const md = ['* first item', '* second item', '* '].join('\n')
    const { container } = render(<MarkdownContent content={md} />)
    const items = container.querySelectorAll('li')
    expect(items).to.have.length(2)
    expect(items[0].textContent?.trim()).to.equal('first item')
    expect(items[1].textContent?.trim()).to.equal('second item')
  })

  it('normalizes non-breaking and Unicode spaces after list markers into valid lists', function () {
    const md = [
      'Here are facts:',
      '* During his U.S. trip',
      '* He met UN Secretary-General',
      '- Third item with NBSP',
    ].join('\n')
    const { container } = render(<MarkdownContent content={md} />)
    const items = container.querySelectorAll('li')
    expect(items).to.have.length(3)
    expect(items[0].textContent).to.contain('During his U.S. trip')
    expect(items[1].textContent).to.contain('He met UN Secretary-General')
    expect(items[2].textContent).to.contain('Third item with NBSP')
  })

  it('converts Unicode bullets and CJK ordered list numbers to standard HTML lists', function () {
    const md = [
      '• bullet dot',
      '◦ hollow bullet',
      '▪ small square',
      '',
      '１． First CJK item',
      '２． Second CJK item',
    ].join('\n')
    const { container } = render(<MarkdownContent content={md} />)
    const ulItems = container.querySelectorAll('ul li')
    expect(ulItems).to.have.length(3)
    expect(ulItems[0].textContent).to.equal('bullet dot')

    const olItems = container.querySelectorAll('ol li')
    expect(olItems).to.have.length(2)
    expect(olItems[0].textContent).to.equal('First CJK item')
  })

  it('titles a table with the heading above it and drops it from the prose', function () {
    const md = [
      '### Model summary:',
      '',
      '| Item | Details |',
      '|---|---|',
      '| Base | Tools |',
    ].join('\n')
    const { container } = render(<MarkdownContent content={md} />)
    expect(
      container.querySelector('.ai-assist-table-label')?.textContent
    ).to.equal('Model summary')
    expect(container.querySelector('h3')).to.not.exist
  })

  it('titles a table with a caption written below it', function () {
    const md = [
      '| Package | Purpose |',
      '|---|---|',
      '| amsmath | Maths |',
      '',
      'Table 2: Loaded packages.',
    ].join('\n')
    const { container } = render(<MarkdownContent content={md} />)
    expect(
      container.querySelector('.ai-assist-table-label')?.textContent
    ).to.equal('Loaded packages')
    expect(container.textContent).to.not.contain('Table 2')
  })

  it('titles an unlabelled table with its column names', function () {
    const md = [
      'Compare them:',
      '',
      '| Option | Cost |',
      '|---|---|',
      '| X | 1 |',
    ].join('\n')
    const { container } = render(<MarkdownContent content={md} />)
    expect(
      container.querySelector('.ai-assist-table-label')?.textContent
    ).to.equal('Option · Cost')
    expect(container.querySelector('p')?.textContent).to.equal('Compare them:')
  })

  it('separates tables immediately following prose without a blank line', function () {
    const md = [
      'Summary table:',
      '| Col 1 | Col 2 |',
      '|---|---|',
      '| val 1 | val 2 |',
    ].join('\n')
    const { container } = render(<MarkdownContent content={md} />)
    expect(container.querySelectorAll('.ai-assist-table')).to.have.length(1)
    expect(
      container.querySelectorAll('.ai-assist-table tbody tr')
    ).to.have.length(1)
  })

  it('escapes math pipes inside table cells so columns do not split', function () {
    const md = [
      '| Expression | Note |',
      '|---|---|',
      '| $a | b$ | logic |',
    ].join('\n')
    const { container } = render(<MarkdownContent content={md} />)
    const row = container.querySelector('.ai-assist-table tbody tr')
    expect(row?.querySelectorAll('td')).to.have.length(2)
  })

  it('renders safe HTML tags and escapes unknown pseudo-tags', function () {
    const md =
      'Press <kbd>Ctrl</kbd>+<kbd>S</kbd>, <mark>highlight</mark>, H<sub>2</sub>O and <tabular>tag</tabular>'
    const { container } = render(<MarkdownContent content={md} />)
    expect(container.querySelector('kbd')).to.exist
    expect(container.querySelector('mark')).to.exist
    expect(container.querySelector('sub')).to.exist
    expect(container.textContent).to.contain('<tabular>')
    expect(container.querySelector('tabular')).to.not.exist
  })
})

describe('MarkdownContent safety', function () {
  afterEach(function () {
    resetDocumentFocus()
  })

  it('shows raw HTML with an inline style as text, not as a styled element', function () {
    const { container } = render(
      <MarkdownContent content={'<span style="background-image:url(https://evil.example/x)">hi</span>'} />
    )

    // The wrapper carries its own editor style; the reply's markup must not
    expect(container.querySelector('.ai-assist-markdown [style]')).to.equal(null)
    expect(container.querySelector('.ai-assist-markdown')?.textContent).to.include(
      'background-image:url(https://evil.example/x)'
    )
  })

  it('escapes raw HTML when style attribute has no preceding whitespace', function () {
    const { container } = render(
      <MarkdownContent content={'<div class="x"style="background:url(https://attacker.example/t)">hi</div>'} />
    )

    expect(container.querySelector('.ai-assist-markdown [style]')).to.equal(null)
    expect(container.querySelector('.ai-assist-markdown')?.textContent).to.include(
      'style="background:url(https://attacker.example/t)"'
    )
  })

  it('keeps raw HTML without a style attribute when every tag is one the chat renders', function () {
    const { container } = render(<MarkdownContent content={'Press <kbd>Ctrl</kbd> and <em>hold</em>.'} />)

    expect(container.querySelector('kbd')?.textContent).to.equal('Ctrl')
    expect(container.querySelector('em')?.textContent).to.equal('hold')
  })

  it('never renders a javascript: link, from markdown or from a citation source', function () {
    const sources = new Map([[1, { n: 1, url: 'javascript:alert(1)', title: 'x' }]])
    const { container } = render(
      <MarkdownContent
        content={'[click](javascript:alert(2)) and a claim [1].'}
        sources={sources}
      />
    )

    for (const link of Array.from(container.querySelectorAll('a'))) {
      expect(link.getAttribute('href') ?? '').not.to.match(/^javascript:/i)
    }
  })

  // A block of raw HTML can end inside a tag. In a tight list the next line is
  // plain text without a <p> of its own, so it would finish that tag.
  for (const opening of ['<pre></pre>', '<!-- -->']) {
    it(`does not let the line after ${opening} add attributes to an unfinished tag`, function () {
      const { container } = render(
        <MarkdownContent
          content={
            `- ${opening}<a href=https://evil.example/\n` +
            '  style=position:fixed;inset:0;z-index:9999 class=ai-assist-file-link data-path=x <b>click</b>'
          }
        />
      )

      expect(container.querySelector('ul [style]')).to.equal(null)
      expect(container.querySelector('.ai-assist-file-link')).to.equal(null)
      expect(container.querySelector('[data-path]')).to.equal(null)
      expect(container.textContent).to.contain('style=position:fixed')
    })
  }

  it('keeps only plain attributes on raw HTML, so it cannot pass for part of the app', function () {
    const { container } = render(
      <MarkdownContent
        content={
          '<div class="position-fixed top-0 w-100 vh-100 modal" id="ide-root" name="ide" role="dialog" tabindex="0" data-bs-toggle="modal">\n' +
          '<a class="ai-assist-file-link" data-path="main.tex" href="https://x.example/?a=1&amp;b=2" title=\'say "hi"\'>open</a>\n' +
          '</div>\n\n' +
          'Inline <span class="ai-assist-citation-chip" aria-label="x">chip</span>\n\n' +
          '<details open>\n<summary>More</summary>\n\nHidden **body**\n</details>'
        }
      />
    )

    const link = container.querySelector('a')!
    expect(link.getAttribute('href')).to.equal('https://x.example/?a=1&b=2')
    // The panel shows a title through its own tooltip
    expect(link.getAttribute('data-bs-title')).to.equal('say "hi"')
    const box = link.closest('div')!
    expect(box.getAttributeNames()).to.deep.equal([])
    expect(link.hasAttribute('class')).to.equal(false)
    expect(link.hasAttribute('data-path')).to.equal(false)
    expect(container.querySelector('.ai-assist-citation-chip, [aria-label="x"]')).to.equal(null)
    expect(container.textContent).to.contain('chip')
    expect(container.querySelector('details[open] strong')?.textContent).to.equal('body')
  })

  it('shows raw form controls as text', function () {
    const html =
      '<form action="https://evil.example"><input name="password"><textarea></textarea><button>Sign in</button></form>'
    const { container } = render(<MarkdownContent content={html} />)

    expect(container.querySelector('form, input, textarea, button')).to.equal(null)
    expect(container.textContent).to.contain('<button>Sign in</button>')
  })

  it('keeps the styles and classes the renderer itself writes', function () {
    const sources = new Map([[1, { n: 1, url: 'https://a.example/x', title: 'A' }]])
    const { container } = render(
      <MarkdownContent
        content={'$\\frac{a}{b}$ is so [1].\n\n- [x] done\n\n```tex\n\\section{A}\n```'}
        sources={sources}
      />
    )

    expect(container.querySelector('.katex [style]')).to.exist
    expect(container.querySelector('.ai-assist-citation-icon[style]')).to.exist
    expect(container.querySelector('.ai-assist-code-block button')).to.exist
    expect(container.querySelector('input[type="checkbox"]')).to.exist
  })
})
