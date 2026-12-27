import moment from 'moment'
import { formatTime, relativeDate } from '@/features/utils/format-date'
import { pageLanguage } from '@/utils/dates'

// moment has only English loaded, so other page languages are formatted by Intl
function formatHistoryDate(
  date: moment.MomentInput,
  format: string,
  options: Intl.DateTimeFormatOptions
) {
  const language = pageLanguage()
  if (language === 'en') {
    return formatTime(date, format)
  }
  return new Intl.DateTimeFormat(language, options).format(
    moment(date).valueOf()
  )
}

export const formatHistoryDateTime = (
  date: moment.MomentInput,
  format = 'Do MMMM, h:mm a'
) =>
  formatHistoryDate(date, format, {
    day: 'numeric',
    month: 'long',
    hour: 'numeric',
    minute: '2-digit',
  })

export const formatHistoryDay = (date: moment.MomentInput) =>
  formatHistoryDate(date, 'Do MMMM', { day: 'numeric', month: 'long' })

export const formatHistoryTime = (date: moment.MomentInput) =>
  formatHistoryDate(date, 'h:mm a', { hour: 'numeric', minute: '2-digit' })

export function formatHistoryDayHeading(date: moment.MomentInput) {
  const language = pageLanguage()
  if (language === 'en') {
    return relativeDate(date)
  }
  const days = moment(date).startOf('day').diff(moment().startOf('day'), 'days')
  const heading =
    Math.abs(days) <= 1
      ? new Intl.RelativeTimeFormat(language, { numeric: 'auto' }).format(
          days,
          'day'
        )
      : new Intl.DateTimeFormat(language, {
          weekday: 'short',
          day: 'numeric',
          month: 'short',
          year: 'numeric',
        }).format(moment(date).valueOf())
  return heading.charAt(0).toLocaleUpperCase(language) + heading.slice(1)
}
