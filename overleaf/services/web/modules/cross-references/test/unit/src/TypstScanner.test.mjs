import { describe, expect, it } from 'vitest'
import { languageOf, scan } from '../../../shared/scanner.mjs'
import {
  isTypstLabel,
  isTypstName,
  scanTypst,
} from '../../../shared/typst-scanner.mjs'

const all = { macros: { has: () => true }, spans: true }
const names = list => list.map(({ name }) => name)
const labels = text => names(scanTypst(text).labelDefs.filter(d => !d.isLost))
const uses = text => names(scanTypst(text).labelUses)

describe('TypstScanner', () => {
  it.each([
    ['a heading', '= A <a>', ['a']],
    ['a paragraph', 'Text <a>', ['a']],
    ['an equation', '$ x $ <eq:a.b_c-1>', ['eq:a.b_c-1']],
    ['code', '#figure[x] <a>', ['a']],
    ['a label over blank lines', 'Text\n\n<a>', ['a']],
    ['nested content', '#box[Text <a>] <b>', ['a', 'b']],
    ['a function that is called', '#label("a b")\nx #label("c d")', ['c d']],
    ['other scripts', 'Text <Überschrift>', ['Überschrift']],
    ['a list item', '- one <a>\n+ two <b>', ['a', 'b']],
    ['the last of two labels', '= A <a> <b>', ['b']],
    ['nothing before the label', '<a>', []],
    ['a rule before the label', '#set text(red)\n<a>', []],
    ['a comment', 'x // <a>\n/* <b> /* <c> */ <d> */ y <e>', ['e']],
    ['raw text', '`<a>` ```typ\nx <b>\n``` ``<c>', ['c']],
    ['a string', '#text("x <a>")', []],
    ['a link', 'https://a.b/<a>', ['a']],
    ['escapes', 'x \\<a>', []],
    ['maths', '$ x <a> $', []],
    ['what is no label', 'a < b> <> < a> <a b>', []],
    ['a comparison', '#(1 < 2) #if a <b { }', []],
    ['a label for a function', '#let f(..x) = x\n#f(label: <a>)[x]', ['a']],
  ])('finds the labels of %s', (_, text, expected) => {
    expect(labels(text)).to.deep.equal(expected)
  })

  it.each([
    ['references', '@a, @b[see] @c. @d: @e.f. x@g', 'a b c d e.f g'.split(' ')],
    ['functions', '#ref(<a>) #link(<b>)[x] #query(<c>)', ['a', 'b', 'c']],
    ['a rule', '#show <a>: set text(red)', ['a']],
    ['methods', '#query(selector(<a>).before(<b>))', ['a', 'b']],
    ['a reference in code', '#box[@a]', ['a']],
    ['an escape', '\\@a', []],
    ['an address', 'https://a.b/@c', []],
    ['raw text and comments', '`@a` // @b\n/* @c */', []],
    ['a string', '#text("@a")', []],
  ])('finds the uses in %s', (_, text, expected) => {
    expect(uses(text)).to.deep.equal(expected)
  })

  it('tells what must exist from what need not', () => {
    const { labelUses, citeUses } = scanTypst(
      '@a #ref(<b>) #link(<c>)[] #query(<d>) #cite(<f>)\n#let mine(x) = x\n#mine(<e>)'
    )
    const having = key => names(labelUses.filter(use => use[key]))
    expect(having('either')).to.deep.equal(['a', 'b'])
    expect(having('unsure')).to.deep.equal(['d', 'e'])
    expect(having('mayDefine')).to.deep.equal(['e'])
    expect(names(citeUses)).to.deep.equal(['f'])
  })

  it('gives the exact place of each name', () => {
    const text = '= Ä😀 <a>\r\n@b.c. #link(<d>) #label("e") #let f(x) = f(1)\n$f$'
    const result = scanTypst(text, all)
    const { labelDefs, labelUses, macroDefs, macroUses } = result
    const found = [labelDefs, labelUses, macroDefs, macroUses].flat()
    for (const { name, start, end } of found) {
      expect(text.slice(start, end)).to.equal(name)
    }
    expect(names(macroUses)).to.deep.equal(['link', 'label', 'f', 'f'])
    const spans = result.spans.map(({ start, end }) => text.slice(start, end))
    expect(spans).to.deep.equal([
      '<a>',
      '@b.c',
      'link(<d>)',
      '<d>',
      'label("e")',
    ])
  })

  const meanings = (text, name) =>
    scanTypst(text, { macros: new Set([name]) }).macroUses.map(
      ({ binding, stars, of }) =>
        of
          ? `in ${of.binding.path}`
          : [binding?.kind, binding?.path, stars && `* ${stars.path}`]
              .filter(Boolean)
              .join(' ')
    )

  it.each([
    ['a function', '#let a(x) = x\n#a(1) #a[b]', ['own', 'own', 'own']],
    ['a recursive function', '#let a(x) = a(x - 1)', ['own', 'own']],
    ['a parameter', '#let a = 1\n#let f(a) = a + 1\n#a', ['own', 'own']],
    ['a default value', '#let a = 1\n#let f(b: a) = b', ['own', 'own']],
    ['a named argument', '#let a = 1\n#f(a: 2) #(a: 1).a', ['own']],
    ['an inner variable', '#let a = 1\n#{ let a = 2; a }\n#a', ['own', 'own']],
    ['a loop', '#let a = 1\n#for a in (1, 2) [#a]', ['own']],
    ['a closure', '#let a = 1\n#(a => a) #((b, a) => a + b)', ['own']],
    ['maths', '#let ab = 1\n$ab + a b + ab_1$', ['own', 'own', 'own']],
    ['a name with a dash', '#let ab = 1\n#ab-c', ['own']],
    ['text', '#let ab = 1\nab `#ab` \\#ab // #ab', ['own']],
    ['an import', '#import "b.typ": a\n#a', ['import b.typ', 'import b.typ']],
    [
      'an import by another name',
      '#import "b.typ": a as c\n#a #c',
      ['import b.typ', ''],
    ],
    ['a file', '#import "b.typ"\n#b.a(1)', ['in b.typ']],
    ['a file by another name', '#import "b.typ" as cc\n#cc.a $cc.a$', 2],
    ['all of a file', '#import "b.typ": *\n#a', ['* b.typ']],
    ['a package', '#import "@preview/b:1.0.0": a\n#a', 2],
    ['Typst itself', '#a', ['']],
  ])('follows the scopes of %s', (_, text, expected) => {
    const name = text.includes('ab') ? 'ab' : 'a'
    const found = meanings(text, name)
    if (typeof expected === 'number') expect(found).to.have.length(expected)
    else expect(found).to.deep.equal(expected)
  })

  it('tells what a document imports, includes and exports', () => {
    const result = scanTypst(
      `#import "a.typ": x, y as z
#import "b.typ": *
#import "c.typ" as c
#include "d.typ"
#if e { include "f.typ" }
#bibliography(("r.bib", "s.yml"))
#let (p, q: r) = v`
    )
    expect(result.includes).to.deep.equal(['d.typ'])
    expect(result.maybeIncludes).to.deep.equal(['f.typ'])
    expect(result.bibFiles).to.deep.equal(['r.bib', 's.yml'])
    expect(result.imports.stars).to.deep.equal(['b.typ'])
    expect(result.imports.names).to.deep.equal([
      { name: 'x', path: 'a.typ', isFile: false },
      { name: 'c', path: 'c.typ', isFile: true },
    ])
    expect(names(result.macroDefs)).to.deep.equal(['z', 'c', 'p', 'r'])
    expect(result.macroDefs.map(def => Boolean(def.fixed))).to.deep.equal([
      false,
      false,
      true,
      false,
    ])
    expect(result.hasExternal).to.equal(false)
  })

  it.each([
    ['a package', '#import "@preview/a:1.0.0": b'],
    ['a label that is made up', '#label("a" + b)'],
    ['a file that is made up', '#include a + ".typ"'],
    ['another look of references', '#show ref: it => [x]'],
    ['code in a string', '#eval("[a <b>]", mode: "code")'],
    ['very deep nesting', '#(' + '('.repeat(1000)],
  ])('knows that %s can bring labels', (_, text) => {
    expect(scanTypst(text).hasExternal).to.equal(true)
  })

  it('knows a valid new name', () => {
    for (const name of ['a', 'fig:a.b', '1-a', '-a', 'é', '図']) {
      expect(isTypstLabel(name)).to.equal(true)
    }
    for (const name of ['', 'a b', ':a', 'a.', 'a:', 'a>b', 'a/b', '"a"']) {
      expect(isTypstLabel(name)).to.equal(false)
    }
    for (const name of ['a', '_a', 'a-b', 'é1']) {
      expect(isTypstName(name)).to.equal(true)
    }
    for (const name of ['_', '1a', '-a', 'let', 'a.b', 'a b', 'none']) {
      expect(isTypstName(name)).to.equal(false)
    }
    // $a-b$ is a difference, and $a$ is only the letter
    expect(isTypstName('ab', true)).to.equal(true)
    expect(isTypstName('a-b', true)).to.equal(false)
    expect(isTypstName('a', true)).to.equal(false)
  })

  it('reads the keys of a YAML bibliography', () => {
    const text = `# comment
harry:
  type: Book
  title: Harry
"a b": { type: Web }
'c':
  parent:
    type: Book
settings:
  x: 1
`
    const { bibKeys } = scan(text, 'refs.yml')
    expect(names(bibKeys)).to.deep.equal(['harry', 'a b', 'c'])
    for (const { name, start, end } of bibKeys) {
      expect(text.slice(start, end)).to.equal(name)
    }
  })

  it('knows the language of a file', () => {
    expect(
      ['/a.typ', '/a.tex', '/a.bib', '/a.yaml', '/a.py'].map(languageOf)
    ).to.deep.equal(['typst', 'latex', 'bib', 'hayagriva', undefined])
  })
})
