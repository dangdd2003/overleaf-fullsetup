import getMeta from '@/utils/meta'

// Dates follow the page language, not the browser's locale
export function uiLocale(): string {
  return getMeta('ol-i18n')?.currentLangCode ?? 'en'
}

const UNITS: Array<[Intl.RelativeTimeFormatUnit, number]> = [
  ['year', 365 * 24 * 3600],
  ['month', 30 * 24 * 3600],
  ['day', 24 * 3600],
  ['hour', 3600],
  ['minute', 60],
]

// "3 days ago" in the page language
export function relativeTime(date: string | number | Date): string {
  const seconds = (new Date(date).getTime() - Date.now()) / 1000
  const format = new Intl.RelativeTimeFormat(uiLocale(), { numeric: 'auto' })
  const unit = UNITS.find(([, size]) => Math.abs(seconds) >= size)
  return unit
    ? format.format(Math.round(seconds / unit[1]), unit[0])
    : format.format(0, 'second')
}
