import { describe, expect, it } from 'vitest'
import { isIgnoredFile } from '../../../app/src/IgnoredFiles.mjs'

describe('ignored files', () => {
  it.each(['.DS_Store', 'dir/Thumbs.db', 'desktop.ini', '.git/config', '.gitignore', 'main.aux', 'build/main.synctex.gz', 'x.fdb_latexmk'])(
    'ignores %s',
    path => expect(isIgnoredFile(path)).toBe(true)
  )
  it.each(['main.tex', 'figures/plot.pdf', 'refs.bib', 'notes.log.txt'])('keeps %s', path => expect(isIgnoredFile(path)).toBe(false))
  it('ignores empty and non-string names', () => {
    expect(isIgnoredFile('')).toBe(true)
    expect(isIgnoredFile(' ')).toBe(true)
    expect(isIgnoredFile(null)).toBe(true)
  })
})
