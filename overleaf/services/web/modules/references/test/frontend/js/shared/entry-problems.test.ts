import { expect } from 'chai'
import {
  duplicateKeys,
  missingFieldGroups,
} from '../../../../frontend/js/shared/entry-problems'

describe('Library entry problems', function () {
  it('finds keys that more than one entry has', function () {
    expect([...duplicateKeys(['a', 'b', 'a', 'c', 'a'])]).to.deep.equal(['a'])
  })

  it("lists the required fields upstream's entry type lacks", function () {
    expect(
      missingFieldGroups('article', { author: 'Doe, J', title: 'T', date: '' })
    ).to.deep.equal([
      ['journal', 'journaltitle'],
      ['year', 'date'],
    ])
    expect(
      missingFieldGroups('article', {
        author: 'Doe, J',
        title: 'T',
        journaltitle: 'J',
        year: '2020',
      })
    ).to.deep.equal([])
  })
})
