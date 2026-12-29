import Settings from '@overleaf/settings'
import logger from '@overleaf/logger'
import compilerPolicy from '@overleaf/settings/compilerPolicy.cjs'

const { validatePageCompilePolicy, validateTypstPackagesPolicy } =
  compilerPolicy
const CACHE_MS = 5000
const TIMEOUT_MS = 2000
let cached = null
let expires = 0
let pending

/**
 * What the admin set in Site Compilers. When web does not answer, the last known
 * settings; null before the first answer, and then the defaults apply.
 */
async function get() {
  const web = Settings.apis?.web
  if (!web?.url || !web.user || !web.pass) return null
  if (Date.now() < expires) return cached
  if (pending) return pending
  pending = (async () => {
    try {
      const url = new URL('/internal/compiler-policy', web.url)
      const auth = Buffer.from(`${web.user}:${web.pass}`).toString('base64')
      const response = await fetch(url, {
        headers: { authorization: `Basic ${auth}` },
        signal: AbortSignal.timeout(TIMEOUT_MS),
        redirect: 'error',
      })
      if (!response.ok) throw new Error(`web returned ${response.status}`)
      const data = await response.json()
      cached = {
        pageCompile: validatePageCompilePolicy(data.pageCompile),
        typstPackages: validateTypstPackagesPolicy(data.typstPackages),
      }
    } catch (err) {
      logger.warn({ err }, 'unable to refresh compiler policy')
    } finally {
      expires = Date.now() + CACHE_MS
    }
    return cached
  })().finally(() => {
    pending = null
  })
  return pending
}

export default { get }
