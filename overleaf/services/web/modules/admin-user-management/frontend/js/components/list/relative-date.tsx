import { relativeTime, uiLocale } from '../../utils/ui-dates'

// "3 days ago" in the page language, with the exact date on hover
export default function RelativeDate({ date }: { date: string }) {
  const when = new Date(date)
  return (
    <time dateTime={when.toISOString()} title={when.toLocaleString(uiLocale())}>
      {relativeTime(when)}
    </time>
  )
}
