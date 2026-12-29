import { beforeEach, describe, expect, it } from 'vitest'
import {
  addDoc,
  addFile,
  mockProject,
  PROJECT_ID,
  project,
  reset,
} from './helpers.mjs'

mockProject()
const { clearCache } = await import('../../../app/src/ProjectIndex.mjs')
const { findProblems } = await import('../../../app/src/Problems.mjs')
const { apply, preview } = await import('../../../app/src/Rename.mjs')
const { findTarget } = await import('../../../app/src/TargetLookup.mjs')
const { findUsages } = await import('../../../app/src/Usages.mjs')

const idOf = path => project.docs.find(doc => doc.path === path).docId
const textOf = path =>
  project.docs.find(doc => doc.path === path).lines.join('\n')

const target = (type, name, { from = '/main.typ', module } = {}) =>
  findTarget(PROJECT_ID, type, name, idOf(from), module)

async function usages(type, name, { from = '/main.typ', module } = {}) {
  const found = await findUsages(PROJECT_ID, type, name, idOf(from), module)
  return found.files.map(({ path, usages }) => `${path} ${usages.length}`)
}

async function problems(path = '/main.typ') {
  const { problems } = await findProblems(PROJECT_ID, idOf(path))
  return problems.map(({ problem, type, name, path, line }) =>
    [problem, type, name, path, line].filter(Boolean).join(' ')
  )
}

const request = (type, from, to, { doc = '/main.typ', module } = {}) => ({
  type,
  from,
  to,
  docId: idOf(doc),
  module,
})

async function rename(...args) {
  const { skipped } = await apply(PROJECT_ID, 'user', {
    ...request(...args),
    files: project.docs.map(({ docId, version }) => ({ docId, version })),
  })
  expect(skipped).to.deep.equal([])
}

const errorOf = (...args) =>
  preview(PROJECT_ID, request(...args)).then(
    () => expect.fail('it did not fail'),
    ({ status, code }) => `${status} ${code}`
  )

beforeEach(() => {
  reset()
  clearCache()
})

