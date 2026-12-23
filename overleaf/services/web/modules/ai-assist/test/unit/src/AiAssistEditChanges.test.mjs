import { describe, it } from 'vitest'
import { expect } from 'chai'
import {
  applyChanges,
  decisionsNotice,
  isAcceptedSubset,
  splitChanges,
} from '../../../app/src/AiAssistEditChanges.mjs'

describe('splitChanges', function () {
  it('gives no changes when the text is the same', function () {
    expect(splitChanges(['a', 'b'], ['a', 'b'])).to.deep.equal([])
  })

  it('gives one change for one replaced line', function () {
    expect(splitChanges(['a', 'b', 'c'], ['a', 'X', 'c'])).to.deep.equal([
      { id: 'c1', startLine: 2, oldLines: ['b'], newLines: ['X'] },
    ])
  })

  it('gives two separate changes with ids c1 and c2', function () {
    expect(
      splitChanges(['a', 'b', 'c', 'd', 'e'], ['A', 'b', 'c', 'D', 'e'])
    ).to.deep.equal([
      { id: 'c1', startLine: 1, oldLines: ['a'], newLines: ['A'] },
      { id: 'c2', startLine: 4, oldLines: ['d'], newLines: ['D'] },
    ])
  })

  it('gives an insertion at the start', function () {
    expect(splitChanges(['a', 'b'], ['N', 'a', 'b'])).to.deep.equal([
      { id: 'c1', startLine: 1, oldLines: [], newLines: ['N'] },
    ])
  })

  it('gives an insertion in the middle', function () {
    expect(splitChanges(['a', 'b'], ['a', 'N', 'b'])).to.deep.equal([
      { id: 'c1', startLine: 2, oldLines: [], newLines: ['N'] },
    ])
  })

  it('gives an insertion after the last line as lines + 1', function () {
    expect(splitChanges(['a', 'b'], ['a', 'b', 'N'])).to.deep.equal([
      { id: 'c1', startLine: 3, oldLines: [], newLines: ['N'] },
    ])
  })

  it('gives a deletion with no new lines', function () {
    expect(splitChanges(['a', 'b', 'c'], ['a', 'c'])).to.deep.equal([
      { id: 'c1', startLine: 2, oldLines: ['b'], newLines: [] },
    ])
  })

  it('gives the whole document as one change when everything is replaced', function () {
    expect(splitChanges(['a', 'b'], ['x', 'y', 'z'])).to.deep.equal([
      { id: 'c1', startLine: 1, oldLines: ['a', 'b'], newLines: ['x', 'y', 'z'] },
    ])
  })

  it('gives the same ids for the same input', function () {
    const before = ['a', 'b', 'c', 'd', 'e', 'f']
    const after = ['a', 'B', 'c', 'd', 'N', 'e', 'f', 'g']
    expect(splitChanges(before, after)).to.deep.equal(splitChanges(before, after))
  })
})

describe('applyChanges', function () {
  const before = ['a', 'b', 'c', 'd', 'e', 'f']
  const after = ['a', 'B', 'c', 'd', 'N', 'e']
  const changes = splitChanges(before, after)

  it('gives the new text when every change is accepted', function () {
    expect(applyChanges(before, changes, ['c1', 'c2', 'c3'])).to.deep.equal(after)
  })

  it('gives the old text when no change is accepted', function () {
    expect(applyChanges(before, changes, [])).to.deep.equal(before)
  })

  it('applies a single change, replacement, insertion or deletion', function () {
    expect(applyChanges(before, changes, ['c1'])).to.deep.equal([
      'a', 'B', 'c', 'd', 'e', 'f',
    ])
    expect(applyChanges(before, changes, ['c2'])).to.deep.equal([
      'a', 'b', 'c', 'd', 'N', 'e', 'f',
    ])
    expect(applyChanges(before, changes, ['c3'])).to.deep.equal([
      'a', 'b', 'c', 'd', 'e',
    ])
  })

  it('keeps the unchanged lines in order for every subset of changes', function () {
    const cases = [
      [[], ['a', 'b', 'c', 'd', 'e', 'f']],
      [['c1', 'c2'], ['a', 'B', 'c', 'd', 'N', 'e', 'f']],
      [['c1', 'c3'], ['a', 'B', 'c', 'd', 'e']],
      [['c2', 'c3'], ['a', 'b', 'c', 'd', 'N', 'e']],
    ]
    for (const [ids, expected] of cases) {
      expect(applyChanges(before, changes, ids)).to.deep.equal(expected)
    }
  })
})

describe('isAcceptedSubset', function () {
  const changes = splitChanges(['a', 'b', 'c'], ['A', 'b', 'C'])

  it('accepts a valid part of the changes', function () {
    expect(isAcceptedSubset(['c1'], changes)).to.be.true
    expect(isAcceptedSubset(['c1', 'c2'], changes)).to.be.true
  })

  it('rejects an empty list', function () {
    expect(isAcceptedSubset([], changes)).to.be.false
  })

  it('rejects an unknown id', function () {
    expect(isAcceptedSubset(['c9'], changes)).to.be.false
  })

  it('rejects a duplicate id', function () {
    expect(isAcceptedSubset(['c1', 'c1'], changes)).to.be.false
  })

  it('rejects values that are not arrays', function () {
    expect(isAcceptedSubset('c1', changes)).to.be.false
    expect(isAcceptedSubset(['c1'], null)).to.be.false
  })
})

describe('decisionsNotice', function () {
  it('says all changes were accepted when none were rejected', function () {
    expect(decisionsNotice(['c1', 'c2'], [])).to.equal(
      'The user accepted all 2 changes.'
    )
  })

  it('says how many were saved and names the rejected change', function () {
    const notice = decisionsNotice(
      ['c1'],
      [{ startLine: 3, oldText: 'old line text', newText: 'new text' }]
    )
    expect(notice).to.include('The user accepted 1 of 2 changes')
    expect(notice).to.include('only those were saved')
    expect(notice).to.include('- at old line 3, to write: new text')
  })

  it('says a rejected deletion is to delete', function () {
    const notice = decisionsNotice(
      ['c1'],
      [{ startLine: 5, oldText: '  gone line\nmore', newText: '' }]
    )
    expect(notice).to.include('- at old line 5, to delete text')
    // The notice sits outside the untrusted frame: no project text in it
    expect(notice).not.to.include('gone line')
  })
})
