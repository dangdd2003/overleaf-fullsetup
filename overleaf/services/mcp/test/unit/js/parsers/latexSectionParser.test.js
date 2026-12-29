import { expect } from 'chai'
import {
  parseCitations,
  parseCustomCommands,
  parseEnvironments,
  parseIncludes,
  parseLabelsAndRefs,
  parseSections,
  parseTodoNotes,
  stripComments,
} from '../../../../src/parsers/latexSectionParser.js'

const DOC = [
  '\\documentclass{article}',
  '\\newcommand{\\vect}[1]{\\mathbf{#1}}',
  '\\begin{document}',
  '\\section{Introduction}',
  '\\label{sec:intro}',
  'We build on \\cite{knuth1984,lamport1994}. % TODO: cite more',
  '\\input{chapters/method}',
  '\\subsection{Setup}',
  'See \\ref{sec:intro} and \\eqref{eq:main}.',
  '\\begin{equation}',
  '  E = mc^2',
  '  \\label{eq:main}',
  '\\end{equation}',
  '\\section*{Acknowledgements}',
  '\\begin{figure}',
  '  \\caption{A plot}',
  '  \\label{fig:plot}',
  '\\end{figure}',
  '\\end{document}',
].join('\n')

describe('latexSectionParser', function () {
  describe('stripComments', function () {
    it('removes a trailing comment but keeps the line', function () {
      expect(stripComments('text % note')).to.equal('text ')
    })

    it('keeps an escaped percent sign', function () {
      expect(stripComments('50\\% done % note')).to.equal('50\\% done ')
    })

    it('preserves the line count', function () {
      expect(stripComments('a % x\nb\nc % y').split('\n')).to.have.length(3)
    })
  })

  describe('parseSections', function () {
    it('finds every sectioning command with its level and line', function () {
      const sections = parseSections(DOC)
      expect(sections.map(s => s.title)).to.deep.equal([
        'Introduction',
        'Setup',
        'Acknowledgements',
      ])
      expect(sections[0].level).to.equal(2)
      expect(sections[1].level).to.equal(3)
      expect(sections[0].startLine).to.equal(4)
    })

    it('marks starred sections', function () {
      expect(parseSections(DOC)[2].starred).to.be.true
    })

    it('handles an optional short title', function () {
      const sections = parseSections('\\section[Short]{The Long Title}')
      expect(sections[0].title).to.equal('The Long Title')
    })

    it('handles nested braces in a title', function () {
      const sections = parseSections('\\section{A \\textbf{bold} title}')
      expect(sections[0].title).to.equal('A \\textbf{bold} title')
    })

    it('ignores a sectioning command inside a comment', function () {
      expect(parseSections('% \\section{Ignored}')).to.have.length(0)
    })
  })

  describe('parseSections line ranges', function () {
    it('ends a section at the line before the next same-or-higher-level one', function () {
      const [intro, setup] = parseSections(DOC)
      // \subsection{Setup} nests inside Introduction, so it must not end it;
      // \section*{Acknowledgements} at line 14 does.
      expect(intro.endLine).to.equal(13)
      expect(setup.startLine).to.equal(8)
      expect(setup.endLine).to.equal(13)
    })

    it('runs the last section to the end of the document', function () {
      const sections = parseSections(DOC)
      expect(sections.at(-1).endLine).to.equal(DOC.split('\n').length)
    })

    it('gives a lone section the whole document', function () {
      const [only] = parseSections('\\section{Solo}\nbody\nmore')
      expect(only.startLine).to.equal(1)
      expect(only.endLine).to.equal(3)
    })

    it('closes each section at the first later heading of its level or higher', function () {
      const doc = [
        '\\section{A}',
        '\\subsection{A1}',
        '\\subsubsection{A1a}',
        '\\subsection{A2}',
        '\\section{B}',
        '\\subsection{B1}',
      ].join('\n')
      expect(parseSections(doc).map(s => [s.title, s.endLine])).to.deep.equal([
        ['A', 4],
        ['A1', 3],
        ['A1a', 3],
        ['A2', 4],
        ['B', 6],
        ['B1', 6],
      ])
    })
  })

  describe('parseIncludes', function () {
    it('finds input and include commands', function () {
      const includes = parseIncludes(DOC)
      expect(includes).to.deep.include({
        command: 'input',
        path: 'chapters/method',
        line: 7,
      })
    })
  })

  describe('parseCitations', function () {
    it('splits a multi-key citation', function () {
      const keys = parseCitations(DOC).map(c => c.key)
      expect(keys).to.deep.equal(['knuth1984', 'lamport1994'])
    })

    it('recognises biblatex commands', function () {
      expect(parseCitations('\\textcite{a} \\parencite{b}').map(c => c.key)).to.deep.equal([
        'a',
        'b',
      ])
    })
  })

  describe('parseLabelsAndRefs', function () {
    it('collects labels and references separately', function () {
      const { labels, refs } = parseLabelsAndRefs(DOC)
      expect(labels.map(l => l.name)).to.have.members(['sec:intro', 'eq:main', 'fig:plot'])
      expect(refs.map(r => r.name)).to.have.members(['sec:intro', 'eq:main'])
    })
  })

  describe('parseEnvironments', function () {
    it('captures an environment body with its label and caption', function () {
      const [figure] = parseEnvironments(DOC, ['figure'])
      expect(figure.caption).to.equal('A plot')
      expect(figure.label).to.equal('fig:plot')
      expect(figure.line).to.equal(15)
      expect(figure.endLine).to.equal(18)
    })

    it('captures caption correctly when optional argument contains braces', () => {
      const doc = `\\begin{figure}
\\caption[Short title with \\ref{fig1}]{Detailed Full Caption}
\\label{fig:main}
\\end{figure}`
      const envs = parseEnvironments(doc, ['figure'])
      expect(envs).to.have.length(1)
      expect(envs[0].caption).to.equal('Detailed Full Caption')
      expect(envs[0].label).to.equal('fig:main')
    })

    it('matches nested environments of the same name', function () {
      const text = '\\begin{a}\n\\begin{a}\ninner\n\\end{a}\nouter\n\\end{a}'
      const found = parseEnvironments(text, ['a'])
      expect(found).to.have.length(2)
      expect(found[0].endLine).to.equal(6)
    })

    it('returns nothing for an unterminated environment', function () {
      expect(parseEnvironments('\\begin{equation}\nx', ['equation'])).to.have.length(0)
    })
  })

  describe('parseCustomCommands', function () {
    it('reads the name, arity and definition', function () {
      const [command] = parseCustomCommands(DOC)
      expect(command.name).to.equal('\\vect')
      expect(command.arity).to.equal(1)
      expect(command.definition).to.equal('\\mathbf{#1}')
    })

    it('handles the brace-less form and zero arity', function () {
      const [command] = parseCustomCommands('\\newcommand\\R{\\mathbb{R}}')
      expect(command.name).to.equal('\\R')
      expect(command.arity).to.equal(0)
    })

    it('recognises DeclareMathOperator', function () {
      const [command] = parseCustomCommands('\\DeclareMathOperator{\\argmin}{arg\\,min}')
      expect(command.name).to.equal('\\argmin')
    })
  })

  describe('parseTodoNotes', function () {
    it('finds a TODO in a comment', function () {
      const notes = parseTodoNotes(DOC)
      expect(notes[0].kind).to.equal('TODO')
      expect(notes[0].text).to.equal('cite more')
      expect(notes[0].line).to.equal(6)
    })

    it('finds a todo macro', function () {
      const [note] = parseTodoNotes('\\todo{rewrite this}')
      expect(note.kind).to.equal('todo')
      expect(note.text).to.equal('rewrite this')
    })

    it('finds FIXME and XXX', function () {
      expect(parseTodoNotes('% FIXME broken\n% XXX hack').map(n => n.kind)).to.deep.equal([
        'FIXME',
        'XXX',
      ])
    })

    it('finds a TODO in a comment following an escaped percent sign', function () {
      const notes = parseTodoNotes('50\\% completed % TODO: finish')
      expect(notes).to.have.length(1)
      expect(notes[0].kind).to.equal('TODO')
      expect(notes[0].text).to.equal('finish')
    })
  })

  describe('text made to be read again and again', function () {
    this.timeout(60_000)
    const quickly = (parse, text) => {
      const started = Date.now()
      const result = parse(text)
      expect(Date.now() - started, text.slice(0, 20)).to.be.below(2000)
      return result
    }
    const floats = text => parseEnvironments(text, ['figure'])
    const nested = (open, close) => open.repeat(20_000) + close.repeat(20_000)

    it('reads optional arguments that never close or share a close', function () {
      const many = 30_000
      expect(quickly(parseCitations, '\\cite['.repeat(many))).to.deep.equal([])
      expect(quickly(parseCitations, `${'\\cite['.repeat(many)}]${' '.repeat(many)}x`)).to.deep.equal([])
      expect(quickly(parseCitations, `${'\\cite['.repeat(many)}${'[]'.repeat(many)}`)).to.deep.equal([])
      expect(quickly(parseCitations, `${'\\cite['.repeat(many)}]{a}`)).to.have.length(1)
      expect(quickly(parseTodoNotes, '\\todo['.repeat(many))).to.deep.equal([])
      expect(quickly(parseTodoNotes, `${'\\todo['.repeat(many)}]${' '.repeat(many)}x`)).to.deep.equal([])
      quickly(parseTodoNotes, `%${' TODO '.repeat(many)}\r`)
      quickly(parseTodoNotes, `% TODO${':'.repeat(200_000)}\r`)
      quickly(parseCustomCommands, `${'\\newcommand\\a['.repeat(many)}]${' '.repeat(200_000)}`)
      quickly(floats, `\\begin{figure}${'\\label{'.repeat(many)}\\end{figure}`)
    })

    it('reads commands nested in each other', function () {
      quickly(parseSections, nested('\\section{', '}'))
      quickly(parseSections, nested('\\section[', ']'))
      quickly(parseCitations, nested('\\cite{a,', '}'))
      quickly(parseCitations, nested('\\cite[]{', '}'))
      quickly(parseIncludes, nested('\\input{', '}'))
      quickly(parseLabelsAndRefs, nested('\\label{', '}'))
      quickly(parseLabelsAndRefs, nested('\\ref{', '}'))
      quickly(parseTodoNotes, nested('\\todo{', '}'))
      quickly(parseCustomCommands, nested('\\newcommand\\a[1][', ']'))
      quickly(parseCustomCommands, nested('\\newcommand{\\a}{', '}'))
      quickly(floats, nested('\\begin{figure}', '\\end{figure}'))
    })

    it('still reads commands nested a few deep', function () {
      let text = '\\newcommand{\\z}{end}'
      for (let i = 0; i < 8; i++) text = `\\newcommand{\\c}{${text}}`
      expect(parseCustomCommands(text)).to.have.length(9)
      expect(floats('\\begin{figure}'.repeat(8) + '\\end{figure}'.repeat(8))).to.have.length(8)
    })

    it('reads every form of optional argument', function () {
      const keys = text => parseCitations(text).map(c => `${c.command}:${c.key}`)
      expect(keys('\\cite[see][p. 3]{a, b}')).to.deep.equal(['cite:a', 'cite:b'])
      expect(keys('\\citep [see] {a}')).to.deep.equal(['citep:a'])
      expect(keys('\\cite[see \\cite{x}]{a} \\citet{b}')).to.deep.equal(['cite:a', 'citet:b'])
      expect(keys('\\cite[open \\cite{b}')).to.deep.equal(['cite:b'])
      expect(keys('\\cite[a] [b]{c} \\cite{d}')).to.deep.equal(['cite:d'])
      expect(parseTodoNotes('\\todo[inline] {x}\\todo[a][b]{y}').map(n => n.text)).to.deep.equal(['x'])
    })
  })

  describe('unclosed optional arguments', function () {
    it('finishes thousands of unclosed [ arguments well inside the time bound', function () {
      const text = '\\section[ '.repeat(8000) + 'x'.repeat(200000)
      const started = Date.now()
      expect(parseSections(text)).to.deep.equal([])
      expect(Date.now() - started).to.be.below(1000)
    })

    it('still reads a section whose optional argument closes', function () {
      const sections = parseSections('\\section[short]{Intro}\nbody')
      expect(sections).to.have.length(1)
      expect(sections[0].title).to.equal('Intro')
    })
  })
})
