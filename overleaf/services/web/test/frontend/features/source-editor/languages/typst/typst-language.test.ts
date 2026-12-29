import { StringStream } from '@codemirror/language'
import { expect } from 'chai'
import {
  TypstLanguage,
  typstParser,
  TypstState,
} from '../../../../../../frontend/js/features/source-editor/languages/typst/typst-language'
import { typstOutline } from '../../../../../../frontend/js/features/source-editor/languages/typst/document-outline'

const tokenizeLine = (line: string, state: TypstState) => {
  const tokens: [string, string | null][] = []
  if (!line) {
    typstParser.blankLine!(state, 2)
    return tokens
  }
  const stream = new StringStream(line, 4, 2)
  while (!stream.eol()) {
    stream.start = stream.pos
    const style = typstParser.token(stream, state)
    expect(stream.pos, `stuck in ${line}`).to.be.at.least(stream.start + 1)
    tokens.push([stream.current(), style])
  }
  return tokens
}

const tokenize = (lines: string[]) => {
  const state = typstParser.startState!(2)
  return lines.flatMap(line => tokenizeLine(line, state))
}

const styleOf = (lines: string[], value: string) =>
  tokenize(lines).find(([token]) => token === value)?.[1]

describe('Typst highlighter', function () {
  it('highlights markup', function () {
    const lines = [
      '== Heading <intro>',
      '*bold* and _italic_ \\# @intro',
      '- item',
      '+ item',
      '/ term: text',
      'see https://typst.app/docs. // note',
    ]
    expect(styleOf(lines, '==')).to.equal('heading')
    expect(styleOf(lines, '<intro>')).to.equal('heading attributeValue')
    expect(styleOf(lines, 'bold')).to.equal('strong')
    expect(styleOf(lines, 'italic')).to.equal('emphasis')
    expect(styleOf(lines, 'and')).to.equal(null)
    expect(styleOf(lines, '\\#')).to.equal('literal')
    expect(styleOf(lines, '@intro')).to.equal('attributeValue')
    expect(styleOf(lines, '-')).to.equal('keyword')
    expect(styleOf(lines, '+')).to.equal('keyword')
    expect(styleOf(lines, '/')).to.equal('keyword')
    expect(styleOf(lines, 'https://typst.app/docs')).to.equal('link url')
    expect(styleOf(lines, '// note')).to.equal('comment')
  })

  it('does not start bold or italic inside a word', function () {
    expect(styleOf(['snake_case a*b word'], 'word')).to.equal(null)
  })

  it('goes back to markup at a full stop after a block', function () {
    const lines = ['#if x [yes]. Then *bold* text = y', '#context [n]. "s"']
    expect(styleOf(lines, 'bold')).to.equal('strong')
    expect(styleOf(lines, 'Then')).to.equal(null)
    expect(styleOf(lines, '"s"')).to.not.equal('string')
    expect(styleOf(['#if x [a].b(c)'], 'c')).to.equal('variableName')
  })

  it('highlights code after #', function () {
    const lines = [
      '#set text(size: 12pt, font: "New") // c',
      '#figure(width: 50%)[*cap*].where(x) tail',
      '#if true [yes] else [no] after',
      '#let f(x) = {',
      '  return x + 1.5em',
      '}',
      'text',
    ]
    expect(styleOf(lines, '#set')).to.equal('keyword')
    expect(styleOf(lines, 'text')).to.equal('tagName')
    expect(styleOf(lines, '12pt')).to.equal('number')
    expect(styleOf(lines, '"')).to.equal('string')
    expect(styleOf(lines, '#figure')).to.equal('tagName')
    expect(styleOf(lines, '50%')).to.equal('number')
    expect(styleOf(lines, 'cap')).to.equal('strong')
    expect(styleOf(lines, '.where')).to.equal('tagName')
    expect(styleOf(lines, 'tail')).to.equal(null)
    expect(styleOf(lines, 'else')).to.equal('keyword')
    expect(styleOf(lines, 'no')).to.equal(null)
    expect(styleOf(lines, 'after')).to.equal(null)
    expect(styleOf(lines, 'return')).to.equal('keyword')
    expect(styleOf(lines, '1.5em')).to.equal('number')
    expect(tokenize(lines).at(-1)).to.deep.equal(['text', null])
  })

  it('highlights comments, raw text and math over several lines', function () {
    const lines = [
      '/* a /* nested */',
      'still */ after',
      '```py',
      '= not // code `',
      '``` out',
      '$ x_1 +',
      '  "$" y $ done',
    ]
    expect(styleOf(lines, 'still ')).to.equal('comment')
    expect(styleOf(lines, 'after')).to.equal(null)
    expect(styleOf(lines, '= not // code `')).to.equal('string')
    expect(styleOf(lines, 'out')).to.equal(null)
    expect(styleOf(lines, ' x_1 +')).to.equal('string')
    expect(styleOf(lines, 'done')).to.equal(null)
  })

  it('highlights numbered lists, numbers and a shebang line', function () {
    const lines = [
      '#!/usr/bin/env typst',
      '1. first 2. not',
      '#let a = (0xff, 0b10, .5em, 2e-3, 1.5pt, ..b)',
    ]
    expect(tokenize(lines)[0]).to.deep.equal([lines[0], 'comment'])
    expect(styleOf(lines, '1.')).to.equal('keyword')
    expect(styleOf(lines, '2')).to.equal(null)
    for (const value of ['0xff', '0b10', '.5em', '2e-3', '1.5pt']) {
      expect(styleOf(lines, value), value).to.equal('number')
    }
    expect(styleOf(lines, '..')).to.equal('operator')
    expect(styleOf(['a', '#!b'], '#!b')).to.equal(undefined)
  })

  it('reads any input in linear time', function () {
    const start = Date.now()
    for (const line of [
      ' '.repeat(100_000) + '('.repeat(100_000),
      '#{' + '['.repeat(100_000),
      '$'.repeat(100_000),
      '\\'.repeat(100_000),
      '1'.repeat(100_000),
      '#' + '1.'.repeat(100_000),
      '@' + '.'.repeat(100_000),
      '<' + 'a'.repeat(100_000),
      'https://' + '.'.repeat(100_000),
      '='.repeat(100_000) + 'x',
    ]) {
      // not tokenize(), whose messages copy the line for every token
      const state = typstParser.startState!(2)
      const stream = new StringStream(line, 4, 2)
      while (!stream.eol()) {
        stream.start = stream.pos
        typstParser.token(stream, state)
      }
    }
    expect(Date.now() - start).to.be.below(5000)
  })

  it('resumes from a copied state', function () {
    const state = typstParser.startState!(2)
    tokenizeLine('#box[', state)
    const copy = typstParser.copyState!(state)
    tokenizeLine('] /*', state)
    expect(copy.stack.map(frame => frame.type)).to.deep.equal([
      'markup',
      'chain',
      'markup',
    ])
    expect(tokenizeLine('*x*', copy)[1]).to.deep.equal(['x', 'strong'])
    expect(tokenizeLine('x', state)).to.deep.equal([['x', 'comment']])
  })

  it('gets through any input', function () {
    const text = '#}])"$`/*<@\\ #( ] } #if [ ` = _ * # .'
    for (let i = 0; i < text.length; i++) {
      tokenize([text.slice(i), text.slice(0, i), '', text])
    }
    TypstLanguage.parser.parse(text)
  })
})

