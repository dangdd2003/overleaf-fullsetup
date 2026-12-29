import { expect } from 'chai'
import { endDocumentLine } from '../../../../frontend/js/features/ai-assist/agent/tools/edit-file'
import { TOOLS } from '../../../../frontend/js/features/ai-assist/agent/tools/registry'
import { createFakeHandle } from './helpers/fake-handle'

const DOCS = {
  'main.tex': 'alpha\nbeta\ngamma\nbeta\n',
  'unique.tex': 'one\ntwo\nthree\n',
  'bib.tex': '@article{one,\n  title = {First}\n}\n',
}

describe('edit_file', function () {
  it('is marked as suspending, so the loop waits for the user', function () {
    expect(TOOLS.edit_file.suspends).to.equal(true)
  })

  it('reports a unique match as applied once the user accepts', async function () {
    const { handle, calls } = createFakeHandle({
      docs: DOCS,
      onEdit: () => ({ status: 'applied' }),
    })

    const result: any = await TOOLS.edit_file.execute(
      { path: 'unique.tex', oldText: 'two', newText: 'TWO' },
      handle
    )

    expect(result.status).to.equal('applied')
    expect(calls.filter(call => call.name === 'proposeEdit')).to.have.length(1)
  })

  it('appends to the file when oldText is empty', async function () {
    const { handle, calls } = createFakeHandle({
      docs: DOCS,
      onEdit: () => ({ status: 'applied' }),
    })

    const result: any = await TOOLS.edit_file.execute(
      { path: 'unique.tex', oldText: '', newText: 'four\n' },
      handle
    )

    expect(result.status).to.equal('applied')
    const propose = calls.find(call => call.name === 'proposeEdit')
    expect(propose).to.not.be.undefined
    expect((propose?.args as any).oldText).to.equal('')
    expect((propose?.args as any).newText).to.equal('four\n')
  })

  it('refuses to append after \\end{document} without proposing an edit', async function () {
    const { handle, calls } = createFakeHandle({
      docs: { 'paper.tex': '\\begin{document}\nHi\n\\end{document}\n' },
      onEdit: () => ({ status: 'applied' }),
    })

    const result: any = await TOOLS.edit_file.execute(
      { path: 'paper.tex', oldText: '', newText: 'more' },
      handle
    )

    expect(result.error).to.include('line 3')
    expect(calls.some(call => call.name === 'proposeEdit')).to.equal(false)
  })

  it('endDocumentLine ignores a commented-out \\end{document}', function () {
    expect(endDocumentLine('x\n% \\end{document}')).to.equal(null)
    expect(endDocumentLine('x\n\\end{document}\n')).to.equal(2)
  })

  it('strips line numbers from oldText and matches uniquely', async function () {
    const { handle, calls } = createFakeHandle({
      docs: DOCS,
      onEdit: () => ({ status: 'applied' }),
    })

    const result: any = await TOOLS.edit_file.execute(
      { path: 'unique.tex', oldText: '2: two', newText: 'TWO' },
      handle
    )

    expect(result.status).to.equal('applied')
    const propose = calls.find(call => call.name === 'proposeEdit')
    expect(propose).to.not.be.undefined
    expect((propose?.args as any).oldText).to.equal('two')
  })

  it('matches anchors with minor whitespace differences', async function () {
    const { handle, calls } = createFakeHandle({
      docs: DOCS,
      onEdit: () => ({ status: 'applied' }),
    })

    const result: any = await TOOLS.edit_file.execute(
      { path: 'bib.tex', oldText: '@article{one,\n    title = {First}\n}', newText: 'REPLACED' },
      handle
    )

    expect(result.status).to.equal('applied')
    expect(calls.filter(call => call.name === 'proposeEdit')).to.have.length(1)
  })

  it('reports noMatch with guidance when anchor is absent', async function () {
    const { handle, calls } = createFakeHandle({ docs: DOCS })

    const result: any = await TOOLS.edit_file.execute(
      { path: 'unique.tex', oldText: 'absent', newText: 'x' },
      handle
    )

    expect(result.status).to.equal('noMatch')
    expect(result.message).to.match(/did not appear/i)
    expect(calls.some(call => call.name === 'proposeEdit')).to.equal(false)
  })

  it('reports ambiguous with a count when the anchor appears twice', async function () {
    const { handle, calls } = createFakeHandle({ docs: DOCS })

    const result: any = await TOOLS.edit_file.execute(
      { path: 'main.tex', oldText: 'beta', newText: 'BETA' },
      handle
    )

    expect(result.status).to.equal('ambiguous')
    expect(result.matches).to.equal(2)
    expect(result.message).to.match(/more context|surrounding lines/i)
    expect(calls.some(call => call.name === 'proposeEdit')).to.equal(false)
  })

  it('passes a rejection and its note back to the model', async function () {
    const { handle } = createFakeHandle({
      docs: DOCS,
      onEdit: () => ({ status: 'rejected', note: 'keep the original wording' }),
    })

    const result: any = await TOOLS.edit_file.execute(
      { path: 'unique.tex', oldText: 'two', newText: 'TWO' },
      handle
    )

    expect(result.status).to.equal('rejected')
    expect(result.note).to.equal('keep the original wording')
    expect(result.message).to.include('keep the original wording')
    expect(result.message).to.match(/NOT applied/)
  })

  it('reports drift when the document changed before the user accepted', async function () {
    const { handle } = createFakeHandle({
      docs: DOCS,
      onEdit: () => ({ status: 'drifted' }),
    })

    const result: any = await TOOLS.edit_file.execute(
      { path: 'unique.tex', oldText: 'two', newText: 'TWO' },
      handle
    )

    expect(result.status).to.equal('drifted')
    expect(result.message).to.match(/re-read/i)
  })

  it('reports a timeout status with an actionable message', async function () {
    const { handle } = createFakeHandle({
      docs: DOCS,
      onEdit: () => ({ status: 'timeout', message: 'Editor bridge timed out.' }),
    })

    const result: any = await TOOLS.edit_file.execute(
      { path: 'unique.tex', oldText: 'two', newText: 'TWO' },
      handle
    )

    expect(result.status).to.equal('timeout')
    expect(result.message).to.match(/timed out/i)
  })

  it('reports an error status without collapsing to drifted', async function () {
    const { handle } = createFakeHandle({
      docs: DOCS,
      onEdit: () => ({ status: 'error', message: 'Document mismatch.' }),
    })

    const result: any = await TOOLS.edit_file.execute(
      { path: 'unique.tex', oldText: 'two', newText: 'TWO' },
      handle
    )

    expect(result.status).to.equal('error')
    expect(result.message).to.include('Document mismatch.')
  })

  it('reports a missing file rather than throwing', async function () {
    const { handle } = createFakeHandle({ docs: DOCS })

    const result: any = await TOOLS.edit_file.execute(
      { path: 'nope.tex', oldText: 'a', newText: 'b' },
      handle
    )

    expect(result.error).to.match(/not found/i)
  })

  it('matches double-escaped LaTeX macro backslashes', async function () {
    const { handle, calls } = createFakeHandle({
      docs: { 'doc.tex': '\\begin{equation}\nx = 1\n\\end{equation}\n' },
      onEdit: () => ({ status: 'applied' }),
    })

    const result: any = await TOOLS.edit_file.execute(
      { path: 'doc.tex', oldText: '\\\\begin{equation}\nx = 1', newText: '\\begin{equation}\nx = 2' },
      handle
    )

    expect(result.status).to.equal('applied')
    expect(calls.filter(call => call.name === 'proposeEdit')).to.have.length(1)
  })

  it('sanitizes line-number prefixes from newText when contaminated by read_file', async function () {
    const { handle, calls } = createFakeHandle({
      docs: { 'packages.tex': '\\usepackage{amsmath}\n\\usepackage{amssymb}\n' },
      onEdit: () => ({ status: 'applied' }),
    })

    const result: any = await TOOLS.edit_file.execute(
      {
        path: 'packages.tex',
        oldText: '\\usepackage{amsmath}\n\\usepackage{amssymb}',
        newText: '1: \\usepackage{amsmath}\n2: \\usepackage{amssymb}\n3: \\usepackage{graphicx}',
      },
      handle
    )

    expect(result.status).to.equal('applied')
    const propose = calls.find(call => call.name === 'proposeEdit')
    expect((propose?.args as any).newText).to.equal(
      '\\usepackage{amsmath}\n\\usepackage{amssymb}\n\\usepackage{graphicx}'
    )
  })

  const run = async (path: string, doc: string, args: object) => {
    const { handle, calls } = createFakeHandle({
      docs: { [path]: doc },
      onEdit: () => ({ status: 'applied' }),
    })
    const result: any = await TOOLS.edit_file.execute(
      { path, ...args } as any,
      handle
    )
    const proposed = calls.find(call => call.name === 'proposeEdit')
    return { result, proposed: proposed?.args as any }
  }

  it('takes leaked line numbers off appended Typst', async function () {
    const { proposed } = await run('main.typ', '= A\ntext', {
      oldText: '',
      newText: '3: #bibliography("refs.bib")',
    })
    expect(proposed.newText).to.equal('#bibliography("refs.bib")')
  })

  it('refuses text that still has line numbers', async function () {
    const { result, proposed } = await run('main.typ', '= A\ntext', {
      oldText: 'text',
      newText: 'text\n5: #pagebreak()',
    })
    expect(result.error).to.include('line numbers')
    expect(proposed).to.equal(undefined)
  })

  it('refuses prose inside a code chunk, but not a code edit', async function () {
    const doc = '# T\n\n```{r}\nx <- 1\nplot(x)\n```\n'
    const prose = await run('a.Rmd', doc, {
      oldText: 'plot(x)',
      newText:
        'plot(x)\n\nThe plot above shows the value of the variable.',
    })
    expect(prose.result.error).to.include('closes on line 6')
    expect(prose.proposed).to.equal(undefined)

    const code = await run('a.Rmd', doc, {
      oldText: 'plot(x)',
      newText: '# Draw the value of x.\nplot(x, main = "All of the values.")',
    })
    expect(code.proposed).to.not.equal(undefined)
  })

  it('refuses new text after \\end{document}, not edits of text there', async function () {
    const doc = '\\begin{document}\nHi\n\\end{document}\nold note\n'
    const after = await run('p.tex', doc, {
      oldText: '\\end{document}',
      newText: '\\end{document}\nMore text',
    })
    expect(after.result.error).to.include('end{document}')
    expect(after.proposed).to.equal(undefined)

    const existing = await run('p.tex', doc, {
      oldText: 'old note',
      newText: 'new note',
    })
    expect(existing.proposed.newText).to.equal('new note')
  })

  it('reports candidate line numbers on ambiguous matches', async function () {
    const { handle, calls } = createFakeHandle({ docs: DOCS })

    const result: any = await TOOLS.edit_file.execute(
      { path: 'main.tex', oldText: 'beta', newText: 'BETA' },
      handle
    )

    expect(result.status).to.equal('ambiguous')
    expect(result.matches).to.equal(2)
    expect(result.message).to.include('around line(s) 2, 4')
    expect(calls.some(call => call.name === 'proposeEdit')).to.equal(false)
  })

  it('reports ambiguous when double-escaped or line-prefixed anchor appears multiple times', async function () {
    const { handle, calls } = createFakeHandle({
      docs: { 'multi.tex': 'line 1\n\\section{Beta}\nline 3\n\\section{Beta}\nline 5\n' },
    })

    const result: any = await TOOLS.edit_file.execute(
      { path: 'multi.tex', oldText: '\\\\section{Beta}', newText: '\\section{Beta 2}' },
      handle
    )

    expect(result.status).to.equal('ambiguous')
    expect(result.matches).to.equal(2)
    expect(calls.some(call => call.name === 'proposeEdit')).to.equal(false)
  })

  it('reports candidate line numbers on noMatch when similar line is found', async function () {
    const { handle, calls } = createFakeHandle({ docs: DOCS })

    const result: any = await TOOLS.edit_file.execute(
      { path: 'main.tex', oldText: 'gamma\nnonexistent line', newText: 'REPLACED' },
      handle
    )

    expect(result.status).to.equal('noMatch')
    expect(result.message).to.include('Found similar line around line(s) 3')
    expect(calls.some(call => call.name === 'proposeEdit')).to.equal(false)
  })

  it('disambiguates repeated anchor using startLine and endLine', async function () {
    const { handle, calls } = createFakeHandle({
      docs: DOCS,
      onEdit: () => ({ status: 'applied' }),
    })

    const result: any = await TOOLS.edit_file.execute(
      { path: 'main.tex', oldText: 'beta', newText: 'BETA_SECOND', startLine: 3, endLine: 5 },
      handle
    )

    expect(result.status).to.equal('applied')
    const propose = calls.find(call => call.name === 'proposeEdit')
    expect((propose?.args as any).startLine).to.equal(3)
  })

  it('disambiguates repeated anchor using startLine alone when endLine is omitted', async function () {
    const { handle, calls } = createFakeHandle({
      docs: DOCS,
      onEdit: () => ({ status: 'applied' }),
    })

    const result: any = await TOOLS.edit_file.execute(
      { path: 'main.tex', oldText: 'beta', newText: 'BETA_FIRST', startLine: 2 },
      handle
    )

    expect(result.status).to.equal('applied')
    const propose = calls.find(call => call.name === 'proposeEdit')
    expect((propose?.args as any).startLine).to.equal(2)
  })

  it('successfully matches and edits a wrapped multi-line paragraph using a single-line query', async function () {
    const paragraphDoc =
      '\\section{Conclusion}\n' +
      'Our empirical results on the LogicBench dataset indicate a significant\n' +
      'improvement over baseline models, particularly in tasks requiring\n' +
      'recursive reasoning and adherence to strict constraints. The $15\\%$ increase\n' +
      'in consistency suggests that the HLT architecture effectively bridges the gap\n' +
      'between pattern recognition and symbolic manipulation.\n' +
      '\\subsection{Future Work}'

    const { handle, calls } = createFakeHandle({
      docs: { 'conclusion.tex': paragraphDoc },
      onEdit: () => ({ status: 'applied' }),
    })

    const singleLineQuery =
      'Our empirical results on the LogicBench dataset indicate a significant improvement over baseline models, particularly in tasks requiring recursive reasoning and adherence to strict constraints. The 15% increase in consistency suggests that the HLT architecture effectively bridges the gap between pattern recognition and symbolic manipulation.'

    const result: any = await TOOLS.edit_file.execute(
      { path: 'conclusion.tex', oldText: singleLineQuery, newText: 'New empirical summary.' },
      handle
    )

    expect(result.status).to.equal('applied')
    const propose = calls.find(call => call.name === 'proposeEdit')
    expect(propose).to.exist
    expect((propose?.args as any).oldText).to.include('Our empirical results')
    expect((propose?.args as any).oldText).to.include('symbolic manipulation.')
  })

  it('provides rich contextual previews when an anchor is ambiguous', async function () {
    const { handle } = createFakeHandle({ docs: DOCS })

    const result: any = await TOOLS.edit_file.execute(
      { path: 'main.tex', oldText: 'beta', newText: 'BETA' },
      handle
    )

    expect(result.status).to.equal('ambiguous')
    expect(result.message).to.include('Occurrence around line 2:')
    expect(result.message).to.include('Occurrence around line 4:')
    expect(result.message).to.include('pass startLine to target a specific line')
  })

  it('rejects call when oldText parameter is missing or non-string', async function () {
    const { handle } = createFakeHandle({ docs: DOCS })

    const result: any = await TOOLS.edit_file.execute(
      { path: 'main.tex', newText: 'BETA' } as any,
      handle
    )

    expect(result.error).to.include("Parameter 'oldText' is required")
  })

  // The server runs the same cases: test/unit/src/AiAssistTools.test.mjs
  describe('what it replaces and writes', function () {
    const PY = 'def f():\n    if a:\n        b = 1\n    return b\n'
    for (const [title, path, doc, oldText, newText, expected] of [
      [
        'keeps times',
        'day.md',
        '# Day\n\nold\n',
        'old',
        '09:30 Opening\n10:15 Keynote',
        '# Day\n\n09:30 Opening\n10:15 Keynote\n',
      ],
      [
        'keeps keys that are numbers',
        'codes.py',
        'x = {\n200: "ok",\n404: "gone",\n}',
        '404: "gone",',
        '404: "missing",',
        'x = {\n200: "ok",\n404: "missing",\n}',
      ],
      [
        'takes off line numbers',
        'a.py',
        PY,
        '3:         b = 1\n4:     return b',
        '3:         b = 2\n4:     return 0',
        'def f():\n    if a:\n        b = 2\n    return 0\n',
      ],
      [
        'keeps the indentation',
        'a.py',
        PY,
        '    if  a:',
        '    if c:',
        'def f():\n    if c:\n        b = 1\n    return b\n',
      ],
      [
        'adds the indentation the quote left out',
        'a.py',
        PY,
        'if a:\n    b = 1\nreturn b',
        'if c:\n    b = 2\nreturn 3',
        'def f():\n    if c:\n        b = 2\n    return 3\n',
      ],
      [
        'keeps the sign of a list item',
        'a.md',
        'x\n- one two three four, five six seven\ny',
        '- one two 3 four five six seven',
        '- all of them',
        'x\n- all of them\ny',
      ],
    ]) {
      it(title, async function () {
        const { handle, calls } = createFakeHandle({
          docs: { [path]: doc },
          onEdit: () => ({ status: 'applied' }),
        })
        await TOOLS.edit_file.execute({ path, oldText, newText }, handle)
        const propose = calls.find(call => call.name === 'proposeEdit')
          ?.args as any
        expect(doc.split(propose.oldText)).to.have.length(2)
        expect(doc.replace(propose.oldText, () => propose.newText)).to.equal(
          expected
        )
      })
    }

    it('takes doubled backslashes for one only in LaTeX files', async function () {
      const { handle } = createFakeHandle({
        docs: { 'a.py': 's = "\\centering"' },
      })
      const result: any = await TOOLS.edit_file.execute(
        { path: 'a.py', oldText: '\\\\centering', newText: 'x' },
        handle
      )
      expect(result.status).to.equal('noMatch')
    })
  })
})
