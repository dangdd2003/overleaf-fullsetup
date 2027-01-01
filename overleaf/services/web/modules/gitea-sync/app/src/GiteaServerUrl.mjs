// The server address is entered by the user. It must be an https origin on
// port 443 with an optional path prefix (for servers under a subpath); the guarded HTTP
// client handles private-address blocking on every request.
const MAX_LENGTH = 2048

export const GITEA_COM = 'https://gitea.com'

function _invalid(message) {
  const err = new Error(message)
  err.code = 'invalid_server_address'
  err.status = 400
  return err
}

export function normalizeServerUrl(input) {
  if (typeof input !== 'string' || input.length === 0 || input.length > MAX_LENGTH) {
    throw _invalid('invalid server address')
  }
  // WHATWG parsing resolves dot segments, so they are refused on the raw input
  if (/(^|\/)\.\.?(\/|$)/.test(input.trim().replace(/^https?:\/\/[^/]*/i, ''))) {
    throw _invalid('invalid server address')
  }
  let url
  try {
    url = new URL(input.trim())
  } catch {
    throw _invalid('invalid server address')
  }
  if (url.protocol !== 'https:') throw _invalid('server address must use https')
  // WHATWG URL gives '' for the default port, 443
  if (url.port !== '') throw _invalid('server address must use port 443')
  if (url.username || url.password) throw _invalid('invalid server address')
  if (url.search || url.hash) throw _invalid('invalid server address')
  if (!url.hostname) throw _invalid('invalid server address')
  const path = url.pathname.replace(/\/+$/, '')
  return `${url.origin}${path}`
}

// Every API call uses this base, never a clone_url or html_url from a reply.
export function apiBaseFor(serverUrl) {
  return `${normalizeServerUrl(serverUrl)}/api/v1`
}

export function gitBaseFor(serverUrl) {
  return normalizeServerUrl(serverUrl)
}

export default { normalizeServerUrl, apiBaseFor, gitBaseFor }
