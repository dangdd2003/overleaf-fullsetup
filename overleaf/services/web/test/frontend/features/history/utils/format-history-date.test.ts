import { expect } from 'chai'
import {
  formatHistoryDateTime,
  formatHistoryDayHeading,
} from '@/features/history/utils/format-history-date'

describe('history dates', function () {
  const setLanguage = (currentLangCode: string) =>
    window.metaAttributesCache.set('ol-i18n', { currentLangCode })

  it('keeps the English format', function () {
    setLanguage('en')
    expect(formatHistoryDayHeading(new Date())).to.equal('Today')
    expect(formatHistoryDateTime('2026-03-05T14:07:00Z')).to.equal(
      '5th March, 2:07 pm'
    )
  })

  it('follows the page language', function () {
    setLanguage('vi')
    expect(formatHistoryDayHeading(new Date())).to.equal('Hôm nay')
    expect(formatHistoryDateTime('2026-03-05T14:07:00Z')).to.contain('tháng 3')
  })
})
