import getMeta from '@/utils/meta'

// Server-rendered admin dates, in the page language and the browser's time
// zone, as the admin pages built in React show them
export function formatLocalDates(elements: NodeListOf<HTMLTimeElement>) {
  const format = new Intl.DateTimeFormat(
    getMeta('ol-i18n')?.currentLangCode ?? 'en',
    { dateStyle: 'medium', timeStyle: 'short' }
  )
  for (const element of elements) {
    const date = new Date(element.dateTime)
    if (!isNaN(date.getTime())) element.textContent = format.format(date)
  }
}