describe('Typst: go to target', () => {
  it.each([
    ['= The *big* title <a>', { kind: 'section', title: 'The big title' }],
    ['#heading(level: 2)[Title] <a>', { kind: 'section', title: 'Title' }],
    [
      '$ x + y $ <a>',
      { kind: 'equation', math: 'x + y', mathLanguage: 'typst' },
    ],
    [
      '#figure(image("a.png"), caption: [A #emph[red] cat]) <a>',
      { kind: 'figure', title: 'A red cat' },
    ],
    [
      '#figure(table(columns: 2)[a][b], caption: "Cats") <a>',
      { kind: 'table', title: 'Cats' },
    ],
    [
      '#figure(kind: table, caption: [Cats], mine()) <a>',
      { kind: 'table', title: 'Cats' },
    ],
    ['Text #footnote[A *note*.] <a>', { kind: 'other', text: 'A note.' }],
    ['Old text.\n\nSome _text_ <a>', { kind: 'other', text: 'Some text' }],
    ['- one\n- two x <a>', { kind: 'other', text: 'two x' }],
    ['```py\nprint(1)\n``` <a>', { kind: 'other', text: 'print(1)' }],
    [
      '#let thm(..x) = x\n#thm("Euler", label: <a>)[Let $x$ be]',
      { kind: 'other', title: 'Euler', text: 'Let x be' },
    ],
    [
      '#let thm(..x) = x\n#thm(<a>)[Let $x$ be]',
      { kind: 'other', text: 'Let x be' },
    ],
  ])('describes the label in %s', async (text, expected) => {
    addDoc('/main.typ', '#include "a.typ"\n@a')
    addDoc('/a.typ', text)
    const found = await target('label', 'a')
    expect(found).to.deep.include({ type: 'label', path: 'a.typ', ...expected })
    expect(found.line).to.equal(text.split('<a>')[0].split('\n').length)
  })

  it('finds a citation key for an @name that is no label', async () => {
    addDoc('/main.typ', '@k #bibliography("refs.bib")')
    addFile('/refs.bib', '@book{k, title={{T}itle}, author={A and B}}')
    expect(await target('label', 'k')).to.deep.include({
      type: 'citation',
      path: 'refs.bib',
      title: 'Title',
      author: 'A; B',
    })
    addDoc('/z.typ', '= Label <k>')
    clearCache()
    expect(await target('label', 'k')).to.deep.include({ type: 'label' })
    expect(await target('citation', 'k')).to.deep.include({ type: 'citation' })
  })

  it('reads an entry of a YAML bibliography', async () => {
    addDoc('/main.typ', '@k #bibliography("b/refs.yml")')
    addDoc(
      '/b/refs.yml',
      `k:
  type: article
  title: "The \\"title\\""
  author: ["Doe, Jane", Roe]
  date: 2020-01-02
  parent:
    type: periodical
    title: Journal
m:
  type: book
  title:
    value: Book
  author:
    - Doe, Jane
    - name: Roe
`
    )
    expect(await target('label', 'k')).to.deep.include({
      type: 'citation',
      path: 'b/refs.yml',
      title: 'The "title"',
      author: 'Doe, Jane; Roe',
      year: '2020',
    })
    expect(await target('citation', 'm')).to.deep.include({
      title: 'Book',
      author: 'Doe, Jane; Roe',
    })
  })

  it('reads an uploaded YAML file only when it is a bibliography', async () => {
    addDoc('/main.typ', '#bibliography("refs.yaml")')
    addFile('/refs.yaml', 'k:\n  type: book')
    addFile('/ci.yaml', 'j:\n  type: book')
    expect(await target('citation', 'k')).to.deep.include({ path: 'refs.yaml' })
    expect(await target('citation', 'j')).to.equal(null)
  })

  it('follows imports to a function', async () => {
    addDoc('/main.typ', '#import "lib/a.typ": *\n#import "lib/a.typ"\n#foo')
    addDoc('/lib/a.typ', '#import "b.typ": foo, bar as baz\n#import "/c.typ"')
    addDoc('/lib/b.typ', '#let foo = 1\n#let bar(x) = x')
    addDoc('/c.typ', '#let foo = 2')
    const place = { path: 'lib/b.typ', line: 1, column: 5 }
    expect(await target('macro', 'foo')).to.deep.include(place)
    expect(
      await target('macro', 'foo', { module: 'lib/a.typ' })
    ).to.deep.include(place)
    expect(
      await target('macro', 'foo', { module: '../c.typ', from: '/lib/b.typ' })
    ).to.deep.include({ path: 'c.typ' })
    expect(await target('macro', 'baz')).to.deep.include({ path: 'lib/a.typ' })
    expect(await target('macro', 'bar')).to.equal(null)
    expect(await target('macro', 'text')).to.equal(null)
  })

  it('survives files that import each other', async () => {
    addDoc('/main.typ', '#import "a.typ": *')
    addDoc('/a.typ', '#import "main.typ": *\n#import "a.typ": foo')
    expect(await target('macro', 'foo')).to.equal(null)
  })
})

describe('Typst: find usages', () => {
  it('finds a label in all files', async () => {
    addDoc('/a.typ', '= A <x>')
    addDoc('/main.typ', '@x. @x[p. 3] #link(<x>)[y] #query(<x>) `@x` @x-y')
    expect(await usages('label', 'x')).to.deep.equal(['a.typ 1', 'main.typ 4'])
  })

  it('finds a key, where no label has its name', async () => {
    addDoc('/main.typ', '@k #cite(<k>) @j')
    addDoc('/old.tex', '\\cite{k}')
    addDoc('/refs.bib', '@book{k,}\n@book{j,}')
    addDoc('/z.typ', '= J <j> #cite(<j>)')
    const files = ['main.typ 2', 'old.tex 1', 'refs.bib 1']
    expect(await usages('label', 'k')).to.deep.equal(files)
    expect(await usages('citation', 'k')).to.deep.equal(files)
    expect(await usages('citation', 'k', { from: '/old.tex' })).to.deep.equal(
      files
    )
    expect(await usages('citation', 'j')).to.deep.equal([
      'refs.bib 1',
      'z.typ 1',
    ])
    expect(await usages('label', 'j')).to.deep.equal(['main.typ 1', 'z.typ 1'])
  })

  it('finds a function only where it is the same one', async () => {
    addDoc('/a.typ', '#let foo = 1\n#let f(foo) = foo\n#foo')
    addDoc('/b.typ', '#let foo = 2\n#foo')
    addDoc('/c.typ', '#import "a.typ": foo\n#foo #{ let foo = 3; foo }')
    addDoc('/main.typ', '#import "a.typ"\n#import "b.typ": *\n#foo #a.foo')
    const a = ['a.typ 2', 'c.typ 2', 'main.typ 1']
    expect(await usages('macro', 'foo', { from: '/a.typ' })).to.deep.equal(a)
    expect(
      await usages('macro', 'foo', { from: '/c.typ', module: 'a.typ' })
    ).to.deep.equal(a)
    expect(await usages('macro', 'foo')).to.deep.equal([
      'b.typ 2',
      'main.typ 1',
    ])
  })

  it('finds a function of Typst itself', async () => {
    addDoc('/a.typ', '#let text = 1\n#text')
    addDoc('/main.typ', '#text[a] #set text(red)')
    expect(await usages('macro', 'text')).to.deep.equal(['main.typ 2'])
  })
})

