import { beforeEach, describe, expect, it } from 'vitest'
import { addDoc, addFile, mockProject, PROJECT_ID, reset } from './helpers.mjs'

mockProject()
const { clearCache } = await import('../../../app/src/ProjectIndex.mjs')
const { findUsages } = await import('../../../app/src/Usages.mjs')

describe('Usages', () => {
  beforeEach(() => {
    reset()
    clearCache()
  })

  it('lists definitions and uses by file', async () => {
    addDoc('/b.tex', 'x\n  see \\ref{a} % \\ref{a}')
    addDoc('/a.tex', '\\label{a}\\ref{ab}')
    expect(await findUsages(PROJECT_ID, 'label', 'a')).to.deep.equal({
      total: 2,
      fileCount: 2,
      files: [
        {
          path: 'a.tex',
          usages: [
            {
              line: 1,
              column: 7,
              text: '\\label{a}\\ref{ab}',
              offset: 7,
              isDefinition: true,
            },
          ],
        },
        {
          path: 'b.tex',
          usages: [
            {
              line: 2,
              column: 11,
              text: '  see \\ref{a} % \\ref{a}',
              offset: 11,
              isDefinition: false,
            },
          ],
        },
      ],
    })
  })

  it('finds a key in an uploaded .bib file, and a macro', async () => {
    addDoc('/a.tex', '\\newcommand{\\m}{x}\\m\\cite{k}')
    addFile('/refs.bib', '@book{k,}')
    const key = await findUsages(PROJECT_ID, 'citation', 'k')
    expect(key.files.map(file => file.path)).to.deep.equal([
      'a.tex',
      'refs.bib',
    ])
    const macro = await findUsages(PROJECT_ID, 'macro', '\\m')
    expect(
      macro.files[0].usages.map(usage => usage.isDefinition)
    ).to.deep.equal([true, false])
  })

  it('cuts a long line around the name', async () => {
    addDoc('/a.tex', `${'x'.repeat(5000)}\\ref{key}${'x'.repeat(5000)}`)
    const { files } = await findUsages(PROJECT_ID, 'label', 'key')
    const { text, offset, column } = files[0].usages[0]
    expect(column).to.equal(5005)
    expect(text.length).to.be.lessThan(1000)
    expect(text.slice(offset, offset + 4)).to.equal('key}')
  })

  it('cuts a long list, but counts all', async () => {
    addDoc('/a.tex', '\\ref{a}\n'.repeat(1500))
    addDoc('/b.tex', '\\ref{a}')
    const { files, total, fileCount } = await findUsages(
      PROJECT_ID,
      'label',
      'a'
    )
    expect(files).to.have.length(1)
    expect(files[0].usages).to.have.length(1000)
    expect(total).to.equal(1501)
    expect(fileCount).to.equal(2)
  })

  it('lists many uses on one long line quickly', async () => {
    addDoc('/a.tex', '\\ref{a}'.repeat(200_000))
    const start = performance.now()
    const { total } = await findUsages(PROJECT_ID, 'label', 'a')
    expect(total).to.equal(200_000)
    expect(performance.now() - start).to.be.lessThan(3000)
  })

  it('marks only the definitions of the name itself', async () => {
    addDoc(
      '/a.tex',
      '\\newcommand{\\both}[1]{\\label{sec:#1}\\ref{#1}}\n\\both{a}'
    )
    const { files } = await findUsages(PROJECT_ID, 'label', 'a')
    expect(files[0].usages.map(usage => usage.isDefinition)).to.deep.equal([
      false,
    ])
  })
})
