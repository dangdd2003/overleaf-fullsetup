import {
  acceptCompletion,
  autocompletion,
  Completion,
  CompletionContext,
  completionStatus,
  currentCompletions,
} from '@codemirror/autocomplete'
import { EditorSelection } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { waitFor } from '@testing-library/react'
import { expect } from 'chai'
import { typst } from '@/features/source-editor/languages/typst'
import { completionSources } from '@/features/source-editor/languages/typst/completions'
import {
  metadataState,
  setMetadata,
} from '@/features/source-editor/extensions/language'
import { docFolder } from '@/features/source-editor/extensions/doc-folder'

const metadata = {
  labels: new Set(['fig:a', 'sec:b']),
  referenceKeys: new Set(['knuth']),
  typstDefinitions: {
    utils: ['accent', 'note(body,title:)'],
    main: ['other'],
  },
  fileTreeData: {
    docs: [{ _id: 'main', name: 'main.typ' }],
    fileRefs: [
      { name: 'data.csv' },
      { name: 'data.json' },
      { name: 'refs.bib' },
      { name: 'plug.wasm' },
    ],
    folders: [
      {
        name: 'lib',
        docs: [{ _id: 'utils', name: 'utils.typ' }],
        fileRefs: [{ name: 'a.png' }],
        folders: [],
      },
    ],
  },
} as any

