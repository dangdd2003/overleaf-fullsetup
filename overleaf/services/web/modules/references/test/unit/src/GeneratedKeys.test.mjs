import { describe, expect, it } from 'vitest'
import { generateCitationKey } from '../../../shared/generated-key.mts'
import { matchTokensOf } from '../../../app/src/MatchTokens.mjs'

describe('generated citation keys', () => {
  const thesis = {
    author: 'Doe, Jane',
    title: 'On the Theory of Everything',
    school: 'MIT',
    institution: 'Physics Department',
    year: '2020',
  }

  it('keeps the base while it is free', () => {
    expect(generateCitationKey('Doe2020', 'phdthesis', thesis, new Set())).toBe(
      'Doe2020'
    )
    expect(generateCitationKey('', 'misc', {}, new Set())).toBe('ref')
  })

  it("adds the title's first meaningful word, then the type's fields in order", () => {
    const taken = new Set(['Doe2020'])
    expect(generateCitationKey('Doe2020', 'phdthesis', thesis, taken)).toBe(
      'Doe2020_Theory'
    )
    taken.add('Doe2020_Theory')
    // phdthesis lists institution before school
    expect(generateCitationKey('Doe2020', 'phdthesis', thesis, taken)).toBe(
      'Doe2020_Theory_Physics'
    )
    taken.add('Doe2020_Theory_Physics')
    expect(generateCitationKey('Doe2020', 'phdthesis', thesis, taken)).toBe(
      'Doe2020_Theory_Physics_MIT'
    )
    taken.add('Doe2020_Theory_Physics_MIT')
    expect(generateCitationKey('Doe2020', 'phdthesis', thesis, taken)).toBe(
      'Doe2020_Theory_Physics_MITa'
    )
  })

  it('skips missing fields and goes to a, b when nothing is left', () => {
    const fields = { author: 'Roe, R', title: 'The {É}cole', year: '1999' }
    const taken = new Set(['Roe1999', 'Roe1999_Ecole'])
    expect(generateCitationKey('Roe1999', 'book', fields, taken)).toBe(
      'Roe1999_Ecolea'
    )
  })
})

describe('match tokens', () => {
  it('normalises the DOI and the first author, title and year', () => {
    expect(
      matchTokensOf({
        doi: ' https://doi.org/10.1/AbC ',
        author: 'Müller, Jörg and Roe, R',
        title: 'Deep {Learning}: A Review',
        date: '2015-03',
      })
    ).toEqual({
      doi: '10.1/abc',
      authorTitleYear: 'muller|deep learning a review|2015',
    })
  })

  it('leaves out a token that cannot be made', () => {
    expect(matchTokensOf({ title: 'T', year: '2015' })).toEqual({})
  })
})
