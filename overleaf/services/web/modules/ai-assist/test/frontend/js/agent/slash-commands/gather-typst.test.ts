import { expect } from 'chai'
import { gatherSlashContext } from '../../../../../frontend/js/features/ai-assist/agent/slash-commands/gather'
import { slashCommandById } from '../../../../../frontend/js/features/ai-assist/agent/slash-commands/catalog'
import { createFakeHandle } from '../helpers/fake-handle'

const BIB = ['@book{smith2020,', '}', '@book{doe2021,', '}'].join('\n')

async function gather(id: 'bib' | 'check', main: string) {
  const { handle } = createFakeHandle({
    docs: { 'main.typ': main, 'refs.bib': BIB },
    rootDoc: 'main.typ',
  })
  const blocks = await gatherSlashContext({
    handle,
    command: slashCommandById(id)!,
    selection: null,
  })
  return blocks.join('\n')
}

describe('gatherSlashContext on a Typst project', function () {
  it('/bib unused does not report a cited entry as uncited', async function () {
    const text = await gather(
      'bib',
      '= Intro <intro>\nSee @smith2020.\n#bibliography("refs.bib")'
    )
    expect(text).to.include('smith2020  refs.bib:1  cited 1x')
    expect(text).to.include('doe2021  refs.bib:3  uncited')
  })

  it('/bib unused reports nothing as uncited with full: true', async function () {
    const text = await gather('bib', '#bibliography("refs.bib", full: true)')
    expect(text).not.to.include('  uncited')
    expect(text).to.include('every entry counts as cited')
  })

  it('/check gets labels, undefined references and #let definitions', async function () {
    const text = await gather(
      'check',
      '#let R = $RR$\n= Intro <intro>\n@smith2020 @gone #ref(<lost>) // #let no = 1'
    )
    expect(text).to.include('defined (1): intro')
    expect(text).to.include('@gone main.typ:3')
    expect(text).to.include('#ref(<lost>) main.typ:3')
    expect(text).to.include('main.typ:1: #let R = $RR$')
    expect(text).not.to.include('main.typ:3: ')
  })

  it('/bib unused keeps an entry that a package cites by a string', async function () {
    const text = await gather(
      'bib',
      '#citet("smith2020")\n#bibliography("refs.bib")'
    )
    expect(text).to.include('smith2020  refs.bib:1  cited 1x')
  })

  it('tells the model to write Typst for a .typ file only', async function () {
    const { handle } = createFakeHandle({
      docs: { 'main.typ': '= A', 'main.tex': 'x' },
      rootDoc: 'main.typ',
    })
    const command = slashCommandById('figure')!
    const [note] = await gatherSlashContext({
      handle,
      command,
      selection: null,
    })
    expect(note).to.match(/^<format name="typst">/)
    expect(note).to.include('#figure(image(')
    const latex = await gatherSlashContext({
      handle,
      command,
      selection: { path: 'main.tex', from: 1, to: 1, text: 'x' },
    })
    expect(latex.join()).not.to.include('<format')
  })

  it('says what the target is for every format but LaTeX, and only then', async function () {
    const { handle } = createFakeHandle({
      docs: { 'main.tex': 'x' },
      rootDoc: 'main.tex',
    })
    const noteFor = async (id: 'cite' | 'table' | 'explain', path: string) =>
      (
        await gatherSlashContext({
          handle,
          command: slashCommandById(id)!,
          selection: { path, from: 1, to: 1, text: 'x' },
        })
      ).find(block => block.startsWith('<format')) ?? null

    expect(await noteFor('cite', 'paper.Rmd')).to.include('[@key]')
    expect(await noteFor('table', 'notes.md')).to.include('pipe table')
    expect(await noteFor('explain', 'plot.py')).to.include('not as LaTeX')
    expect(await noteFor('explain', 'refs.bib')).to.include('BibTeX')
    expect(await noteFor('explain', 'data.csv')).to.include('plain text')
    for (const path of ['a.tex', 'a.sty', 'a.Rnw']) {
      expect(await noteFor('cite', path)).to.equal(null)
    }
  })
})