// where, what must be there, what must not. `|` is the cursor
const cases: Record<string, [string, string[], string[]?][]> = {
  'code after #': [
    ['a #|', ['let', 'image', 'table', 'calc', 'none'], ['red', 'center']],
    ['#ima|', ['image']],
    ['$ #al| $', ['align'], ['alpha']],
    ['= Title #te|', ['text']],
    ['#block[#te|]', ['text']],
    ['#let xy = 1; #x|', ['xy']],
  ],
  'code without #': [
    ['#{ te| }', ['text', 'teal']],
    ['#{\n  le|\n}', ['let']],
    ['#let x = |', ['text', 'red', 'none', 'if'], ['break', 'let', 'return']],
    ['#let x = te|', ['text']],
    ['#context |', ['text']],
    ['#context te|', ['text']],
    ['#if tr|', ['true']],
    ['#while not tr|', ['true']],
    ['#for x in ra|', ['range']],
    ['#(re|)', ['red']],
    ['#f(x, re|)', ['red']],
    ['#align(center + to|)[a]', ['top']],
    ['#table(\n  columns: 2,\n  [a],\n  te|\n)', ['text']],
    ['#set text(red) i|', ['if'], ['image', 'as']],
    ['#{ let a = 1; a i| }', ['in'], ['if']],
    ['#{ let a = 1; a e| }', [], ['else', 'else if']],
    ['#{\n  if a {\n    b\n  } e|\n}', ['else', 'else if']],
    ['#import "a.typ" a|', ['as', 'and']],
    ['#context b|', ['block'], ['break']],
  ],
  rules: [
    ['#set |', ['text', 'math.equation'], ['calc', 'lorem', 'let']],
    ['#set te|', ['text', 'terms']],
    ['#{ set pa| }', ['page', 'par']],
    ['#set math.|', ['equation'], ['sqrt', 'alpha']],
    ['#show |', ['heading', '"text"', 'regex', '<fig:a>'], ['calc']],
    ['#show he|', ['heading']],
    [
      '#show heading: |',
      ['set', 'it =>', 'smallcaps'],
      ['red', 'json', 'link', 'document'],
    ],
    ['#show heading.where(level: 1): |', ['set']],
    ['#show heading: s|', ['set', 'smallcaps']],
    ['#show heading: set |', ['text'], ['calc']],
    ['#show: |', ['set', 'columns']],
    ['#let conf(doc) = doc\n#show: |', ['conf']],
  ],
  arguments: [
    ['#text(|)', ['fill', 'size'], ['body', 'text']],
    ['#text(red, |)', ['fill', 'size']],
    ['#text(fi|)', ['fill', 'figure']],
    ['#text(fill: red, |, size: 1pt)', ['font'], ['fill', 'size']],
    ['#set page(\n  paper: "a4",\n  |\n)', ['margin'], ['paper']],
    ['#table.cell(|)', ['colspan']],
    ['#figure(image("a.png"), |)', ['caption'], ['image']],
    ['#figure(table(|), caption: [a])', ['columns'], ['caption']],
    ['#box.with(|)', ['width']],
    ['#show heading.where(|)', ['level']],
    ['#let f(body, big: false) = body\n#f(|)', ['big'], ['body']],
    ['#let b = box.with(fill: red)\n#b(|)', ['width']],
    ['#let f = (a, big: 1) => a\n#f(|)', ['big']],
  ],
  values: [
    ['#set page(paper: |)', ['"a4"', '"us-letter"'], ['a4']],
    ['#set page(paper: "|")', ['a4', 'us-letter'], ['"a4"']],
    ['#set page(paper: "a|")', ['a4']],
    ['#set page(width: |)', ['auto']],
    ['#set par(justify: |)', ['true', 'false']],
    ['#text(fill: |)', ['red', 'rgb("…")'], ['center', 'none']],
    ['#text(fill: r|)', ['red', 'rgb', 'range']],
    ['#align(|)', ['center', 'top'], ['red']],
    ['#table(align: |)', ['center', 'auto']],
    ['#table(align: (left, |))', ['center']],
    ['#text(weight: "|")', ['bold']],
    ['#text(font: "|")', ['Arial']],
    ['#text(font: ("A", "|"))', ['Arial']],
    ['#text(font: |)', ['"Arial"']],
    ['#set heading(numbering: "|")', ['1.1']],
    ['#bibliography("refs.bib", style: "|")', ['ieee']],
    ['#raw(lang: "|")', ['python']],
    ['#let f(big: false) = 1\n#f(big: |)', ['true', 'false']],
  ],
  members: [
    ['#calc.|', ['abs', 'pi'], ['text']],
    ['#calc.ab|', ['abs']],
    ['#{ calc.| }', ['abs']],
    ['#table.|', ['cell', 'header']],
    ['#math.|', ['equation', 'frac']],
    ['#sym.|', ['alpha', 'arrow.r']],
    ['#sym.arrow.r.l|', ['arrow.r.long']],
    ['#{ "abc".| }', ['len', 'split'], ['push']],
    ['#{ (1, 2).| }', ['push', 'map']],
    ['#(1, 2).m|', ['map']],
    ['#(a: 1, b: 2).|', ['a', 'b', 'keys']],
    ['#let s = "a"\n#s.s|', ['split'], ['push']],
    ['#let s = "a"\n#{ s.sp| }', ['split']],
    ['#let conf = (title: [a])\n#conf.|', ['title', 'keys']],
    ['#let c = counter(heading)\n#{ c.| }', ['step', 'display']],
    ['#red.l|', ['lighten']],
    ['#show heading: it => it.|', ['body', 'level']],
  ],
  math: [
    ['$ al| $', ['alpha', 'aleph']],
    ['$ arrow.r.l| $', ['arrow.r.long', 'arrow.r.long.bar']],
    ['$ x_be| $', ['beta']],
    ['$\n  2pi|\n$', ['pi']],
    ['$ fra| $', ['frac']],
    ['$ flo| $', ['floor', 'floor.l']],
    ['$ mat(de| $', ['delim', 'delta']],
    ['$ mat(delim: "|") $', ['[', '{']],
    ['#let vect(x) = x\n$ ve| $', ['vect', 'vec']],
    ['#let f(speed) = $ sp| $', ['speed']],
    ['#let f(speed, b) = $ #b + sp| $', ['speed']],
  ],
  'names of the user': [
    ['#let abc = 1\n#ab|', ['abc']],
    ['#let abc = 1\n#let y = ab|', ['abc']],
    ['#let abc(x) = x\n#ab|', ['abc']],
    ['#let (abc, k: abd, ..abe) = x\n#ab|', ['abc', 'abd', 'abe']],
    ['#let y = ab|\n#let abc = 1', [], ['abc']],
    ['#let abc = ab|', [], ['abc']],
    ['#let abc(n) = { ab| }', ['abc']],
    ['#let f(abc, abd: 1, ..abe) = {\n  ab|\n}', ['abc', 'abd', 'abe']],
    ['#let f(abc) = {\n}\n#ab|', [], ['abc']],
    ['#let f = (abc, y) => ab|', ['abc']],
    ['#xs.map(abc => ab|)', ['abc']],
    ['#g(abc => 1, ab|)', [], ['abc']],
    ['#for abc in (1, 2) [ #ab| ]', ['abc']],
    ['#for (abc, abd) in x {\n  ab|\n}', ['abc', 'abd']],
    ['#for abc in (1, 2) [ a ] #ab|', [], ['abc']],
    ['#{\n  let abc = 1\n  ab|\n}', ['abc']],
    ['#{\n  let abc = 1\n}\n#ab|', [], ['abc']],
    ['#[\n  #let abc = 1\n]\n#ab|', [], ['abc']],
    ['/* #let abc = 1 */\n#ab|', [], ['abc']],
    ['`#let abc = 1`\n#ab|', [], ['abc']],
  ],
  imports: [
    ['#import "utils.typ": |', ['*', 'accent', 'note']],
    ['#import "/lib/utils.typ": |', ['accent']],
    ['#import "../lib/./utils.typ": |', ['accent']],
    ['#import "../main.typ": |', ['other'], ['accent']],
    ['#import "utils.typ": accent, |', ['note'], ['accent', '*']],
    ['#import "utils.typ": no|', ['note']],
    ['#import "utils.typ": (|)', ['note']],
    ['#import "utils.typ": note\n#no|', ['note']],
    ['#import "utils.typ": note as memo\n#me|', ['memo'], ['note']],
    ['#import "utils.typ": note as memo\n#memo(|)', ['title']],
    ['#import "utils.typ": *\n#ac|', ['accent']],
    ['#import "utils.typ" as u\n#u.|', ['accent', 'note']],
    ['#import "utils.typ" as u\n#u.note(|)', ['title'], ['body']],
    ['#import "utils.typ"\n#utils.|', ['accent']],
    ['#import calc: |', ['abs']],
    ['#import calc: abs\n#ab|', ['abs']],
    ['#import "@preview/cetz:0.4.2"\n#ce|', ['cetz']],
  ],
  labels: [
    ['See @|', ['fig:a', 'sec:b', 'knuth']],
    ['#ref(<|', ['fig:a'], ['knuth']],
    ['#ref(<fi|>)', ['fig:a']],
    ['#cite(<|', ['knuth'], ['fig:a']],
    ['#link(<|)', ['fig:a']],
    ['#link(|)', ['<fig:a>']],
    ['#show <|', ['fig:a']],
    ['#context query(<|)', ['fig:a']],
    ['#context locate(<|)', ['fig:a']],
    ['#cite(label("|"))', ['knuth']],
  ],
  'languages of raw text': [
    ['```|', ['python', 'rust']],
    ['```py|', ['python']],
    ['- a\n  ```py|', ['python']],
  ],
  paths: [
    ['#image("|")', ['lib/a.png'], ['data.csv']],
    ['#figure(image("|"), caption: [a])', ['lib/a.png']],
    ['#csv("|")', ['data.csv'], ['data.json']],
    ['#json("|")', ['data.json'], ['data.csv']],
    ['#read("|")', ['data.csv', 'main.typ', 'lib/a.png']],
    ['#plugin("|")', ['plug.wasm'], ['data.csv']],
    ['#bibliography("|")', ['refs.bib']],
    ['#bibliography(("a.bib", "|"))', ['refs.bib']],
    ['#include "|"', ['main.typ', 'lib/utils.typ'], ['data.csv']],
    ['#import "|"', ['main.typ']],
  ],
}

