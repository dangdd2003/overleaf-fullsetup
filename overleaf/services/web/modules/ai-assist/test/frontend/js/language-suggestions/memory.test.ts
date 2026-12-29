import { expect } from 'chai'
import customLocalStorage from '@/infrastructure/local-storage'
import { buildUnits } from '../../../../frontend/js/features/ai-assist/language-suggestions/units'
import {
  DISMISS_LIMIT,
  dismissedHere,
  dismissedOften,
  forgetAnswers,
  MAX_DISMISSED_HERE,
  noteAccepted,
  noteDismissed,
  noteDismissedHere,
  undoesAccepted,
} from '../../../../frontend/js/features/ai-assist/language-suggestions/memory'

const edit = (original: string, insert: string) => ({ from: 0, to: original.length, original, insert })

describe('language suggestions: remembered answers', function () {
  beforeEach(function () {
    customLocalStorage.clear()
    forgetAnswers()
  })

  it('hides a suggestion that would undo an accepted one, across reloads', function () {
    noteAccepted([edit('which', 'that')])
    expect(undoesAccepted(edit('that', 'which'))).to.equal(true)
    expect(undoesAccepted(edit('which', 'that'))).to.equal(false)
    forgetAnswers()
    expect(undoesAccepted(edit('that', 'which'))).to.equal(true)
  })

  it(`hides a change dismissed ${DISMISS_LIMIT} times`, function () {
    for (let i = 1; i < DISMISS_LIMIT; i++) noteDismissed([edit('data is', 'data are')])
    expect(dismissedOften(edit('data is', 'data are'))).to.equal(false)
    noteDismissed([edit('data  is', 'data are')])
    forgetAnswers()
    expect(dismissedOften(edit('data is', 'data are'))).to.equal(true)
    expect(dismissedOften(edit('data is', 'data were'))).to.equal(false)
  })

  describe('a dismissal remembered by its text', function () {
    const masked = (text: string) => buildUnits(text)[0].masked
    /** The edit replacing `original` in `text`. */
    const at = (text: string, original: string, insert: string) => {
      const from = text.indexOf(original)
      return { from, to: from + original.length, original, insert }
    }
    const TEXT = 'In this paper the results shows a clear gain over the baseline.'

    it('hides the same change however it is cut, across reloads', function () {
      noteDismissedHere(masked(TEXT), [at(TEXT, 'shows', 'show')])
      forgetAnswers()
      expect(dismissedHere(masked(TEXT), at(TEXT, 'shows', 'show'))).to.equal(true)
      expect(dismissedHere(masked(TEXT), at(TEXT, 'results shows a', 'results show a'))).to.equal(true)
      // The sentence cut differently, or edited further away
      const shorter = 'Here the results shows a clear gain over everything.'
      expect(dismissedHere(masked(shorter), at(shorter, 'shows', 'show'))).to.equal(true)
    })

    it('leaves another change, and the same one elsewhere, alone', function () {
      noteDismissedHere(masked(TEXT), [at(TEXT, 'shows', 'show')])
      expect(dismissedHere(masked(TEXT), at(TEXT, 'shows', 'showed'))).to.equal(false)
      const other = 'Our second experiment shows a small loss on every dataset.'
      expect(dismissedHere(masked(other), at(other, 'shows', 'show'))).to.equal(false)
    })

    it('keeps a bounded number', function () {
      for (let i = 0; i <= MAX_DISMISSED_HERE; i++) {
        const text = `Sample number ${i} shows nothing new.`
        noteDismissedHere(masked(text), [at(text, 'shows', 'show')])
      }
      const first = 'Sample number 0 shows nothing new.'
      expect(dismissedHere(masked(first), at(first, 'shows', 'show'))).to.equal(false)
    })
  })
})