describe('Typst: warnings', () => {
  it('finds references and citations to nothing', async () => {
    addDoc(
      '/main.typ',
      '= A <a>\n@a @b @k #link(<c>)[] #query(<d>) #cite(<e>) #cite(<k>)\n' +
        '#bibliography("refs.bib")'
    )
    addDoc('/refs.bib', '@book{k,}')
    expect(await problems()).to.deep.equal([
      'undefined label b',
      'undefined label c',
      'undefined citation e',
    ])
  })

  it('needs no bibliography to miss a label', async () => {
    addDoc('/main.typ', '@b')
    expect(await problems()).to.deep.equal(['undefined label b'])
  })

  it.each([
    ['a label of another file', '@b', '= B <b>'],
    ['a label for a function', '#let f(..x) = x\n#f(<b>) @b'],
    ['a package', '#import "@preview/a:1.0.0": *\n@b'],
    ['a package in another file', '@b', '#import "@preview/a:1.0.0": *'],
    ['a label that is made up', '#let f(x) = [a #label("b" + x)]\n@b1'],
    ['a file that is not there', '#include "made.typ"\n@b'],
    ['a bibliography that is not there', '@b #bibliography("c.bib")'],
    ['a bibliography that is made up', '@b #bibliography(a + "c.bib")'],
    ['another look of references', '#show ref: it => [x]\n@b'],
    ['a comment', '// @b'],
  ])('says nothing with %s', async (_, text, other = '') => {
    addDoc('/main.typ', text)
    addDoc('/z.typ', other)
    expect(await problems()).to.deep.equal([])
  })

  it('still finds a missing label when only the keys are unsure', async () => {
    addDoc('/main.typ', '@a #link(<b>)[] #cite(<c>) #bibliography("c.bib")')
    expect(await problems()).to.deep.equal(['undefined label b'])
  })

  it('finds a repeated label only when something points to it', async () => {
    addDoc('/main.typ', '= A <a>\n= B <a>\n= C <c>\n= D <c>\n@a')
    expect(await problems()).to.deep.equal(['duplicate label a main.typ 1'])
  })

  it('finds a repeated label in files that are typeset together', async () => {
    addDoc('/main.typ', '#include "ch/a.typ"\n#include "/ch/b.typ"')
    addDoc('/ch/a.typ', '= A <a>\n#include "c.typ"')
    addDoc('/ch/b.typ', '= B <a>')
    addDoc('/ch/c.typ', '@a')
    addDoc('/copy.typ', '= A <a>')
    expect(await problems('/ch/a.typ')).to.deep.equal([
      'duplicate label a ch/b.typ',
    ])
    expect(await problems('/copy.typ')).to.deep.equal([])
  })

  it('does not count a label in a branch or a function', async () => {
    addDoc(
      '/main.typ',
      '#if x [= A <a>] else [= A <a>]\n#let f(x) = [= A <a>]\n@a'
    )
    expect(await problems()).to.deep.equal([])
  })
})