const nothing = [
  'text|',
  'text (|',
  'text, |',
  'a \\#te|',
  '5 < te|',
  '<fi|',
  'https://a.org/#te|',
  '// #te|',
  '#let x = 1 // te|',
  '/* #te| */',
  '`#te|',
  '```py\nte|',
  '```py te|',
  '````md\n```py|',
  '#let x = "te|"',
  '#text("te|")',
  '#f("|")',
  '#link("|")',
  '#x te|',
  '#x. Te|',
  '#x.|',
  // the end of a sentence
  '#let title = "A"\nThis is #title.|',
  '#red.|',
  '#text.|',
  // nothing is left to complete
  '#none|',
  '#let x = true|',
  '#let abc = 1\n#abc|',
  '#f(x) te|',
  '#emph[te|]',
  '#let na|',
  '#let f(na|',
  '#let f(a, na|',
  '#let (a, na|',
  '#for na|',
  '#for (na|',
  '#import "utils.typ" as na|',
  '#import "@preview/cetz:0.4.2": |',
  '#import "missing.typ": |',
  '#text(size: 1p|)',
  '#text(size: 12|)',
  '#if x <|',
  '#if x <a|',
  '#{ | }',
  '#(|)',
  '#f(|)',
  '#emoji.|',
  '#let c = f()\n#c.|',
  '#let c = "a" + b\n#c.|',
  '$ a| $',
  '$ | $',
  '$ x + b| $',
  '$ \\al| $',
  '$ "al| $',
]

