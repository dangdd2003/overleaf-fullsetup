import { closeBrackets, insertBracket } from '@codemirror/autocomplete'
import {
  indentSelection,
  insertNewlineAndIndent,
  toggleBlockComment,
  toggleLineComment,
} from '@codemirror/commands'
import { indentOnInput, indentUnit, matchBrackets } from '@codemirror/language'
import { EditorState, StateCommand } from '@codemirror/state'
import { expect } from 'chai'
import { typst } from '../../../../../../frontend/js/features/source-editor/languages/typst'

// `|` is the cursor
const stateOf = (text: string) => {
  const cursor = text.indexOf('|')
  return EditorState.create({
    doc: text.replace('|', ''),
    selection: { anchor: Math.max(cursor, 0) },
    extensions: [
      typst(),
      indentUnit.of('  '),
      indentOnInput(),
      closeBrackets(),
    ],
  })
}

const textOf = (state: EditorState) => {
  const { head } = state.selection.main
  return `${state.sliceDoc(0, head)}|${state.sliceDoc(head)}`
}

const run = (command: StateCommand, state: EditorState) => {
  command({ state, dispatch: tr => (state = tr.state) })
  return state
}

const enter = (text: string) =>
  textOf(run(insertNewlineAndIndent, stateOf(text)))

// as with auto-pairing on
const type = (text: string, char: string) => {
  const state = stateOf(text)
  const transaction =
    insertBracket(state, char) ??
    state.update(state.replaceSelection(char), { userEvent: 'input.type' })
  return textOf(transaction.state)
}

describe('Typst indentation', function () {
  it('indents after an open bracket', function () {
    expect(enter('#let f() = {|')).to.equal('#let f() = {\n  |')
    expect(enter('  #figure(table(|')).to.equal('  #figure(table(\n    |')
    expect(enter('#box[|')).to.equal('#box[\n  |')
    expect(enter('#f(\n  a: (1,|')).to.equal('#f(\n  a: (1,\n    |')
    expect(enter('  #f({|})')).to.equal('  #f({\n    |\n  })')
    expect(enter('#box[|]')).to.equal('#box[\n  |\n]')
    expect(enter('#{\n  f(a)|')).to.equal('#{\n  f(a)\n  |')
  })

  it('keeps the indentation in text and lists', function () {
    expect(enter('- item|')).to.equal('- item\n|')
    expect(enter('  + item|')).to.equal('  + item\n  |')
    expect(enter('#box[\n    1. item|')).to.equal('#box[\n    1. item\n    |')
    expect(enter('/ Term: (a|')).to.equal('/ Term: (a\n|')
  })

  it('keeps the indentation in raw text, strings and comments', function () {
    expect(enter('#{\n```\n{|')).to.equal('#{\n```\n{\n|')
    expect(enter('#f("(|')).to.equal('#f("(\n|')
    expect(enter('#{\n/* (|')).to.equal('#{\n/* (\n|')
  })

  it('moves a closing bracket back', function () {
    expect(type('#{\n  |', '}')).to.equal('#{\n}|')
    expect(type('  #f(\n      |', ')')).to.equal('  #f(\n  )|')
    expect(type('#box[\n  text\n  |', ']')).to.equal('#box[\n  text\n]|')
    expect(type('text\n  |', ')')).to.equal('text\n  )|')
    expect(type('```\n  |', ')')).to.equal('```\n  )|')
  })

  it('indents the selection', function () {
    const state = stateOf(
      '#let f() = {\nlet a = (\n1,\n)\n```\n   raw\n```\n}\n#box[\n- a\n    - b\n]\n  text'
    )
    const all = state.update({
      selection: { anchor: 0, head: state.doc.length },
    }).state
    expect(run(indentSelection, all).doc.toString()).to.equal(
      '#let f() = {\n  let a = (\n    1,\n  )\n  ```\n   raw\n```\n}\n#box[\n  - a\n    - b\n]\n  text'
    )
  })
})

describe('Typst brackets', function () {
  it('pairs brackets, quotes and dollars', function () {
    expect(type('#f|', '(')).to.equal('#f(|)')
    expect(type('#|', '{')).to.equal('#{|}')
    expect(type('#box|', '[')).to.equal('#box[|]')
    expect(type('#f(|)', '"')).to.equal('#f("|")')
    expect(type('a |', '$')).to.equal('a $|$')
    expect(type('a |word', '$')).to.equal('a $|word')
  })

  it('does not pair an escaped bracket', function () {
    for (const char of ['(', '[', '{', '"', '$']) {
      expect(type('a \\|', char)).to.equal(`a \\${char}|`)
    }
    expect(type('a \\\\|', '(')).to.equal('a \\\\(|)')
  })

  it('does not add to a dollar or quote that closes', function () {
    expect(type('$ x |', '$')).to.equal('$ x $|')
    expect(type('$\n  x\n|', '$')).to.equal('$\n  x\n$|')
    expect(type('#f("a |', '"')).to.equal('#f("a "|')
    expect(type('`a |', '$')).to.equal('`a $|')
    expect(type('// cost: |', '$')).to.equal('// cost: $|')
  })

  it('types over the closing dollar or quote', function () {
    // one that was paired, after math text and after code in math
    for (const inside of ['x', '#x', '#f(1)', '']) {
      let state = stateOf('a |')
      state = state.update(insertBracket(state, '$')!).state
      state = state.update(state.replaceSelection(inside)).state
      state = state.update(insertBracket(state, '$')!).state
      expect(textOf(state)).to.equal(`a $${inside}$|`)
    }
    let state = stateOf('#f(|)')
    state = state.update(insertBracket(state, '"')!).state
    state = state.update(state.replaceSelection('a')).state
    state = state.update(insertBracket(state, '"')!).state
    expect(textOf(state)).to.equal('#f("a"|)')
  })

  const matchAt = (doc: string, pos: number) =>
    matchBrackets(stateOf(doc), pos, 1)

  it('matches brackets in code and markup, not those in strings or comments', function () {
    expect(matchAt('#f(")", /* ) */ a)', 2)?.end?.from).to.equal(17)
    expect(matchAt('a (b) c', 2)?.end?.from).to.equal(4)
    expect(matchAt('#box[a // ]\n]', 4)?.end?.from).to.equal(12)
    expect(matchAt('= A #box[x]', 8)?.matched).to.equal(true)
    expect(matchAt('*see [x]*', 5)?.matched).to.equal(true)
    expect(matchAt('= [x]', 2)?.end?.from).to.equal(4)
  })

  it('toggles comments', function () {
    const commented = run(toggleLineComment, stateOf('  a|'))
    expect(commented.doc.toString()).to.equal('  // a')
    expect(run(toggleLineComment, commented).doc.toString()).to.equal('  a')
    const state = stateOf('a b')
    const selected = state.update({ selection: { anchor: 0, head: 1 } }).state
    expect(run(toggleBlockComment, selected).doc.toString()).to.equal(
      '/* a */ b'
    )
  })
})