describe('Typst outline', function () {
  const outline = (lines: string[]) =>
    typstOutline(lines.join('\n')).map(({ level, title, line }) => [
      level,
      title,
      line,
    ])

  // the outline component looks for this name
  it('has the language name', function () {
    expect(TypstLanguage.name).to.equal('typst')
  })

  it('lists headings', function () {
    expect(
      outline([
        '= One <one>',
        '',
        '== Two *bold* // comment',
        '  === Three /* c */',
        '#block[',
        '  = Inner]',
      ])
    ).to.deep.equal([
      [1, 'One', 1],
      [2, 'Two *bold*', 3],
      [3, 'Three', 4],
      [1, 'Inner', 6],
    ])
  })

  it('skips raw text, comments, math and code', function () {
    expect(
      outline([
        '```',
        '= raw',
        '```',
        '/*',
        '= comment',
        '*/',
        '$',
        '= math',
        '$',
        '#{',
        '= code',
        '}',
        'a = b',
        '=not',
        '= yes',
      ])
    ).to.deep.equal([[1, 'yes', 15]])
  })

  it('reads a long line that starts with many spaces in linear time', function () {
    const start = Date.now()
    typstOutline(' '.repeat(100_000) + '.'.repeat(100_000))
    expect(Date.now() - start).to.be.below(2000)
  })
})
