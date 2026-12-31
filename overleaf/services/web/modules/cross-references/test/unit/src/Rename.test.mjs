import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  addDoc,
  addFile,
  mockProject,
  PROJECT_ID,
  project,
  reset,
  spies,
} from './helpers.mjs'

mockProject()
vi.doMock(
  '../../../../../app/src/Features/Metadata/packageMapping.mjs',
  () => ({ default: { pkg: [{ caption: '\\taken{}' }] } })
)
const { clearCache, findDefinitions, getIndex } =
  await import('../../../app/src/ProjectIndex.mjs')
const { apply, preview } = await import('../../../app/src/Rename.mjs')

const label = { type: 'label', from: 'a', to: 'b' }
const versions = () =>
  project.docs.map(({ docId, version }) => ({ docId, version }))
const run = (request, extra) =>
  apply(PROJECT_ID, 'user', { ...request, files: versions(), ...extra })

const errorOf = promise =>
  promise.then(
    () => expect.fail('it did not fail'),
    error => error
  )

describe('Rename', () => {
  beforeEach(() => {
    reset()
    clearCache()
  })

  it('shows every change with its line', async () => {
    addDoc('/main.tex', 'x\nsee \\ref{a} and \\cref{z,a} % \\ref{a}')
    addDoc('/sec.tex', '\\label{a}')
    addDoc('/none.tex', 'nothing')
    expect(await preview(PROJECT_ID, label)).to.deep.equal({
      total: 3,
      files: [
        {
          docId: project.docs[0].docId,
          path: 'main.tex',
          version: 1,
          count: 2,
          edits: [
            {
              line: 2,
              before: 'see \\ref{a} and \\cref{z,a} % \\ref{a}',
              after: 'see \\ref{b} and \\cref{z,b} % \\ref{a}',
            },
          ],
        },
        {
          docId: project.docs[1].docId,
          path: 'sec.tex',
          version: 1,
          count: 1,
          edits: [{ line: 1, before: '\\label{a}', after: '\\label{b}' }],
        },
      ],
    })
    expect(spies.setDocument).not.toHaveBeenCalled()
  })

  it('gives the whole text before and after when it is asked for', async () => {
    addDoc('/main.tex', `\\label{a}\n${'x'.repeat(500)}\\ref{a}`)
    const { files } = await preview(PROJECT_ID, label, { withText: true })
    expect(files[0].text).to.equal(project.docs[0].lines.join('\n'))
    expect(files[0].after).to.equal(
      `\\label{b}\n${'x'.repeat(500)}\\ref{b}`
    )
  })

  it('leaves links to a \\hypertarget of that name', async () => {
    addDoc('/main.tex', '\\label{a}\\hyperlink{a}{go}')
    expect((await preview(PROJECT_ID, label)).total).to.equal(2)
    addDoc('/anchor.tex', '% \\hypertarget{a}{}')
    expect((await preview(PROJECT_ID, label)).total).to.equal(2)
    addDoc('/anchor2.tex', '\\hypertarget{a}{}')
    expect((await preview(PROJECT_ID, label)).total).to.equal(1)
    await run(label)
    expect(project.docs[0].lines.join('\n')).to.equal(
      '\\label{b}\\hyperlink{a}{go}'
    )
  })

  it('finds the new name at once', async () => {
    addDoc('/main.tex', '\\label{a}')
    await run(label)
    const index = await getIndex(PROJECT_ID)
    expect((await findDefinitions(index, 'label', 'b'))[0]?.path).to.equal(
      '/main.tex'
    )
    expect((await findDefinitions(index, 'label', 'a'))[0]).to.equal(undefined)
  })

  it('reports the rename when the refresh after it fails', async () => {
    addDoc('/main.tex', '\\label{a}')
    spies.setDocument.mockImplementationOnce(async () => {
      spies.flush.mockRejectedValueOnce(new Error('down'))
    })
    expect((await run(label)).renamed).to.have.length(1)
  })

  it('clips a long line around the change', async () => {
    addDoc('/main.tex', `${'x'.repeat(500)}\\label{a}${'y'.repeat(500)}`)
    const { files } = await preview(PROJECT_ID, label)
    expect(files[0].edits[0].before).to.have.length(200)
    expect(files[0].edits[0].after).to.contain('\\label{b}')
  })

  it('changes nothing else in the shown part of a long line', async () => {
    addDoc('/main.tex', `${'x'.repeat(500)}\\label{a}${'y '.repeat(250)}`)
    const { files } = await preview(PROJECT_ID, { ...label, to: 'longer' })
    const { before, after } = files[0].edits[0]
    expect(after).to.equal(before.replace('{a}', '{longer}'))
  })

  it('shows every change in a long line', async () => {
    const gap = 'y '.repeat(200)
    addDoc('/main.tex', `\\label{a}${gap}\\ref{a}${gap}\\ref{a}\\ref{a}`)
    const { files } = await preview(PROJECT_ID, label)
    const { count, edits } = files[0]
    expect(count).to.equal(4)
    const changes = edits.flatMap(({ after }) => after.match(/\{b\}/g) ?? [])
    expect(changes).to.have.length(4)
    for (const { before, after } of edits) {
      expect(before.replaceAll('{a}', '{b}')).to.equal(after)
    }
  })

  it('shows the change of a name that is longer than the shown part', async () => {
    const from = 'a'.repeat(150)
    addDoc('/main.tex', `${'x'.repeat(500)}\\label{${from}}`)
    const { files } = await preview(PROJECT_ID, { ...label, from })
    expect(files[0].edits[0].after).to.match(/\\label\{b$/)
  })

  it('renames a citation key in bib and tex files', async () => {
    addDoc('/main.tex', '\\cite{k, other}')
    addDoc('/refs.bib', '@book{k,}\n@book{other, crossref={k}}')
    expect(await run({ type: 'citation', from: 'k', to: 'n' })).to.deep.equal({
      renamed: [
        { path: 'main.tex', count: 1 },
        { path: 'refs.bib', count: 2 },
      ],
      skipped: [],
    })
    expect(project.docs[1].lines).to.deep.equal([
      '@book{n,}',
      '@book{other, crossref={n}}',
    ])
  })

  it('renames a macro and nothing longer', async () => {
    addDoc('/main.tex', '\\newcommand{\\foo}{x} \\foo \\foobar')
    await run({ type: 'macro', from: '\\foo', to: '\\baz' })
    expect(project.docs[0].lines).to.deep.equal([
      '\\newcommand{\\baz}{x} \\baz \\foobar',
    ])
  })

  it.each([
    ['label', 'a', 'b c'],
    ['label', 'a', 'b,c'],
    ['label', 'a', '{b}'],
    ['label', 'a', 'b]'],
    ['label', 'a', 'b%'],
    ['label', 'a', 'b#'],
    ['label', 'a', 'b~'],
    ['label', 'a', 'b\\'],
    ['label', 'a', 'b"'],
    ['citation', 'a', "b'"],
    ['macro', '\\a', 'b'],
    ['macro', '\\a', '\\b1'],
    ['macro', 'a', '\\b'],
  ])('refuses the %s name %j to %j', async (type, from, to) => {
    const error = await errorOf(preview(PROJECT_ID, { type, from, to }))
    expect(error).to.include({ status: 400, code: 'invalid_name' })
  })

  it.each([
    ['label', 'a b', 'c'],
    ['label', 'it"s', 'c'],
    ['citation', "O'Neil", 'c'],
  ])('renames the odd %s name %j', async (type, from, to) => {
    const [define, use] =
      type === 'label' ? ['\\label', '\\ref'] : ['\\bibitem', '\\cite']
    addDoc('/main.tex', `${define}{${from}} ${use}{${from}}`)
    await run({ type, from, to })
    expect(project.docs[0].lines).to.deep.equal([
      `${define}{${to}} ${use}{${to}}`,
    ])
  })

  it('renames a macro with an @ in a package', async () => {
    addDoc('/x.sty', '\\newcommand{\\my@a}{x}\\my@a')
    await run({ type: 'macro', from: '\\my@a', to: '\\my@b' })
    expect(project.docs[0].lines).to.deep.equal([
      '\\newcommand{\\my@b}{x}\\my@b',
    ])
  })

  it.each([
    ['(', 'b(c)'],
    ['=', 'b=c'],
  ])('refuses a key with %s, which BibTeX cannot read', async (_, to) => {
    addDoc('/a.bib', '@book{a,}')
    const error = await errorOf(
      preview(PROJECT_ID, { type: 'citation', from: 'a', to })
    )
    expect(error.code).to.equal('invalid_name')
  })

  it.each([
    ['a letter', '\\alpha', ''],
    ['a font command', '\\emph', ''],
    ['a section', '\\section', ''],
    ['the end of a figure', '\\endfigure', ''],
    ['a theorem', '\\lemma', '\\newtheorem{lemma}{Lemma}'],
    ['the end of an environment', '\\endbox', '\\newenvironment{box}{}{}'],
    ['a counter', '\\thestep', '\\newcounter{step}'],
  ])('refuses the name of %s for a macro', async (_, to, text) => {
    addDoc('/main.tex', `\\documentclass{article}${text}\\def\\foo{x}\\foo`)
    const request = { type: 'macro', from: '\\foo', to }
    expect(await errorOf(preview(PROJECT_ID, request))).to.include({
      status: 409,
      code: 'name_taken',
    })
  })

  it('takes the name of a command only from the packages in use', async () => {
    const request = { type: 'macro', from: '\\foo', to: '\\taken' }
    addDoc(
      '/main.tex',
      '\\documentclass{article}\\usepackage{constructor}\\def\\foo{x}'
    )
    expect((await preview(PROJECT_ID, request)).total).to.equal(1)
    project.docs[0].lines = [
      '\\documentclass{article}\\usepackage{pkg}\\def\\foo{x}',
    ]
    project.docs[0].version++
    expect(await errorOf(preview(PROJECT_ID, request))).to.include({
      code: 'name_taken',
    })
  })

  it.each([
    ["LaTeX's", '\\textbf'],
    ["a package's", '\\taken'],
    ["an unknown package's", '\\unknown'],
  ])('never turns %s command into the macro made of it', async (_, from) => {
    addDoc('/main.tex', `\\newcommand{\\strong}[1]{${from}{#1}}\\strong{x}`)
    const request = { type: 'macro', from, to: '\\strong' }
    expect(await errorOf(preview(PROJECT_ID, request))).to.include({
      status: 404,
      code: 'not_found',
    })
  })

  it('renames an own macro that has the name of a LaTeX command', async () => {
    addDoc('/main.tex', '\\def\\d{x}\\d')
    await run({ type: 'macro', from: '\\d', to: '\\dd' })
    expect(project.docs[0].lines).to.deep.equal(['\\def\\dd{x}\\dd'])
  })

  it('refuses a label that a listing has', async () => {
    addDoc(
      '/main.tex',
      '\\label{a}\n\\begin{lstlisting}\n(*@\\label{b}@*)\n\\end{lstlisting}'
    )
    expect(await errorOf(preview(PROJECT_ID, label))).to.include({
      code: 'name_taken',
    })
  })

  it('puts the first definition back when the second cannot change', async () => {
    addDoc('/a.tex', '\\label{a}')
    addDoc('/b.tex', '\\label{a}')
    addDoc('/c.tex', '\\ref{a}')
    const write = spies.setDocument.getMockImplementation()
    spies.setDocument
      .mockImplementationOnce(write)
      .mockResolvedValueOnce({ versionConflict: true })
    const paths = ['a.tex', 'b.tex', 'c.tex'].map(path => ({ path }))
    expect(await run(label)).to.deep.equal({ renamed: [], skipped: paths })
    // Undoing: a tracked rename leaves no suggestion behind
    expect(spies.setDocument.mock.calls.map(args => args[7])).to.deep.equal([
      false,
      false,
      true,
    ])
    expect(project.docs.map(doc => doc.lines[0])).to.deep.equal([
      '\\label{a}',
      '\\label{a}',
      '\\ref{a}',
    ])
    expect((await run(label)).renamed).to.have.length(3)
  })

  it('leaves what someone typed since the rename', async () => {
    addDoc('/a.tex', '\\label{a}')
    addDoc('/b.tex', '\\label{a}')
    const write = spies.setDocument.getMockImplementation()
    spies.setDocument
      .mockImplementationOnce(write)
      .mockImplementationOnce(async () => {
        project.docs[0].lines = ['\\label{b} typed']
        return { versionConflict: true }
      })
    expect(await run(label)).to.deep.equal({
      renamed: [{ path: 'a.tex', count: 1 }],
      skipped: [{ path: 'b.tex' }],
    })
    expect(project.docs[0].lines).to.deep.equal(['\\label{b} typed'])
  })

  it('follows citations in the fields of a bib entry', async () => {
    addDoc('/a.bib', '@book{k,}\n@book{x, note = {See \\cite{k}}}')
    await run({ type: 'citation', from: 'k', to: 'n' })
    expect(project.docs[0].lines).to.deep.equal([
      '@book{n,}',
      '@book{x, note = {See \\cite{n}}}',
    ])
  })

  it.each([
    ['a defined name', label, '\\label{a}\\label{b}', 409, 'name_taken'],
    ['a used name', label, '\\label{a}\\ref{b}', 409, 'name_taken'],
    ['an undefined name', label, '\\ref{a}', 404, 'not_found'],
    [
      'a package command',
      { type: 'macro', from: '\\a', to: '\\taken' },
      '\\def\\a{}',
      409,
      'name_taken',
    ],
    [
      'a redefined command',
      { type: 'macro', from: '\\vec', to: '\\b' },
      '\\renewcommand{\\vec}{}',
      404,
      'not_found',
    ],
  ])('refuses %s', async (title, request, text, status, code) => {
    addDoc('/main.tex', text)
    for (const call of [
      () => preview(PROJECT_ID, request),
      () => run(request),
    ]) {
      expect(await errorOf(call())).to.include({ status, code })
    }
    expect(spies.setDocument).not.toHaveBeenCalled()
  })

  it('refuses a key that an uploaded bib file holds', async () => {
    addDoc('/main.tex', '\\cite{k}')
    addDoc('/mine.bib', '@book{mine,}')
    addFile('/refs.bib', '@book{k,}')
    const request = { type: 'citation', from: 'k', to: 'n' }
    expect(await errorOf(preview(PROJECT_ID, request))).to.include({
      status: 409,
      code: 'read_only_file',
      path: 'refs.bib',
    })
    const taken = { type: 'citation', from: 'mine', to: 'k' }
    expect(await errorOf(preview(PROJECT_ID, taken))).to.include({
      code: 'name_taken',
    })
  })

  it('writes with the expected version, tracked when asked', async () => {
    addDoc('/main.tex', '\\label{a}\n\\ref{a}', { version: 7 })
    await run(label, { trackChanges: true })
    expect(spies.setDocument).toHaveBeenCalledWith(
      PROJECT_ID,
      project.docs[0].docId,
      'user',
      ['\\label{b}', '\\ref{b}'],
      'ai-assist',
      true,
      7,
      false
    )
  })

  it('skips a file that moved on', async () => {
    addDoc('/main.tex', '\\label{a}')
    addDoc('/two.tex', '\\ref{a}')
    const files = versions()
    project.docs[1].version++
    expect(await apply(PROJECT_ID, 'user', { ...label, files })).to.deep.equal({
      renamed: [{ path: 'main.tex', count: 1 }],
      skipped: [{ path: 'two.tex' }],
    })
    expect(spies.setDocument).toHaveBeenCalledTimes(1)
  })

  it('reports a race and a failure beside the renamed files', async () => {
    addDoc('/a.tex', '\\label{a}')
    addDoc('/b.tex', '\\ref{a}')
    addDoc('/c.tex', '\\ref{a}')
    spies.setDocument
      .mockResolvedValueOnce({ rev: 2 })
      .mockResolvedValueOnce({ versionConflict: true })
      .mockRejectedValueOnce(new Error('boom'))
    expect(await run(label)).to.deep.equal({
      renamed: [{ path: 'a.tex', count: 1 }],
      skipped: [{ path: 'b.tex' }, { path: 'c.tex' }],
    })
  })

  it('ignores documents that are not in the project', async () => {
    addDoc('/a.tex', '\\label{a}')
    const files = [{ docId: 'f'.repeat(24), version: 1 }]
    const result = await apply(PROJECT_ID, 'user', { ...label, files })
    expect(result).to.deep.equal({ renamed: [], skipped: [{ path: 'a.tex' }] })
    expect(spies.setDocument).not.toHaveBeenCalled()
  })

  it('changes nothing when the definition moved on', async () => {
    addDoc('/a.tex', '\\ref{a}')
    addDoc('/b.tex', '\\label{a}')
    const files = versions()
    project.docs[1].version++
    expect(await apply(PROJECT_ID, 'user', { ...label, files })).to.deep.equal({
      renamed: [],
      skipped: [{ path: 'a.tex' }, { path: 'b.tex' }],
    })
    expect(spies.setDocument).not.toHaveBeenCalled()
  })

  it('leaves the uses alone when writing the definition fails', async () => {
    addDoc('/a.tex', '\\ref{a}')
    addDoc('/b.tex', '\\label{a}')
    spies.setDocument.mockResolvedValueOnce({ versionConflict: true })
    const { renamed } = await run(label)
    expect(renamed).to.deep.equal([])
    expect(spies.setDocument).toHaveBeenCalledTimes(1)
    expect(project.docs[0].lines).to.deep.equal(['\\ref{a}'])
  })

  it('counts a file as renamed when only saving it failed', async () => {
    addDoc('/a.tex', '\\label{a}')
    addDoc('/b.tex', '\\ref{a}')
    const write = spies.setDocument.getMockImplementation()
    spies.setDocument.mockImplementationOnce(async (...args) => {
      await write(...args)
      throw new Error('not saved')
    })
    expect(await run(label)).to.deep.equal({
      renamed: [
        { path: 'a.tex', count: 1 },
        { path: 'b.tex', count: 1 },
      ],
      skipped: [],
    })
    expect(project.docs[1].lines).to.deep.equal(['\\ref{b}'])
  })

  it('reports a file that uses the name only since the preview', async () => {
    addDoc('/a.tex', '\\label{a}')
    const files = versions()
    addDoc('/b.tex', '\\ref{a}')
    expect(await apply(PROJECT_ID, 'user', { ...label, files })).to.deep.equal({
      renamed: [{ path: 'a.tex', count: 1 }],
      skipped: [{ path: 'b.tex' }],
    })
  })

  it('finishes the files that a rename skipped', async () => {
    addDoc('/a.tex', '\\label{a}')
    addDoc('/b.tex', '\\ref{a}')
    const files = versions()
    project.docs[1].version++
    await apply(PROJECT_ID, 'user', { ...label, files })
    const again = await preview(PROJECT_ID, label)
    expect(again.files.map(({ path }) => path)).to.deep.equal(['b.tex'])
    expect(await run(label)).to.deep.equal({
      renamed: [{ path: 'b.tex', count: 1 }],
      skipped: [],
    })
    expect(project.docs[1].lines).to.deep.equal(['\\ref{b}'])
  })

  it('follows macros and files that hold the name', async () => {
    addDoc(
      '/main.tex',
      '\\newcommand{\\figref}[1]{Fig.~\\ref{#1}}\n\\label{a}\\figref{a}'
    )
    addDoc('/plot.tikz', '\\node {\\ref{a}};')
    expect((await run(label)).renamed).to.deep.equal([
      { path: 'main.tex', count: 2 },
      { path: 'plot.tikz', count: 1 },
    ])
    expect(project.docs[0].lines[1]).to.equal('\\label{b}\\figref{b}')
    expect(project.docs[1].lines).to.deep.equal(['\\node {\\ref{b}};'])
  })

  it('keeps the part of a name that a macro adds', async () => {
    addDoc('/main.tex', '\\label{fig:a}\\fr{a}')
    addDoc('/x.sty', '\\newcommand{\\fr}[1]{\\ref{fig:#1}}')
    const rename = to => ({ type: 'label', from: 'fig:a', to })
    const error = await errorOf(preview(PROJECT_ID, rename('plot')))
    expect(error).to.include({
      status: 409,
      code: 'built_by_macro',
      path: 'main.tex',
    })
    await run(rename('fig:b'))
    expect(project.docs[0].lines).to.deep.equal(['\\label{fig:b}\\fr{b}'])
  })

  it('refuses a name that a macro also uses for something else', async () => {
    addDoc(
      '/main.tex',
      '\\newcommand{\\pic}[1]{\\includegraphics{#1}\\label{#1}}\n\\pic{a}'
    )
    expect(await errorOf(preview(PROJECT_ID, label))).to.include({
      code: 'built_by_macro',
    })
  })

  it('gives open editors the new labels', async () => {
    addDoc('/a.tex', '\\label{a}')
    addDoc('/b.tex', 'nothing')
    await run(label)
    expect(spies.emitToRoom.mock.calls).to.deep.equal([
      [
        PROJECT_ID,
        'broadcastDocMeta',
        { docId: project.docs[0].docId, meta: { labels: ['/a.tex'] } },
      ],
    ])
  })

  it('has open editors read the citation keys again', async () => {
    addDoc('/a.bib', '@book{k,}')
    await run({ type: 'citation', from: 'k', to: 'n' })
    expect(spies.emitToRoom.mock.calls).to.deep.equal([
      [PROJECT_ID, 'references:keys:updated', [], true],
    ])
  })

  it('reports the rename when the editors cannot be told', async () => {
    addDoc('/a.tex', '\\label{a}')
    spies.getMeta.mockRejectedValueOnce(new Error('down'))
    expect((await run(label)).renamed).to.have.length(1)
  })

  it('renames an own macro that is redefined later', async () => {
    addDoc('/main.tex', '\\newcommand{\\foo}{x}\n\\renewcommand{\\foo}{y}\\foo')
    await run({ type: 'macro', from: '\\foo', to: '\\baz' })
    expect(project.docs[0].lines).to.deep.equal([
      '\\newcommand{\\baz}{x}',
      '\\renewcommand{\\baz}{y}\\baz',
    ])
  })
})