describe('Typst: rename', () => {
  it('renames a label and leaves the punctuation after it', async () => {
    addDoc('/main.typ', '@a. @a: @a[x] @a.b #link(<a>)[a] #label("a") `@a`')
    addDoc('/z.typ', '= A <a>')
    await rename('label', 'a', 'fig:b')
    expect(textOf('/main.typ')).to.equal(
      '@fig:b. @fig:b: @fig:b[x] @a.b #link(<fig:b>)[a] #label("fig:b") `@a`'
    )
    expect(textOf('/z.typ')).to.equal('= A <fig:b>')
  })

  it('renames a key in Typst, LaTeX and .bib files', async () => {
    addDoc('/main.typ', '@k #cite(<k>)')
    addDoc('/old.tex', '\\cite{k} \\ref{k}')
    addDoc('/refs.bib', '@book{k,}')
    await rename('label', 'k', 'n')
    expect(textOf('/main.typ')).to.equal('@n #cite(<n>)')
    expect(textOf('/old.tex')).to.equal('\\cite{n} \\ref{k}')
    expect(textOf('/refs.bib')).to.equal('@book{n,}')
    expect(await errorOf('citation', 'n', 'a+b', { doc: '/old.tex' })).to.equal(
      '400 invalid_name'
    )
  })

  it('renames a function where it is the same one', async () => {
    addDoc('/lib.typ', '#let foo(x) = x\n#let g(foo) = foo\n#foo(1)')
    addDoc('/main.typ', '#import "lib.typ": foo, g\n#foo(foo: 1) $foo(x)$ foo')
    addDoc('/other.typ', '#import "lib.typ" as l\n#l.foo[a] #let foo = 1')
    addDoc('/x.tex', '\\foo')
    await rename('macro', 'foo', 'bar', { module: 'lib.typ' })
    expect(textOf('/lib.typ')).to.equal(
      '#let bar(x) = x\n#let g(foo) = foo\n#bar(1)'
    )
    expect(textOf('/main.typ')).to.equal(
      '#import "lib.typ": bar, g\n#bar(foo: 1) $bar(x)$ foo'
    )
    expect(textOf('/other.typ')).to.equal(
      '#import "lib.typ" as l\n#l.bar[a] #let foo = 1'
    )
  })

  it('renames what an earlier rename left behind', async () => {
    addDoc('/lib.typ', '#let new = 1')
    addDoc('/main.typ', '#import "lib.typ": old\n#old')
    await rename('macro', 'old', 'new', { module: 'lib.typ' })
    expect(textOf('/main.typ')).to.equal('#import "lib.typ": new\n#new')
  })

  it.each([
    ['label', 'a', 'x y', '400 invalid_name'],
    ['label', 'a', 'x.', '400 invalid_name'],
    ['label', 'a', 'b', '409 name_taken'],
    ['label', 'a', 'key', '409 name_taken'],
    ['label', 'nothing', 'x', '404 not_found'],
    ['label', 'key', 'a', '409 name_taken'],
    ['macro', 'foo', '1x', '400 invalid_name'],
    ['macro', 'foo', 'let', '400 invalid_name'],
    // $x-y$ would be a difference
    ['macro', 'foo', 'x-y', '400 invalid_name'],
    ['macro', 'foo', 'text', '409 name_taken'],
    ['macro', 'foo', 'arg', '409 name_taken'],
    ['macro', 'text', 'x', '404 not_found'],
    ['macro', 'p', 'x', '409 built_by_macro'],
  ])('does not rename the %s %s to %s', async (type, from, to, expected) => {
    addDoc(
      '/main.typ',
      '= A <a>\n= B <b>\n@key #text[@a] #let foo = 1\n' +
        '$foo$ #let f(arg) = arg #let (p, q) = v'
    )
    addDoc('/refs.bib', '@book{key,}')
    expect(await errorOf(type, from, to)).to.equal(expected)
  })

  it('leaves a label that code may build from its name', async () => {
    addDoc('/main.typ', '#let f(x) = [a #label(x)]\n#f("a")')
    addDoc('/z.typ', '= A <a>')
    expect(await errorOf('label', 'a', 'b')).to.equal('409 built_by_macro')
  })
})

