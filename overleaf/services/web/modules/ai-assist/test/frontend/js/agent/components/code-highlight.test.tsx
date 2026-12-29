import { expect } from 'chai'
import { render, waitFor } from '@testing-library/react'
import {
  canHighlightCode,
  highlightCodeHtml,
  highlightCodeLines,
} from '../../../../../frontend/js/features/ai-assist/hooks/use-editor-code-highlight'
import DiffView from '../../../../../frontend/js/features/ai-assist/components/agent/diff-view'
import { CodeBlock } from '../../../../../frontend/js/features/ai-assist/components/texgpt/texgpt-result'
import { renderMarkdown } from '../../../../../frontend/js/features/ai-assist/components/agent/markdown-content'

const SAMPLES: Record<string, string> = {
  latex: '\\section{A} % note',
  typst: '#let x = 1 // note',
  bib: '@article{key, title = {A}}',
  markdown: '# Title\n\n*a*',
  python: 'def f():\n    return 1',
}

const HOSTILE =
  '<img src=x onerror=alert(1)></span><script>alert(1)</script> & "q" # // %'

describe('code highlighting outside the editor', function () {
  it('knows the editor languages by their fence names and extensions', function () {
    for (const lang of ['tex', 'typ', 'Typst', 'bib', 'md', 'rmd', 'py']) {
      expect(canHighlightCode(lang), lang).to.equal(true)
    }
    expect(canHighlightCode('rust')).to.equal(false)
    expect(canHighlightCode('constructor')).to.equal(false)
  })

  it('colours LaTeX at once', function () {
    expect(highlightCodeHtml(SAMPLES.latex, 'latex')).to.include('tok-')
  })

  for (const [lang, code] of Object.entries(SAMPLES)) {
    it(`colours ${lang} once its language has loaded`, async function () {
      await waitFor(
        () => expect(highlightCodeHtml(code, lang)).to.include('tok-'),
        { timeout: 8000 }
      )
      expect(highlightCodeLines(code, lang)).to.have.length(
        code.split('\n').length
      )
    })

    it(`keeps hostile text as text in ${lang}`, async function () {
      const hostile = `${SAMPLES[lang]}\n${HOSTILE}`
      await waitFor(
        () => expect(highlightCodeHtml(hostile, lang)).to.be.a('string'),
        { timeout: 8000 }
      )
      const box = document.createElement('div')
      box.innerHTML = highlightCodeHtml(hostile, lang)!
      expect(box.textContent).to.equal(hostile)
      expect(box.querySelectorAll(':not(span)')).to.have.length(0)
    })
  }

  it('does not give one language the cached colours of another', async function () {
    const code = '#let y = "a"'
    const latex = highlightCodeHtml(code, 'latex')
    await waitFor(
      () => expect(highlightCodeHtml(code, 'typst')).to.include('tok-keyword'),
      { timeout: 8000 }
    )
    expect(highlightCodeHtml(code, 'latex')).to.equal(latex)
  })

  it('colours a Typst diff and a Typst code block', async function () {
    const { container } = render(
      <DiffView oldText="#let a = 1" newText="#let a = 2" path="main.typ" />
    )
    await waitFor(
      () => expect(container.querySelector('.tok-keyword')).to.exist,
      { timeout: 8000 }
    )
    expect(renderMarkdown('```typst\n#let a = 1\n```')).to.include('tok-keyword')
  })

  it('colours a TeXGPT card as Typst when told to', async function () {
    const { container } = render(
      <CodeBlock code="#let b = 3" language="typst" />
    )
    await waitFor(
      () => expect(container.querySelector('.tok-keyword')).to.exist,
      { timeout: 8000 }
    )
  })
})
