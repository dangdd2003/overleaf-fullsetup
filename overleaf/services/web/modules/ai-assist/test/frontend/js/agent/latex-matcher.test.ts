import { expect } from 'chai'
import {
  cleanOldText,
  cleanLineNumbers,
  cleanLineNumberPrefixes,
  strayLineNumber,
  tokenizeCode,
  countOccurrences,
  findWhitespaceAgnosticAnchor,
  findFuzzyUniqueAnchor,
  findFuzzyWordWindow,
  formatAmbiguousOccurrences,
  locateAnchorInText,
  findMatchingLines,
  fitReplacement,
} from '../../../../frontend/js/features/ai-assist/agent/latex-matcher'

describe('latex-matcher', function () {
  describe('cleanOldText', function () {
    it('normalizes double-escaped LaTeX macro backslashes', function () {
      expect(cleanOldText('\\\\begin{equation}')).to.equal('\\begin{equation}')
      expect(cleanOldText('\\\\centering\\\\small')).to.equal(
        '\\centering\\small'
      )
      expect(cleanOldText('\\\\usepackage[utf8]{inputenc}')).to.equal(
        '\\usepackage[utf8]{inputenc}'
      )
    })

    it('strips line-number prefixes from oldText', function () {
      expect(cleanOldText('14: \\usepackage{amsmath}')).to.equal(
        '\\usepackage{amsmath}'
      )
      expect(cleanOldText('  102| \\begin{document}')).to.equal(
        '\\begin{document}'
      )
    })
  })

  describe('countOccurrences', function () {
    it('finds no match for a whitespace-only needle the text lacks', function () {
      expect(countOccurrences('\\documentclass{article}\n', '\u202f')).to.equal(
        0
      )
    })
  })

  describe('cleanLineNumberPrefixes (The Numbering Trap Guard)', function () {
    const doc = Array.from({ length: 20 }, (_, i) => `line${i + 1}`).join('\n')

    it('strips line numbers that count on from the first line replaced', function () {
      const contaminated =
        '14: \\usepackage{amsmath}\n15: \\usepackage{amssymb}\n16: \\usepackage{graphicx}'
      const cleaned = cleanLineNumberPrefixes(contaminated, doc, 14, 15)
      expect(cleaned).to.equal(
        '\\usepackage{amsmath}\n\\usepackage{amssymb}\n\\usepackage{graphicx}'
      )
    })

    it('strips the prefix of a single line', function () {
      const contaminated = '14: \\usepackage{amsmath}'
      expect(cleanLineNumberPrefixes(contaminated, doc, 14, 14)).to.equal(
        '\\usepackage{amsmath}'
      )
    })

    it('keeps numbers that are not the ones of the lines', function () {
      for (const text of [
        '8080: web\n9090: metrics',
        '09:30 Opening\n10:15 Keynote',
        '14: a\n16: b',
        '14: a\nb',
        '13: a',
        '14:a',
      ]) {
        expect(cleanLineNumberPrefixes(text, doc, 14, 15), text).to.equal(text)
      }
      const numbered = '1: a\n2: b'
      expect(
        cleanLineNumberPrefixes(numbered, '1: "x"\n2: "y"', 1, 2)
      ).to.equal(numbered)
    })

    it('preserves legitimate numbered lists and text containing numbers without colon prefix', function () {
      const list =
        '\\begin{enumerate}\n\\item 1. First point\n\\item 2. Second point\n\\end{enumerate}'
      expect(cleanLineNumberPrefixes(list, doc, 1, 4)).to.equal(list)
    })

    it('preserves legitimate text where only an isolated single line starts with a number', function () {
      const text =
        'Some introductory text.\n42 is the answer to the universe.\nMore text here.'
      expect(cleanLineNumberPrefixes(text, doc, 42, 42)).to.equal(text)
    })
  })

  describe('line numbers the document itself shows', function () {
    const doc = '= Title\n\n#cite(<a>)\ntext\n\n#bibliography("refs.bib")'
    const clean = (text: string) => cleanLineNumberPrefixes(text, doc, 4, 4)

    it('strips numbers with a gap that quote their own lines', function () {
      expect(clean('5: \n6: #bibliography("references.bib")')).to.equal(
        '\n#bibliography("references.bib")'
      )
      expect(clean('text\n5: \n6: #bibliography("refs.bib")')).to.equal(
        'text\n\n#bibliography("refs.bib")'
      )
    })

    it('keeps text that only looks numbered, and does not flag it', function () {
      for (const text of ['8080: web', '09:30 Opening', '2024: a good year']) {
        expect(clean(text)).to.equal(text)
        expect(strayLineNumber(text, doc, 4, 4, true)).to.equal(null)
      }
    })

    it('flags a number that was left in', function () {
      const text = 'new words\n7: #pagebreak()'
      expect(clean(text)).to.equal(text)
      expect(strayLineNumber(text, doc, 4, 4, true)).to.equal('7: #pagebreak()')
      expect(strayLineNumber(text, doc, 4, 4, false)).to.equal(null)
    })
  })

  describe('locateAnchorInText 4-tier hierarchy', function () {
    const doc =
      '\\documentclass{article}\n\\usepackage{amsmath}\n\\begin{document}\n\\section{Intro}\nHello world\n\\end{document}'

    it('tier 1: matches exact text', function () {
      const match = locateAnchorInText(doc, '\\section{Intro}')
      expect(match).to.deep.equal({ type: 'exact', anchor: '\\section{Intro}' })
    })

    it('tier 2: matches double-escaped backslashes and cleaned line numbers', function () {
      const match = locateAnchorInText(doc, '\\\\section{Intro}')
      expect(match).to.deep.equal({
        type: 'cleaned',
        anchor: '\\section{Intro}',
      })
      const matchWithLine = locateAnchorInText(doc, '4: \\section{Intro}')
      expect(matchWithLine).to.deep.equal({
        type: 'cleaned',
        anchor: '\\section{Intro}',
      })
    })

    it('tier 3: matches fuzzy trimmed anchor with whitespace/indentation differences', function () {
      const docWithIndent =
        '\\documentclass{article}\n\\usepackage{amsmath}\n\\begin{document}\n  \\section{Intro}\nHello world\n\\end{document}'
      const match = locateAnchorInText(docWithIndent, '    \\section{Intro}')
      expect(match).to.deep.equal({
        type: 'fuzzy',
        anchor: '  \\section{Intro}',
        charStart: 62,
        charEnd: 79,
      })
    })

    it('tier 4: matches whitespace-agnostic LaTeX tokens', function () {
      const match = locateAnchorInText(doc, '\\section  {Intro}')
      expect(match?.type).to.equal('whitespace')
      expect(match?.anchor).to.equal('\\section{Intro}')
    })

    it('tier 5: matches multi-line wrapped paragraph from a single-line search query', function () {
      const longDoc =
        '\\section{Conclusion}\n' +
        'Our empirical results on the LogicBench dataset indicate a significant\n' +
        'improvement over baseline models, particularly in tasks requiring\n' +
        'recursive reasoning and adherence to strict constraints. The $15\\%$ increase\n' +
        'in consistency suggests that the HLT architecture effectively bridges the gap\n' +
        'between pattern recognition and symbolic manipulation.\n' +
        '\\subsection{Future Work}'

      const query =
        'Our empirical results on the LogicBench dataset indicate a significant improvement over baseline models, particularly in tasks requiring recursive reasoning and adherence to strict constraints. The 15% increase in consistency suggests that the HLT architecture effectively bridges the gap between pattern recognition and symbolic manipulation.'

      const match = locateAnchorInText(longDoc, query)
      expect(match).to.exist
      expect(match?.type).to.equal('fuzzy_words')
      expect(match?.anchor).to.include('Our empirical results')
      expect(match?.anchor).to.include('symbolic manipulation.')
    })

    it('tier 5: matches across LaTeX quote differences and math symbol escaping', function () {
      const quoteDoc =
        '\\section{Discussion}\n' +
        "The model remains susceptible to ``logical hallucinations,'' where the\n" +
        'system finds a mathematically valid but semantically nonsensical path to\n' +
        'a conclusion in about 10% of cases.\n'

      const query =
        'The model remains susceptible to "logical hallucinations," where the system finds a mathematically valid but semantically nonsensical path to a conclusion in about 10\\% of cases.'

      const match = locateAnchorInText(quoteDoc, query)
      expect(match).to.exist
      expect(match?.type).to.equal('fuzzy_words')
      expect(match?.anchor).to.include('logical hallucinations')
    })

    it('returns null when anchor is absent', function () {
      const match = locateAnchorInText(doc, '\\section{NonExistent}')
      expect(match).to.equal(null)
    })
  })

  describe('formatAmbiguousOccurrences', function () {
    it('returns formatted snippets with line numbers around candidate lines', function () {
      const doc =
        '\\begin{definition}[Prior Knowledge]\n' +
        '  Some text\n' +
        '\\end{definition}\n\n' +
        '\\begin{definition}[Soundness]\n' +
        '  Other text\n' +
        '\\end{definition}'

      const formatted = formatAmbiguousOccurrences(doc, [1, 5])
      expect(formatted).to.include('Occurrence around line 1:')
      expect(formatted).to.include('1: \\begin{definition}[Prior Knowledge]')
      expect(formatted).to.include('Occurrence around line 5:')
      expect(formatted).to.include('5: \\begin{definition}[Soundness]')
    })
  })

  describe('locateAnchorInText, against the server twin', function () {
    it('finds the quoted line, not the first place its words are in', function () {
      expect(locateAnchorInText('foo bar\nbar\nend', 'bar')).to.include({
        type: 'fuzzy',
        charStart: 8,
        charEnd: 11,
      })
    })

    it('finds a line that ends in spaces the quote lacks', function () {
      expect(locateAnchorInText('a\nx = 1  \ny\n', 'x = 1\ny')).to.include({
        type: 'fuzzy',
        anchor: 'x = 1  \ny',
      })
    })

    it('does not put the blank lines of the quote in twice', function () {
      const doc = 'a\n\nx = 1  \ny\n\nb'
      const at = doc.indexOf('x')
      expect(
        fitReplacement(doc, at, at + 9, '\nx = 1\ny\n', '\nx = 2\ny\n', false)
      ).to.deep.equal({ start: at, newText: 'x = 2\ny' })
    })

    it('answers quickly for repeated words and blank lines', function () {
      const from = Date.now()
      locateAnchorInText('a '.repeat(200_000), 'a a a a z')
      locateAnchorInText('a '.repeat(19_000), `${'a '.repeat(900)}z`)
      locateAnchorInText('\n'.repeat(400_000), `${'\n'.repeat(200_000)}zz`)
      expect(Date.now() - from).to.be.below(5000)
    })
  })

  describe('findMatchingLines', function () {
    const doc = 'alpha\nbeta\ngamma\nbeta\nepsilon'

    it('returns 1-based candidate line numbers for occurrences', function () {
      const lines = findMatchingLines(doc, 'beta')
      expect(lines).to.deep.equal([2, 4])
    })

    it('finds candidate line for first line of multi-line anchor', function () {
      const lines = findMatchingLines(doc, 'gamma\nunknown')
      expect(lines).to.deep.equal([3])
    })

    it('returns empty array when no line matches', function () {
      expect(findMatchingLines(doc, 'zeta')).to.deep.equal([])
    })
  })
})
