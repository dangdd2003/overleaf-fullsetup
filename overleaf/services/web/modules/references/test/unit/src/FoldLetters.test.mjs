import { describe, expect, it } from 'vitest'
import {
  baseCitationKey,
  normalizeForSearch,
  searchTextOf,
} from '../../../app/src/LibraryManager.mjs'
import { foldedPattern } from '../../../shared/fold-letters.mts'

describe('letters that NFD keeps', () => {
  it.each([
    ['Đặng, Đức', 'Dang2026'],
    ['Łukasiewicz, Jan', 'Lukasiewicz2026'],
    ['{\\O}rsted, Hans', 'Orsted2026'],
    ['Æsir, A.', 'AEsir2026'],
    ['Weiß, A.', 'Weiss2026'],
    ['Yıldız, A.', 'Yildiz2026'],
  ])('are kept in the key of %s', (author, key) => {
    expect(baseCitationKey({ author, year: '2026' })).toBe(key)
  })

  it('do not count when searching', () => {
    expect(searchTextOf('k', { author: 'Đặng' })).toContain('dang')
    expect(normalizeForSearch('Đặng')).toBe('dang')
  })

  it('are found in text stored before they were folded', () => {
    for (const [word, stored] of [
      ['dang', 'đang'],
      ['lodz', 'łodz'],
      ['weiss', 'weiß'],
      ['orsted', 'ørsted'],
    ]) {
      expect(stored).toMatch(new RegExp(foldedPattern(word)))
    }
  })
})
