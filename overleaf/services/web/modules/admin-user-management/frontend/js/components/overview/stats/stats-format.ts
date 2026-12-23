import { uiLocale } from '../../../utils/ui-dates'

export type Format = (value: any) => string

export const formatNumber: Format = value =>
  new Intl.NumberFormat(uiLocale(), { maximumFractionDigits: 1 }).format(value)

export const formatText: Format = value => String(value)

function formatUnit(value: number, unit: string) {
  return new Intl.NumberFormat(uiLocale(), {
    style: 'unit',
    unit,
    maximumFractionDigits: 1,
  }).format(value)
}

const BYTE_UNITS = ['byte', 'kilobyte', 'megabyte', 'gigabyte', 'terabyte']

export const formatBytes: Format = value => {
  let size = value
  let unit = 0
  while (size >= 1024 && unit < BYTE_UNITS.length - 1) {
    size /= 1024
    unit++
  }
  return formatUnit(size, BYTE_UNITS[unit])
}

export const formatMilliseconds: Format = value =>
  formatUnit(value / 1000, 'second')

export const formatUptime: Format = seconds => {
  if (seconds >= 24 * 3600) return formatUnit(seconds / (24 * 3600), 'day')
  if (seconds >= 3600) return formatUnit(seconds / 3600, 'hour')
  return formatUnit(Math.round(seconds / 60), 'minute')
}

// The server counts in UTC days
export const formatDay: Format = day =>
  new Intl.DateTimeFormat(uiLocale(), {
    dateStyle: 'medium',
    timeZone: 'UTC',
  }).format(new Date(`${day}T00:00:00Z`))
