import { expect } from 'chai'
import {
  headersFromText,
  headersToText,
  isBrokenHeader,
  isBrokenKey,
  keysFromText,
  keysToText,
  splitLines,
} from '../../../../frontend/js/features/ai-assist/components/lines-setting'

const MASK = '••••••••'

describe('lines setting', function () {
  it('splits at commas and new lines, and drops blanks and repeats', function () {
    expect(splitLines(' a,b\n\nc ,, a\n')).to.deep.equal(['a', 'b', 'c'])
    expect(splitLines(' \n,')).to.deep.equal([])
  })

  it('keeps which saved key each line stands for', function () {
    const text = keysToText([MASK, MASK, MASK])
    expect(text).to.equal(`${MASK} (1)\n${MASK} (2)\n${MASK} (3)`)
    expect(keysFromText(`${MASK} (3)\nnew\n${MASK} (1)`)).to.deep.equal([
      `${MASK}#2`,
      'new',
      `${MASK}#0`,
    ])
  })

  it('takes a key typed next to a saved one as another key', function () {
    expect(keysFromText(`${MASK} (1)tvly-new`)).to.deep.equal([
      `${MASK}#0`,
      'tvly-new',
    ])
  })

  it('finds a saved key that was partly deleted', function () {
    expect(keysFromText(`${MASK} (1`).some(isBrokenKey)).to.equal(true)
    expect(keysFromText(`•••\nabc`).some(isBrokenKey)).to.equal(true)
    expect(keysFromText(`${MASK} (12)\nabc`).some(isBrokenKey)).to.equal(false)
  })

  it('does not take a damaged mask for the saved key', function () {
    for (const text of [`${MASK.slice(3)} (2)`, `${MASK}• (2)`, '(2)']) {
      expect(keysFromText(text).some(isBrokenKey), text).to.equal(true)
    }
  })

  it('reads headers, whose values may hold commas and colons', function () {
    const headers = [
      { key: 'Accept', value: 'text/html, */*' },
      { key: 'X-Origins', value: 'https://a.lan, https://b.lan' },
      { key: 'Authorization', value: MASK },
    ]
    expect(headersFromText(headersToText(headers))).to.deep.equal(headers)
    expect(headersFromText('X-A: 1, X-B: 2')).to.deep.equal([
      { key: 'X-A', value: '1' },
      { key: 'X-B', value: '2' },
    ])
    expect(headersFromText(`X-A: ${MASK}new`)).to.deep.equal([
      { key: 'X-A', value: 'new' },
    ])
    for (const text of ['X-A', 'X-A:', ': 1', `X-A: ${MASK.slice(1)}`]) {
      expect(headersFromText(text).some(isBrokenHeader), text).to.equal(true)
    }
  })
})
