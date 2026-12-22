import Settings from '@overleaf/settings'

// Trust the direct co-located CLSI or a TLS-authenticated dedicated remote
// CLSI. A load-balanced backend cannot be fully checked here.
export async function isolatedCompilerAvailable() {
  try {
    const clsi = Settings.apis?.clsi
    const url = new URL(clsi?.url)
    const localClsi =
      url.protocol === 'http:' &&
      url.hostname === '127.0.0.1' &&
      url.port === '3013'
    const trustedHttps =
      url.protocol === 'https:' && process.env.NODE_TLS_REJECT_UNAUTHORIZED !== '0'
    if (
      (!localClsi && !trustedHttps) ||
      url.username ||
      url.password ||
      url.pathname !== '/' ||
      url.search ||
      url.hash ||
      clsi.backendGroupName ||
      Settings.apis?.clsi_new?.url
    )
      return false

    const response = await fetch(
      new URL('/internal/compiler-capability', url),
      {
        signal: AbortSignal.timeout(2000),
        redirect: 'error',
      },
    )
    if (!response.ok) return false
    const capability = await response.json()
    return capability?.dockerRunner === true
  } catch {
    return false
  }
}

export async function requireIsolatedCompiler(req, res, next) {
  if (await isolatedCompilerAvailable()) return next()
  return res.sendStatus(503)
}