describe('LaTeX and Typst in one project', () => {
  beforeEach(() => {
    addDoc(
      '/main.tex',
      '\\label{a}\\ref{a}\\ref{t}\\cite{k}\\newcommand{\\x}{}'
    )
    addDoc('/main.typ', '= A <a>\n= T <t>\n@a')
    addDoc('/refs.bib', '@book{k,}')
  })

  it('keeps their labels apart', async () => {
    expect(await target('label', 'a')).to.deep.include({ path: 'main.typ' })
    expect(await findTarget(PROJECT_ID, 'label', 'a')).to.deep.include({
      path: 'main.tex',
    })
    expect(await findTarget(PROJECT_ID, 'label', 't')).to.equal(null)
    expect(await usages('label', 'a')).to.deep.equal(['main.typ 2'])
    expect(
      (await findUsages(PROJECT_ID, 'label', 'a')).files.map(file => file.path)
    ).to.deep.equal(['main.tex'])
    expect(await problems('/main.tex')).to.deep.equal(['undefined label t'])
    expect(await problems()).to.deep.equal([])
  })

  it('renames in one of them', async () => {
    await rename('label', 'a', 'b')
    expect(textOf('/main.typ')).to.equal('= A <b>\n= T <t>\n@b')
    expect(textOf('/main.tex')).to.contain('\\label{a}\\ref{a}')
    await rename('label', 'a', 'u', { doc: '/main.tex' })
    expect(textOf('/main.tex')).to.contain('\\label{u}\\ref{u}')
    expect(textOf('/main.typ')).to.equal('= A <b>\n= T <t>\n@b')
  })
})

describe('A LaTeX project with files of other languages', () => {
  const yaml = 'k:\n  type: book\n  title: Mine'

  beforeEach(() => {
    addDoc('/main.tex', '\\cite{k}')
    addDoc('/refs.bib', '@book{k, title={A}}')
    addDoc('/conf.yml', yaml)
  })

  it('leaves the keys of YAML files alone', async () => {
    expect(await usages('citation', 'k', { from: '/main.tex' })).to.deep.equal([
      'main.tex 1',
      'refs.bib 1',
    ])
    await rename('citation', 'k', 'new', { doc: '/main.tex' })
    expect(textOf('/main.tex')).to.equal('\\cite{new}')
    expect(textOf('/refs.bib')).to.equal('@book{new, title={A}}')
    expect(textOf('/conf.yml')).to.equal(yaml)
  })

  it('minds a label of Typst only when Typst uses the key', async () => {
    addDoc('/notes.typ', '= Title <new>')
    await rename('citation', 'k', 'new', { doc: '/main.tex' })
    expect(textOf('/refs.bib')).to.equal('@book{new, title={A}}')
  })

  it('minds that label when Typst uses the key', async () => {
    addDoc('/notes.typ', '= Title <new>\n@k')
    expect(
      await errorOf('citation', 'k', 'new', { doc: '/main.tex' })
    ).to.equal('409 name_taken')
  })
})

