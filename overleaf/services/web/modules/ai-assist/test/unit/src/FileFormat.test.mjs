import { describe, expect, it } from 'vitest'
import {
  DEFAULT_EDITABLE_FILENAMES,
  DEFAULT_TEXT_EXTENSIONS,
} from 'overleaf-editor-core/lib/text_file_defaults.js'
import {
  codeLanguageOf,
  formatOf,
  hasRChunks,
  isBuildScript,
} from '../../../shared/file-format.mjs'

describe('file-format', () => {
  it.each([
    ['main.tex', 'latex'],
    ['a/B.TEX', 'latex'],
    ['ch.Rnw', 'latex'],
    ['x.Rtex', 'latex'],
    ['main.typ', 'typst'],
    ['refs.bib', 'bib'],
    ['refs.bibtex', 'bib'],
    ['README.md', 'markdown'],
    ['paper.Rmd', 'markdown'],
    ['paper.qmd', 'markdown'],
    ['plot.py', 'code'],
    ['refs.yml', 'code'],
    ['sub/latexmkrc', 'code'],
    ['.latexmkrc', 'code'],
    ['Makefile', 'code'],
    ['notes.txt', 'text'],
    ['LICENSE', 'text'],
    ['tex', 'text'],
    ['constructor', 'text'],
    ['a.constructor', 'text'],
    ['', 'text'],
    [null, 'text'],
  ])('reads %s as %s', (path, format) => {
    expect(formatOf(path)).to.equal(format)
  })

  it('knows every editable file by more than the plain text default', () => {
    const unknown = [
      ...DEFAULT_TEXT_EXTENSIONS.map(extension => `file.${extension}`),
      ...DEFAULT_EDITABLE_FILENAMES,
    ].filter(path => formatOf(path) === 'text')
    expect(unknown).to.deep.equal(['file.txt'])
  })

  it('reads as LaTeX what the editor highlights as LaTeX', () => {
    const extensions =
      'hak brf hva pstex pstex_t gin fontspec pygstyle pygtex ps_tex'.split(' ')
    expect(
      extensions.filter(extension => formatOf(`a.${extension}`) !== 'latex')
    ).to.deep.equal([])
  })

  it('names the language of code files only', () => {
    expect(codeLanguageOf('a.py')).to.equal('Python')
    expect(codeLanguageOf('a.tex')).to.equal(null)
  })

  it('tells what runs during a compile', () => {
    expect(['a.Rmd', 'a.rnw', 'a.Rtex'].every(hasRChunks)).to.equal(true)
    expect(hasRChunks('a.md')).to.equal(false)
    expect(isBuildScript('dir/.latexmkrc')).to.equal(true)
    expect(isBuildScript('latexmkrc.tex')).to.equal(false)
  })
})
