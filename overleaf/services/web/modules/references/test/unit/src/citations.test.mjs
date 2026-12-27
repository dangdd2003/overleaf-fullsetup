import { describe, expect, it } from 'vitest'
import { decodeLatex, foldText } from '../../../frontend/js/citations/latex-text.ts'
import {
  highlightSegments,
  matchesQuery,
  queryWords,
} from '../../../frontend/js/citations/match.ts'

const hit = {
  key: 'muller2019',
  fields: {
    author: 'M{\\"u}ller, Anna and Smith, John',
    title: 'Caf\\\'e {Studies} of Reference Search',
    journal: 'Journal of Tests',
    year: '2019',
  },
}

describe('decodeLatex', () => {
  it('turns accents and braces into text', () => {
    expect(decodeLatex('M{\\"u}ller')).toBe('Müller')
    expect(decodeLatex("Caf\\'e {Studies}")).toBe('Café Studies')
    expect(decodeLatex('\\"{O}ver \\ss{}')).toBe('Över ß')
    expect(decodeLatex('{\\TeX} and \\LaTeX{} basics')).toBe('TeX and LaTeX basics')
    expect(decodeLatex('\\v{C}ech and \\c cedilla')).toBe('Čech and çedilla')
  })

  it('does not take the start of a command for an accent', () => {
    expect(decodeLatex('$\\kappa$-opioid, $\\chi^2$, $\\varepsilon$')).toBe('$κ$-opioid, $χ^2$, $ɛ$')
    expect(decodeLatex('\\url{http://x.org}')).toBe('http://x.org')
  })
})

describe('matchesQuery', () => {
  it('needs every word to match', () => {
    expect(matchesQuery(hit, 'muller reference')).toBe(true)
    expect(matchesQuery(hit, 'muller unicorn')).toBe(false)
  })

  it('ignores case and accents', () => {
    expect(matchesQuery(hit, 'MÜLLER')).toBe(true)
    expect(matchesQuery(hit, 'cafe')).toBe(true)
  })

  it('searches key, author, title, journal and year', () => {
    expect(matchesQuery(hit, 'muller2019')).toBe(true)
    expect(matchesQuery(hit, 'smith')).toBe(true)
    expect(matchesQuery(hit, 'journal 2019')).toBe(true)
    expect(matchesQuery(hit, '2018')).toBe(false)
  })

  it('ignores punctuation around words', () => {
    expect(matchesQuery(hit, 'Studies, 2019')).toBe(true)
    expect(matchesQuery(hit, '"Reference Search" (2019)')).toBe(true)
  })

  it('matches everything for an empty query', () => {
    expect(queryWords('   ')).toEqual([])
    expect(matchesQuery(hit, '')).toBe(true)
  })
})

describe('highlightSegments', () => {
  it('marks matched words in the decoded text', () => {
    const segments = highlightSegments('Caf\\\'e {Studies}', 'cafe stud')
    expect(segments).toEqual([
      { text: 'Café', highlighted: true },
      { text: ' ', highlighted: false },
      { text: 'Stud', highlighted: true },
      { text: 'ies', highlighted: false },
    ])
  })

  it('returns one plain segment without a match', () => {
    expect(highlightSegments('Plain title', 'zebra')).toEqual([
      { text: 'Plain title', highlighted: false },
    ])
  })

  it('folds text the same way as matching', () => {
    expect(foldText('Émile')).toBe('emile')
  })
})
