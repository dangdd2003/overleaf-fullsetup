import { ReactElement } from 'react'
import { render, screen } from '@testing-library/react'
import { expect } from 'chai'
import generators, {
  showPhitexFallbackToast,
} from '@/features/pdf-preview/components/phitex-fallback-toast'

describe('PhiTeX fallback toast', function () {
  let shown: Record<string, any>[]
  const listener = (event: Event) => {
    shown.push((event as CustomEvent).detail)
  }

  beforeEach(function () {
    shown = []
    window.addEventListener('ide:show-toast', listener)
  })

  afterEach(function () {
    window.removeEventListener('ide:show-toast', listener)
  })

  function renderToast(detail: Record<string, any>) {
    const { content } = generators[0].generator(detail)
    render(content as ReactElement)
  }

  it('names the compiler and the packages that PhiTeX named, once', function () {
    const log =
      'Output written on output.pdf (1 page).\nPhiTeX fell back to lualatex. Unsupported packages: luacode\n'
    showPhitexFallbackToast(log)
    showPhitexFallbackToast(log)

    expect(shown).to.deep.equal([
      { key: 'phitex:fallback', compiler: 'LuaLaTeX', packages: 'luacode' },
    ])
    renderToast(shown[0])
    screen.getByText(
      'PhiTeX fell back to LuaLaTeX due to unsupported packages: luacode'
    )
  })

  it('names only the compiler when PhiTeX named no package', function () {
    showPhitexFallbackToast(
      'No pages of output.\nPhiTeX fell back to pdflatex.\n'
    )

    expect(shown).to.deep.equal([
      { key: 'phitex:fallback', compiler: 'pdfLaTeX', packages: undefined },
    ])
    renderToast(shown[0])
    screen.getByText(
      'PhiTeX fell back to pdfLaTeX because this document uses packages or features it does not support'
    )
  })

  it('says nothing when PhiTeX compiled the document', function () {
    showPhitexFallbackToast("Run number 1 of rule 'pdflatex' (PhiTeX)\n")

    expect(shown).to.deep.equal([])
  })
})
