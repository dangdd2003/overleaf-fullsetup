import { describe, expect, it, vi } from 'vitest'

vi.mock('../../../app/src/ProjectIndex.mjs', () => ({}))
vi.mock('../../../../../app/src/Features/Docstore/DocstoreManager.mjs', () => ({
  default: { promises: {} },
}))
const { scan } = await import('../../../shared/latex-scanner.mjs')
const { scan: scanAny } = await import('../../../shared/scanner.mjs')
const { describeLabel } = await import('../../../app/src/TargetLookup.mjs')
const { describeHayagriva, describeTypstLabel, typstText } =
  await import('../../../app/src/TypstTarget.mjs')

const SIZE = 2 * 1024 * 1024
const fill = part => part.repeat(Math.floor(SIZE / part.length))

// A document is untrusted and is read on the web process's main thread: the
// largest one allowed must not hold up other users
describe('scanning a hostile document of the largest size', () => {
  it.each([
    ['open addresses', fill('\\url{')],
    ['open options', fill('\\begin{lstlisting}[')],
    ['open code', fill('\\lstinline[')],
    ['open groups', fill('\\ref{')],
    ['open written files', fill('\\begin{filecontents}{a.bib}\n')],
    ['open definitions', fill('\\newcommand{\\a}[')],
    ['definitions without a body', fill('\\def\\a ')],
    ['open lists', fill('\\cites(')],
    ['open labels', fill('\\begin{a}[label=')],
    ['open conditions', fill('\\iffalse ')],
    ['open nested conditions', fill('\\iffalse\\ifx ') + '\\fi'],
    ['open volumes', fill('\\volcites{1}{')],
    ['open branches', fill('\\iftoggle{')],
    ['many branches', fill('\\iftoggle{a}{b}{c}')],
    ['many conditions', fill('\\ifx\\label{a}')],
    ['open addresses with options', fill('\\href[')],
    ['open code of a language', fill('\\mintinline[')],
    ['open amsrefs entries', fill('\\bib{a}{b}{')],
    ['open packages', fill('\\usepackage{a,')],
    ['many packages', fill('\\usepackage{a,b,c}')],
    ['a long list', `\\ref{${fill('a,')}}`],
    ['open long lists', fill(`\\ref{${'a,'.repeat(5000)}`)],
    ['nested macros', fill('\\newcommand{\\a}[1]{\\ref{#1}')],
    ['macros', fill('\\newcommand{\\a}[1]{\\ref{#1}}')],
    [
      'macros with many names',
      fill(`\\newcommand{\\a}[9]{${'\\ref{#1}'.repeat(110)}}`),
    ],
  ])('reads %s quickly', (_, text) => {
    const start = performance.now()
    scan(text, 'main.tex')
    expect(performance.now() - start).toBeLessThan(3000)
  })

  // The browser asks for everything, after each change
  it('reads every command and macro quickly', () => {
    const text = fill('\\ref{a}\\foo\\cite[p. 3]{b,c} text ')
    const start = performance.now()
    scan(text, 'main.tex', { macros: { has: () => true }, spans: true })
    expect(performance.now() - start).toBeLessThan(1500)
  })

  it('reads the calls of a macro with many names quickly', () => {
    const body = '\\ref{#1}\\ref{a#1}\\ref{b#1}\\cite{#1}\\label{#1}'.repeat(20)
    const { wrappers } = scan(`\\newcommand{\\a}[1]{${body}}`, 'main.tex')
    const start = performance.now()
    scan(fill('\\a{x}'), 'main.tex', { wrappers: new Map(wrappers) })
    expect(performance.now() - start).toBeLessThan(2500)
  })

  const everything = { macros: { has: () => true }, spans: true }
  const backticks = Array.from({ length: 2000 }, (_, i) =>
    '`'.repeat(2000 - i)
  )

  it.each([
    ['hashes', fill('#')],
    ['links that end at a bracket', fill('http://)')],
    ['open content', fill('#[')],
    ['open brackets', fill('#(')],
    ['calls', '#f' + fill('(a)')],
    ['fields', '#a' + fill('.a')],
    ['labels', fill('<a>')],
    ['open labels', fill('<a')],
    ['references', fill('@a:')],
    ['a long reference', '@' + fill('a:')],
    ['raw text that is longer each time', backticks.join('#x ')],
    ['raw text in maths', '$' + backticks.join('#x')],
    ['open comments', fill('/*')],
    ['open strings', fill('#x "')],
    ['open maths', '$' + fill('ab(')],
    ['maths with named arguments', '$ab(' + fill('ab-')],
    ['definitions', fill('#let a = 1\n')],
    ['patterns', '#let ' + fill('(a, ')],
    ['imports', fill('#import "a.typ": *\n#a\n')],
    ['imported names', '#import "a": ' + fill('a, ')],
    ['imported fields', '#import "a": a' + fill('.a')],
    ['nested items', fill('- ')],
    ['open functions', '#' + fill('(x: ')],
    ['functions of functions', '#{' + fill('x => ')],
    ['sums', '#(' + fill('a + ') + 'a)'],
    ['branches', '#if a {}' + fill(' else if a {}')],
    ['open strong text', fill('*_')],
    ['links', fill('http://a.b/((')],
    ['blocks', '#{' + fill('{')],
    ['statements', '#{' + fill('a;')],
    ['arguments', '#let f(' + fill('a, ') + ') = 1'],
    ['a list', '#{(' + fill('a, ') + ') = 1}'],
  ])('reads %s in Typst quickly', (_, text) => {
    for (const options of [{}, everything]) {
      const start = performance.now()
      scanAny(text, 'main.typ', options)
      expect(performance.now() - start).toBeLessThan(3000)
    }
  })

  it('reads an ordinary Typst document quickly', () => {
    const text = fill('= A <a>\nText @a #foo(1)[y] $a + b$.\n#let foo(x) = x\n')
    const start = performance.now()
    scanAny(text, 'main.typ', everything)
    expect(performance.now() - start).toBeLessThan(2000)
  })

  it.each([
    ['keys', fill('a:\n type: b\n')],
    ['a long line', fill('a: {type: ')],
    ['one key', fill('a')],
    ['spaces', fill('a: \n' + ' '.repeat(900) + '\n')],
  ])('reads %s in a YAML file quickly', (_, text) => {
    const start = performance.now()
    scanAny(text, 'refs.yml')
    expect(performance.now() - start).toBeLessThan(3000)
  })

  it.each([
    'a, ',
    '#footnote[',
    '#a(',
    '#a[',
    '/*',
    '<a',
    '\\u{',
    '"a", ',
    '`',
    ' ',
    '[',
  ])('describes a Typst target made of %j quickly', part => {
    const text = fill(part)
    const start = performance.now()
    typstText(text)
    for (const type of ['heading', 'text', 'raw', 'equation', 'other']) {
      const element = { type, start: 0, end: text.length }
      describeTypstLabel(text, { element, start: text.length })
    }
    describeHayagriva(`a:\n  author: [${text}`, { entryStart: 0 })
    describeHayagriva(`a: {${text}}`, { entryStart: 0 })
    describeHayagriva(`a:\n  title:\n   - ${text}`, { entryStart: 0 })
    expect(performance.now() - start).toBeLessThan(500)
  })

  it.each([
    ['open crossrefs', fill('crossref={a')],
    ['open entries', fill('@a{b')],
    ['bare at signs', fill('@ ')],
  ])('reads %s in a .bib file quickly', (_, text) => {
    const start = performance.now()
    scan(text, 'refs.bib')
    expect(performance.now() - start).toBeLessThan(3000)
  })

  it.each([
    [
      'environments that never match',
      fill('\\begin{figure}\\end{table}'),
      SIZE - 100,
    ],
    [
      'unclosed environments, then other ends',
      '\\begin{figure}'.repeat(70_000) + '\\end{table}'.repeat(90_000),
      SIZE - 200_000,
    ],
    [
      'nested tables with captions',
      '\\begin{figure}' +
        '\\begin{table}\\end{table}\\caption{a}'.repeat(50_000) +
        '\\end{figure}',
      20,
    ],
    ['items', '\\begin{itemize}' + fill('\\item ') + '\\end{itemize}', 1000],
    ['open footnotes', fill('\\footnote{'), SIZE - 100],
  ])('describes a label among %s quickly', (_, text, offset) => {
    const start = performance.now()
    describeLabel(text, offset)
    expect(performance.now() - start).toBeLessThan(3000)
  })
})