describe('Typst: names that are hard to follow', () => {
  const renamed = async (files, options = {}) => {
    for (const [path, text] of Object.entries(files)) addDoc(path, text)
    await rename('macro', 'foo', 'bar', options)
    return project.docs.map(({ lines }) => lines.join('\n'))
  }

  it.each([
    [
      '#let foo(n) = if n > 0 { foo(n - 1) } else { 0 }\n#foo(2)',
      '#let bar(n) = if n > 0 { bar(n - 1) } else { 0 }\n#bar(2)',
    ],
    [
      '#let foo = 1\n#let foo = foo + foo\n#foo',
      '#let bar = 1\n#let bar = bar + bar\n#bar',
    ],
  ])('renames a definition that uses the name: %s', async (text, expected) => {
    expect(await renamed({ '/main.typ': text })).to.deep.equal([expected])
  })

  const definition = '#let foo = [x]'

  it.each([
    [
      'a file in a file',
      '#import "b.typ"\n#b.lib.foo',
      '#import "b.typ"\n#b.lib.bar',
    ],
    [
      'an imported field',
      '#import "b.typ": lib.foo\n#foo $foo$',
      '#import "b.typ": lib.bar\n#bar $bar$',
    ],
    [
      'an imported file',
      '#import "b.typ": lib\n#lib.foo',
      '#import "b.typ": lib\n#lib.bar',
    ],
  ])('follows %s', async (name, text, expected) => {
    const files = {
      '/main.typ': text,
      '/a.typ': definition,
      '/b.typ': '#import "a.typ" as lib',
    }
    expect(await renamed(files, { doc: '/a.typ' })).to.deep.equal([
      expected,
      '#let bar = [x]',
      '#import "a.typ" as lib',
    ])
  })

  it.each([
    '#import "a.typ"\n#let lib = a\n#lib.foo',
    '#import "a.typ"\n#let f(l) = l.foo\n#f(a)',
    '#import "a.typ"\n#let d = (m: a)\n#d.m.foo',
    '#import "a.typ"\n#let lib = a\n#import lib: foo\n#foo',
    '#import "a.typ"\n#let lib = a\n#import lib: *\n#foo',
  ])('refuses when a file is given to something: %s', async text => {
    addDoc('/main.typ', text)
    addDoc('/a.typ', definition)
    expect(await errorOf('macro', 'foo', 'bar', { doc: '/a.typ' })).to.equal(
      '409 built_by_macro'
    )
  })

  it('does not mind fields of other values', async () => {
    const text =
      '#import "a.typ"\n#show heading: it => it.foo\n#let d = (foo: 1)\n#d.foo'
    const files = { '/main.typ': `${text} #a.foo`, '/a.typ': definition }
    expect(await renamed(files, { doc: '/a.typ' })).to.deep.equal([
      `${text} #a.bar`,
      '#let bar = [x]',
    ])
  })

  it('refuses when label() can make a citation key', async () => {
    addDoc('/main.typ', '#let key = "k"\n#cite(label(key)) @k')
    addDoc('/refs.bib', '@book{k, title={A}}')
    expect(await errorOf('citation', 'k', 'new')).to.equal('409 built_by_macro')
  })
})

describe('Typst: YAML bibliographies', () => {
  it.each([
    '\uFEFFk:\n  type: Book',
    'k:\n  "type": Book',
    'k: {title: T, "type": Book}',
    'k :\n  type: Book',
    '  k:\n    type: Book',
    '{k: {type: Book, title: T}}',
    'b: &b\n  type: Book\nk: *b',
  ])('does not warn of the key in %j', async yaml => {
    addDoc('/main.typ', '@k #bibliography("refs.yml")')
    addDoc('/refs.yml', yaml)
    expect(await problems()).to.deep.equal([])
  })

  it('still warns of a missing key', async () => {
    addDoc('/main.typ', '@k #bibliography("refs.yml")')
    addDoc(
      '/refs.yml',
      "# Books\n---\nm:\n  type: Book\n  author:\n  - A\n\n'n':\n  title: T\n  type: Book"
    )
    addDoc('/other.yml', '- a\n- b')
    expect(await problems()).to.have.length(1)
  })

  it('finds the place of a key after a byte order mark', async () => {
    addDoc('/main.typ', '@k #bibliography("refs.yml")')
    addDoc('/refs.yml', '\uFEFFk :\n  type: Book')
    await rename('citation', 'k', 'new')
    expect(textOf('/refs.yml')).to.equal('\uFEFFnew :\n  type: Book')
  })
})

describe('Typst: keys and labels of other files', () => {
  it.each(['smith:2024', '-k'])('keeps a YAML key named %s', async key => {
    addDoc('/main.typ', '@k #bibliography("refs.yml")')
    addDoc('/refs.yml', 'k:\n  type: Book')
    await rename('citation', 'k', key)
    expect(textOf('/refs.yml')).to.equal(`${key}:\n  type: Book`)
    expect(await problems()).to.deep.equal([])
  })

  it.each(['*k', '&k', '!k', 'k:'])(
    'does not write %s as a YAML key',
    async key => {
      addDoc('/main.typ', '#bibliography("refs.yml")')
      addDoc('/refs.yml', 'k:\n  type: Book')
      expect(await errorOf('citation', 'k', key)).to.equal('400 invalid_name')
    }
  )

  it.each(['refs.yml', 'other.bib', 'part.tex'])(
    'warns of nothing when %s is included',
    async file => {
      addDoc('/main.typ', `#include "${file}"\n= A <a>\n@a`)
      addDoc(`/${file}`, '\\label{a}')
      expect(await problems()).to.deep.equal([])
    }
  )
})