// the text, the option, the text after it is taken with the selection in «»
const accepted: [string, string, string][] = [
  ['#ima|', 'image', '#image("|")'],
  ['#ima|("a.png")', 'image', '#image|("a.png")'],
  ['#emp|[a]', 'emph', '#emph|[a]'],
  ['#lo|', 'lower', '#lower(|)'],
  ['#out|', 'outline', '#outline()|'],
  ['#cal|', 'calc', '#calc|'],
  [
    '#|',
    'figure',
    '#figure(\n  image("|"),\n  caption: [Caption],\n) <fig:placeholder>',
  ],
  [
    '#let a = |',
    'figure',
    '#let a = figure(\n  image("|"),\n  caption: [Caption],\n)',
  ],
  ['#calc.ab|', 'abs', '#calc.abs(|)'],
  ['#calc.ab|(1)', 'abs', '#calc.abs|(1)'],
  ['#set te|', 'text', '#set text(|)'],
  ['#set te|(red)', 'text', '#set text|(red)'],
  ['#show he|', 'heading', '#show heading: |'],
  ['#show he|: it => it', 'heading', '#show heading|: it => it'],
  ['#show |', '<fig:a>', '#show <fig:a>: |'],
  ['#show a: |', 'set', '#show a: set «text»()'],
  ['#text(fi|)', 'fill', '#text(fill: |)'],
  ['#text(fi|: red)', 'fill', '#text(fill|: red)'],
  ['#figure(a, cap|)', 'caption', '#figure(a, caption: [|])'],
  ['#set page(paper: |)', '"a4"', '#set page(paper: "a4"|)'],
  ['#set page(paper: "|")', 'a4', '#set page(paper: "a4|")'],
  ['#text(fill: |)', 'rgb("…")', '#text(fill: rgb("|"))'],
  ['$ fra| $', 'frac', '$ frac(|) $'],
  ['$ fra|(1, 2) $', 'frac', '$ frac|(1, 2) $'],
  ['$ alp| $', 'alpha', '$ alpha| $'],
  ['#ref(<|)', 'fig:a', '#ref(<fig:a>|)'],
  ['#ref(<|>)', 'fig:a', '#ref(<fig:a|>)'],
  // in the middle of a word
  ['#te|xt(red)[a]', 'text', '#text|(red)[a]'],
  ['#calc.ab|s(1)', 'abs', '#calc.abs|(1)'],
  ['#em|word', 'emph', '#emph[|]word'],
  [
    '#set page(paper: "us|-letter")',
    'us-letter',
    '#set page(paper: "us-letter|")',
  ],
  ['#set page(paper: "|a4")', 'a5', '#set page(paper: "a5|")'],
  ['#image("lib|/a.png")', 'lib/a.png', '#image("/lib/a.png|")'],
  ['#ref(<fig|:b>)', 'fig:a', '#ref(<fig:a|>)'],
  ['@fi|g:a.', 'fig:a', '@fig:a|.'],
  ['@fi| and', 'fig:a', '@fig:a| and'],
  ['$ al|pha $', 'alpha', '$ alpha| $'],
  ['$ att| $', 'attach', '$ attach(|) $'],
  ['#image("|")', 'lib/a.png', '#image("/lib/a.png|")'],
  ['```py|', 'python', '```python|'],
  ['#let f(x) = x\n#|', 'f', '#let f(x) = x\n#f(|)'],
  ['#let ab = 1\n#a|', 'ab', '#let ab = 1\n#ab|'],
  ['#import "utils.typ": |', 'note', '#import "utils.typ": note|'],
]

