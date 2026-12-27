import moment from 'moment'
import getMeta from '@/utils/meta'

// moment has only English loaded, so other page languages are formatted by Intl
export function pageLanguage(): string {
  return getMeta('ol-i18n')?.currentLangCode ?? 'en'
}

const RELATIVE_UNITS: Array<[Intl.RelativeTimeFormatUnit, number]> = [
  ['year', 365 * 24 * 3600],
  ['month', 30 * 24 * 3600],
  ['day', 24 * 3600],
  ['hour', 3600],
  ['minute', 60],
]

export function formatDate(date: moment.MomentInput, format?: string) {
  if (!date) return 'N/A'
  const language = pageLanguage()
  if (format == null && language !== 'en') {
    return new Date(moment(date).valueOf()).toLocaleString(language, {
      dateStyle: 'medium',
      timeStyle: 'short',
    })
  }
  if (format == null) {
    format = 'Do MMM YYYY, h:mm a'
  }
  return moment(date).format(format)
}

export function fromNowDate(date: moment.MomentInput | string) {
  const language = pageLanguage()
  if (language === 'en') {
    return moment(date).fromNow()
  }
  const seconds = (moment(date).valueOf() - Date.now()) / 1000
  const relative = new Intl.RelativeTimeFormat(language, { numeric: 'auto' })
  const unit = RELATIVE_UNITS.find(([, size]) => Math.abs(seconds) >= size)
  return unit
    ? relative.format(Math.round(seconds / unit[1]), unit[0])
    : relative.format(0, 'second')
}
