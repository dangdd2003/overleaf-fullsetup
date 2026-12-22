import { Tooltip } from 'bootstrap'

const TOOLTIP_INNER = '.tooltip-inner'

function formatTimestamp(timestamp: number): string {
  const date = new Date(timestamp * 1000)
  const locale =
    document.documentElement.lang || navigator.language || 'en'
  const options: Intl.DateTimeFormatOptions = {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }
  try {
    return new Intl.DateTimeFormat(locale, options).format(date)
  } catch {
    return new Intl.DateTimeFormat('en', options).format(date)
  }
}

// "Last Updated: N days ago" on detail pages: the tooltip shows the exact
// date in the viewer's timezone, formatted like the official gallery.
export function setupTimestampTooltips(root: ParentNode = document) {
  root
    .querySelectorAll<HTMLElement>('[data-timestamp-for-title]')
    .forEach(element => {
      const timestamp = parseInt(
        element.getAttribute('data-timestamp-for-title') || '',
        10
      )
      if (isNaN(timestamp)) {
        return
      }
      const title = formatTimestamp(timestamp)

      // The shared tooltip setup may already have created the instance from a
      // server-rendered title, so update its content rather than the attribute.
      if (!Tooltip.getInstance(element)) {
        element.setAttribute('data-bs-title', title)
      }
      element.setAttribute('data-bs-original-title', title)
      Tooltip.getOrCreateInstance(element).setContent({
        [TOOLTIP_INNER]: title,
      })
    })
}
