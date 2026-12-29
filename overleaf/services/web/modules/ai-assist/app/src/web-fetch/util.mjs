import { ProviderError } from '../AiAssistErrors.mjs'

/** Shared by the web tools: errors for the model, and small text helpers. */

export const HOUR_MS = 60 * 60 * 1000

/**
 * `kind` says whether another route to the same page could succeed: a page
 * that refused us or timed out might be readable from an archive, a PDF or a
 * private address never is.
 */
export function webError(message, { status, hint, kind = 'content' } = {}) {
  const error = new ProviderError(message, {
    code: 'webToolError',
    status,
    hint,
  })
  error.kind = kind
  return error
}

export function describeStatus(status) {
  if (status === 401 || status === 403 || status === 451) {
    return 'the site refuses automated readers'
  }
  if (status === 404 || status === 410) return 'the page does not exist'
  if (status === 429) return 'the site is rate-limiting requests'
  if (status >= 500) return 'the site had a server error'
  return ''
}

/** The HTTP error for a page that answered with `status`. */
export function httpStatusError(url, status) {
  const reason = describeStatus(status)
  return webError(
    `${url} returned HTTP ${status}${reason ? `: ${reason}` : ''}.`,
    { status, kind: 'http' }
  )
}

/** Statuses a provider answers with when a key is refused or out of credit. */
export const KEY_REFUSED_STATUSES = Object.freeze([401, 402, 403])
/** Tavily adds its key, plan and pay-as-you-go limits, 432 and 433. */
export const TAVILY_KEY_STATUSES = Object.freeze([401, 402, 403, 432, 433])

/** Whether a content type is a PDF, `application/pdf` or `application/x-pdf`. */
export function isPdfType(contentType) {
  return /application\/(?:x-)?pdf/i.test(contentType)
}

/**
 * An error text without the request's credentials: the given secrets, and any
 * URL's query string, where configured endpoints often carry a key.
 */
export function scrubSecrets(text, secrets = []) {
  let out = String(text ?? '')
  for (const secret of secrets) {
    if (typeof secret === 'string' && secret.length >= 6) {
      out = out.split(secret).join('<redacted>')
    }
  }
  // Matches a URL without a query too, so that none is read twice
  return out.replace(
    /(https?:\/\/[^\s'"<>?#]*)(?:[?#][^\s'"<>)\]]+)?/g,
    '$1'
  )
}

export function collapse(text) {
  return String(text ?? '')
    .replace(/\s+/g, ' ')
    .trim()
}

export function clip(text, max) {
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text
}

export function clampInt(value, min, max, fallback) {
  const parsed = typeof value === 'string' ? Number(value.trim()) : value
  if (typeof parsed !== 'number' || !Number.isFinite(parsed)) return fallback
  return Math.min(max, Math.max(min, Math.trunc(parsed)))
}

/** `YYYY-MM-DD` for anything Date can parse, else ''. */
export function isoDay(value) {
  if (typeof value !== 'string' && typeof value !== 'number') return ''
  const raw = typeof value === 'string' ? value.trim() : value
  if (!raw) return ''
  // Wayback timestamps: 20260407153000
  const stamp = /^(\d{4})(\d{2})(\d{2})\d{0,6}$/.exec(String(raw))
  const date = stamp
    ? new Date(`${stamp[1]}-${stamp[2]}-${stamp[3]}T00:00:00Z`)
    : new Date(raw)
  if (Number.isNaN(date.getTime())) return ''
  const year = date.getUTCFullYear()
  if (year < 1990 || year > 2200) return ''
  return date.toISOString().slice(0, 10)
}

export function safeDecodeURI(uri) {
  if (!uri || typeof uri !== 'string') return ''
  try {
    return decodeURI(uri)
  } catch {
    return uri
  }
}

export function safeDecodeURIComponent(str) {
  if (!str || typeof str !== 'string') return ''
  try {
    return decodeURIComponent(str)
  } catch {
    return str
  }
}

