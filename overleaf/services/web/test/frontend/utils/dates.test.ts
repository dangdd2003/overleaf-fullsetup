import { expect } from 'chai'
import { formatDate, fromNowDate } from '@/utils/dates'
import { formatCreditDeadline } from '@/features/subscription/util/credit-balance'

describe('page language dates', function () {
  const date = new Date(Date.now() - 3 * 24 * 3600 * 1000).toISOString()

  afterEach(function () {
    window.metaAttributesCache.set('ol-i18n', { currentLangCode: 'en' })
  })

  it('keeps the English formats', function () {
    expect(fromNowDate(date)).to.equal('3 days ago')
    expect(formatDate('2026-12-27T08:00:00Z')).to.equal(
      '27th Dec 2026, 8:00 am'
    )
  })

  it('follows a page language other than English', function () {
    window.metaAttributesCache.set('ol-i18n', { currentLangCode: 'vi' })
    expect(fromNowDate(date)).to.equal('3 ngày trước')
    expect(formatDate('2026-12-27T08:00:00Z')).to.include('thg 12')
    expect(formatCreditDeadline('2026-12-27T08:00:00Z')).to.include('thg 12')
  })
})