describe('completion in a Typst file', function () {
  let view: EditorView | undefined
  afterEach(function () {
    view?.destroy()
  })

  /** Opens the text as a file in the folder `lib`. */
  const open = (text: string, extensions: any = []) => {
    view?.destroy()
    view = new EditorView({
      doc: text.replace('|', ''),
      selection: EditorSelection.cursor(text.indexOf('|')),
      extensions: [typst(), metadataState, docFolder('lib'), extensions],
      parent: document.body,
    })
    view.dispatch(setMetadata(metadata))
    return view
  }

  /** The options that start with what is typed. */
  const find = (text: string, explicit = false) => {
    const { state } = open(text)
    const { head } = state.selection.main
    return completionSources.flatMap(source => {
      const result: any = source(new CompletionContext(state, head, explicit))
      if (!result) return []
      expect(result.options, text).not.to.have.length(0)
      const typed = state.sliceDoc(result.from, head)
      const { validFor } = result
      const isValid =
        typeof validFor === 'function' ? validFor(typed) : validFor?.test(typed)
      expect(isValid, text).not.to.equal(false)
      return result.options
        .filter(({ label }: Completion) => label.startsWith(typed))
        .map((option: Completion) => ({ option, from: result.from }))
    })
  }

  const labels = (text: string, explicit = false): string[] =>
    find(text, explicit).map(({ option }) => option.label)

  const accept = (text: string, name: string) => {
    const found = find(text).find(({ option }) => option.label === name)
    expect(found, `${name} in ${text}`).to.exist
    const { option, from } = found!
    const { head } = view!.state.selection.main
    if (typeof option.apply === 'function') {
      option.apply(view!, option, from, head)
    } else {
      const insert = option.apply ?? option.label
      view!.dispatch({
        changes: { from, to: head, insert },
        selection: { anchor: from + insert.length },
      })
    }
    const { from: start, to } = view!.state.selection.main
    const doc = view!.state.doc.toString()
    return start === to
      ? `${doc.slice(0, start)}|${doc.slice(start)}`
      : `${doc.slice(0, start)}«${doc.slice(start, to)}»${doc.slice(to)}`
  }

  for (const [name, list] of Object.entries(cases)) {
    it(`offers ${name}`, function () {
      for (const [text, expected, unexpected = []] of list) {
        const found = labels(text)
        expect(found, text).to.include.members(expected)
        for (const label of unexpected) {
          expect(found, text).not.to.include(label)
        }
      }
    })
  }

  it('offers packages with their versions', function () {
    for (const text of ['#import "@|"', '#import "@preview/cet|"']) {
      const cetz = labels(text).filter(label =>
        /^@preview\/cetz:\d+\.\d+\.\d+$/.test(label)
      )
      expect(cetz, text).to.have.length(1)
    }
  })

  it('offers nothing where nothing can be told', function () {
    for (const text of nothing) {
      expect(labels(text), text).to.deep.equal([])
    }
  })

  it('offers more on request', function () {
    expect(labels('#{ | }', true)).to.include.members(['let', 'text', 'red'])
    expect(labels('$ | $', true)).to.include.members(['alpha', 'frac'])
    expect(labels('$ a| $', true)).to.include('alpha')
    expect(labels('#text(|)', true)).to.include.members(['fill', 'rect'])
    expect(labels('text |', true)).to.deep.equal([])
  })

  it('inserts what the place needs', function () {
    for (const [text, label, result] of accepted) {
      expect(accept(text, label), text).to.equal(result)
    }
  })

  it('shows the characters of symbols and the types of arguments', function () {
    const detail = (text: string, name: string) =>
      find(text).find(({ option }) => option.label === name)?.option.detail
    expect(detail('$ alp| $', 'alpha')).to.equal('α')
    expect(detail('#par(|)', 'justify')).to.equal('bool')
    expect(detail('#let f(a, b: 1) = a\n#|', 'f')).to.equal('(a, b: …)')
  })

  it('describes the names of the library', function () {
    const { option } = find('#ima|').find(
      ({ option }) => option.label === 'image'
    )!
    const info = (option.info as (option: Completion) => Node)(option)
    expect(info.textContent).to.match(/\w/)
  })

  it('lists each name once', function () {
    for (const text of ['#|', '#let x = |', '#set |', '#show |', '$ flo| $']) {
      const found = labels(text)
      expect(found, text).to.have.length(new Set(found).size)
    }
  })

  describe('as a popup', function () {
    const type = (text: string) => {
      for (const char of text) {
        const { head } = view!.state.selection.main
        view!.dispatch({
          changes: { from: head, insert: char },
          selection: { anchor: head + 1 },
          userEvent: 'input.type',
        })
      }
    }
    const shown = () =>
      currentCompletions(view!.state).map(({ label }) => label)
    const popup = autocompletion({ interactionDelay: 0 })

    for (const [before, typed, label] of [
      ['|', '#', 'image'],
      ['|', '#set ', 'text'],
      ['|', '#let x = ', 'red'],
      ['#text(|)', 'fi', 'fill'],
      ['#text|', '(', 'fill'],
      ['#text(fill:|)', ' ', 'red'],
      ['$ | $', 'al', 'alpha'],
      ['|', '@', 'fig:a'],
      ['#image(|)', '"', 'lib/a.png'],
    ]) {
      it(`opens when ${typed} is typed in ${before}`, async function () {
        open(before, popup)
        type(typed)
        await waitFor(() => expect(shown()).to.include(label))
      })
    }

    it('goes on with the names once a letter is typed', async function () {
      open('#let mine = 1\n#text(fill:|)', popup)
      type(' ')
      await waitFor(() => expect(shown()).to.include('red'))
      expect(shown()).not.to.include('mine')
      type('mi')
      await waitFor(() => expect(shown()).to.include('mine'))
    })

    it('closes when the word is complete', async function () {
      open('|', popup)
      type('#non')
      await waitFor(() => expect(shown()).to.include('none'))
      type('e')
      await waitFor(() => expect(completionStatus(view!.state)).to.equal(null))
    })

    it('opens for the path of an accepted image', async function () {
      open('|', popup)
      type('#image')
      await waitFor(() => expect(shown()[0]).to.equal('image'))
      acceptCompletion(view!)
      expect(view!.state.doc.toString()).to.equal('#image("")')
      await waitFor(() => expect(shown()).to.deep.equal(['lib/a.png']))
    })

    it('opens for the value of an accepted argument', async function () {
      open('#set page(|)', popup)
      type('pap')
      await waitFor(() => expect(shown()[0]).to.equal('paper'))
      acceptCompletion(view!)
      await waitFor(() => expect(shown()).to.include('"a4"'))
      acceptCompletion(view!)
      expect(completionStatus(view!.state)).to.equal(null)
    })
  })

  it('reloads the names for other files when they are edited', function () {
    const reloads = (text: string) => {
      let count = 0
      const listener = () => count++
      window.addEventListener('editor:metadata-outdated', listener)
      const { state } = open(text)
      const { head } = state.selection.main
      view!.dispatch({ changes: { from: head, insert: 'x' } })
      window.removeEventListener('editor:metadata-outdated', listener)
      return count > 0
    }
    expect(reloads('#let a| = 1')).to.equal(true)
    expect(reloads('#let f(\n  title|: none,\n) = 1')).to.equal(true)
    expect(reloads('= A <se|c>')).to.equal(true)
    expect(reloads('Some te|xt, and more')).to.equal(false)
    expect(reloads('#text(red)[a|]')).to.equal(false)
  })

  describe('in a long file', function () {
    /** The time in ms that a key takes at `|`, after the first one. */
    const timeOf = (text: string, keys: number) => {
      let { state } = open(text)
      view!.destroy()
      const times = Array.from({ length: keys + 1 }, () => {
        const { head } = state.selection.main
        state = state.update({
          changes: { from: head, insert: 'a' },
          selection: { anchor: head + 1 },
        }).state
        const start = performance.now()
        for (const source of completionSources) {
          source(new CompletionContext(state, head + 1, false))
        }
        return performance.now() - start
      })
      return times.slice(1).sort((a, b) => a - b)[keys >> 1]
    }

    it('is fast', function () {
      this.timeout(20000)
      const section = `= Title <a>
Some *text* with $x + sum_i$.
#let val = 12pt
#let note(body, fill: red) = {
  let inner = block(fill: fill)[#body]
  if body != none { inner }
}
#figure(
  image("a.png"),
) <b>

`
      const text = section.repeat(910)
      expect(text.split('\n').length).to.be.above(10000)
      // it takes about 5 ms: this leaves room for a slow machine
      expect(timeOf(`${text}#te|`, 9)).to.be.below(50)
      expect(timeOf(`${text}Some te|`, 9)).to.be.below(50)
    })

    it('takes linear time for any text', function () {
      this.timeout(60000)
      for (const [start, part] of [
        ['#', '(\n'],
        ['#(', 'a: 1, '],
        ['#{', 'for x '],
        ['#{', 'let x = '],
        ['#(', 'x => '],
        ['#{', 'show a: it => '],
        ['#{', 'let (a, '],
        ['#a', '(b)'],
        ['#a', '.b'],
        ['', '#let a = a\n'],
        ['$', 'ab('],
        ['', '`'],
        ['', '<'],
      ]) {
        const time = timeOf(`${start}${part.repeat(20000)}te|`, 1)
        expect(time, part).to.be.below(1500)
      }
    })
  })
})
