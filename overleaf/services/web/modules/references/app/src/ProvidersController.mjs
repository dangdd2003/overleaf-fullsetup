import { expressify } from '@overleaf/promise-utils'
import logger from '@overleaf/logger'
import Settings from '@overleaf/settings'
import SessionManager from '../../../../app/src/Features/Authentication/SessionManager.mjs'
import { z, parseReq } from '../../../../app/src/infrastructure/Validation.mjs'
import * as MendeleyClient from './MendeleyClient.mjs'
import * as MendeleyOAuth from './MendeleyOAuth.mjs'
import { ProviderError } from './ProviderError.mjs'
import { getProviderStatus } from './ProviderStatus.mjs'
import { PROVIDERS, getAccess } from './ReferencesAccess.mjs'
import {
  deleteCredentials,
  saveCredentials,
} from './ReferencesCredentials.mjs'
import { dropSearchCache, searchProvider } from './ReferencesSearch.mjs'
import {
  getSyncOverview,
  removeProvider,
  requestSync,
  setSyncedLibraries,
} from './ReferencesSyncManager.mjs'
import * as ZoteroClient from './ZoteroClient.mjs'
import * as ZoteroOAuth from './ZoteroOAuth.mjs'

const CLIENTS = { zotero: ZoteroClient, mendeley: MendeleyClient }
const NAMES = { zotero: 'Zotero', mendeley: 'Mendeley' }
const SETTINGS_PAGE = '/user/settings#references'
const LINKING_MAX_AGE_MS = 15 * 60 * 1000

const provider = z.enum(PROVIDERS)
const providerSchema = z.object({ params: z.object({ provider }) })
const callbackSchema = z.object({
  params: z.object({ provider }),
  query: z.object({
    oauth_token: z.string().optional(),
    oauth_verifier: z.string().optional(),
    code: z.string().optional(),
    state: z.string().optional(),
    error: z.string().optional(),
  }),
})
const searchSchema = z.object({
  params: z.object({ provider }),
  query: z.object({ q: z.string().max(200) }),
})
const statusSchema = z.object({
  params: z.object({ provider }),
  query: z.object({ force: z.literal('true').optional() }),
})
const syncedLibrariesSchema = z.object({
  params: z.object({ provider }),
  body: z.object({
    libraries: z
      .array(
        z.object({
          libraryType: z.enum(['user', 'group']),
          libraryId: z.string().max(64),
          collections: z
            .array(z.object({ id: z.string().max(64), name: z.string().max(500) }))
            .max(500),
        })
      )
      .max(100),
  }),
})
const requestSyncSchema = z.object({
  body: z.object({ force: z.boolean().optional() }),
})

const userIdOf = req => SessionManager.getLoggedInUserId(req.session)

// Not 502 or 504: Cloudflare replaces their body, so the code would be lost
const STATUS = { relink: 403, rate_limited: 429, not_found: 404 }

/** Answers a provider failure with its code; anything else is a server error. */
const handler = action =>
  expressify(async (req, res) => {
    try {
      await action(req, res)
    } catch (error) {
      if (!(error instanceof ProviderError)) throw error
      logger.warn({ err: error, userId: userIdOf(req) }, 'reference manager error')
      const { retryAfter, status } = error.info ?? {}
      const reason =
        error.info?.reason ?? (status === 403 ? 'forbidden' : undefined)
      if (retryAfter) res.setHeader('Retry-After', String(retryAfter))
      res
        .status(STATUS[error.code] ?? 503)
        .json({ error: error.code, reason, retryAfter })
    }
  })

async function checkAccess(req, res, feature, name) {
  const access = await getAccess(userIdOf(req))
  if (access[feature] && (!name || access.providers[name])) return true
  res.status(403).json({ error: 'feature_not_available' })
  return false
}

function finishWithError(req, res, key, name) {
  req.session.referenceLinkingErrorMessage = req.i18n.translate(key, {
    provider: NAMES[name],
    appName: Settings.appName,
  })
  res.redirect(SETTINGS_PAGE)
}

async function startLinking(req, res) {
  const { provider: name } = parseReq(req, providerSchema).params
  const access = await getAccess(userIdOf(req))
  if (!access.accountLinking || !access.providers[name]) {
    return res.redirect('/user/settings')
  }
  try {
    const { url, ...pending } =
      name === 'zotero'
        ? await ZoteroOAuth.startAuthorization()
        : MendeleyOAuth.startAuthorization()
    req.session.referenceLinking = { name, at: Date.now(), ...pending }
    res.redirect(url)
  } catch (err) {
    logger.warn({ err, provider: name }, 'could not start account linking')
    finishWithError(req, res, 'reference_manager_link_error', name)
  }
}

async function finishLinking(req, res) {
  const { params, query } = parseReq(req, callbackSchema)
  const name = params.provider
  const userId = userIdOf(req)
  const pending = req.session.referenceLinking
  delete req.session.referenceLinking
  const access = await getAccess(userId)
  if (!access.accountLinking || !access.providers[name]) {
    return res.redirect('/user/settings')
  }
  // The answer must belong to the request this session started
  const token = name === 'zotero' ? query.oauth_token : query.state
  const expected = name === 'zotero' ? pending?.token : pending?.state
  if (
    pending?.name !== name ||
    !token ||
    token !== expected ||
    Date.now() - pending.at > LINKING_MAX_AGE_MS
  ) {
    return finishWithError(req, res, 'reference_manager_link_error', name)
  }
  const proof = name === 'zotero' ? query.oauth_verifier : query.code
  if (query.error || !proof) {
    return finishWithError(req, res, 'reference_manager_link_denied', name)
  }
  try {
    if (name === 'zotero') {
      const credentials = await ZoteroOAuth.finishAuthorization({
        token: pending.token,
        secret: pending.secret,
        verifier: proof,
      })
      await saveCredentials(userId, name, credentials)
    } else {
      const tokens = await MendeleyOAuth.finishAuthorization(proof)
      const accountId = await MendeleyClient.getProfileId(
        userId,
        tokens.accessToken
      )
      await saveCredentials(userId, name, { accountId, tokens })
    }
  } catch (err) {
    logger.warn({ err, userId, provider: name }, 'could not link the account')
    return finishWithError(req, res, 'reference_manager_link_error', name)
  }
  // What the account before it was refused or had is out of date
  await dropSearchCache(userId, name)
  req.session.referenceLinkingSuccessMessage = req.i18n.translate(
    'reference_manager_linked'
  )
  res.redirect(SETTINGS_PAGE)
}

// Also used by the admin user page
export async function unlinkAccount(userId, name) {
  if (name === 'zotero') {
    try {
      await ZoteroClient.revokeKey(await ZoteroClient.getAccount(userId))
    } catch (err) {
      logger.warn({ err, userId }, 'could not delete the Zotero key')
    }
  }
  await deleteCredentials(userId, name)
  await removeProvider(userId, name)
  await dropSearchCache(userId, name)
}

async function unlink(req, res) {
  const { provider: name } = parseReq(req, providerSchema).params
  await unlinkAccount(userIdOf(req), name)
  // The settings widget unlinks with a form post, so the page reloads; the
  // editor's integration card asks for JSON and needs no page
  if (!req.accepts('html')) return res.sendStatus(204)
  res.redirect(SETTINGS_PAGE)
}

async function getLibraries(req, res) {
  const { provider: name } = parseReq(req, providerSchema).params
  if (!(await checkAccess(req, res, 'accountLinking', name))) return
  const account = await CLIENTS[name].getAccount(userIdOf(req))
  res.json({ libraries: await CLIENTS[name].getLibraries(account) })
}

async function search(req, res) {
  const { params, query } = parseReq(req, searchSchema)
  const name = params.provider
  if (!(await checkAccess(req, res, 'liveReferenceSearch', name))) return
  // A newer keystroke closes this request, which then stops the provider's
  const closed = new AbortController()
  res.on('close', () => closed.abort())
  try {
    res.json(
      await searchProvider(userIdOf(req), name, query.q, closed.signal)
    )
  } catch (error) {
    if (!closed.signal.aborted) throw error
  }
}

async function getStatus(req, res) {
  const { params, query } = parseReq(req, statusSchema)
  const name = params.provider
  if (!(await checkAccess(req, res, 'accountLinking', name))) return
  res.json(
    await getProviderStatus(userIdOf(req), name, { force: Boolean(query.force) })
  )
}

async function getSync(req, res) {
  if (!(await checkAccess(req, res, 'librarySync'))) return
  res.json(await getSyncOverview(userIdOf(req)))
}

async function saveSync(req, res) {
  const { params, body } = parseReq(req, syncedLibrariesSchema)
  if (!(await checkAccess(req, res, 'librarySync', params.provider))) return
  res
    .status(202)
    .json(
      await setSyncedLibraries(
        userIdOf(req),
        params.provider,
        body.libraries
      )
    )
}

async function startSync(req, res) {
  const { body } = parseReq(req, requestSyncSchema)
  if (!(await checkAccess(req, res, 'librarySync'))) return
  res.status(202).json(await requestSync(userIdOf(req), body))
}

export default {
  startLinking: handler(startLinking),
  finishLinking: handler(finishLinking),
  unlink: handler(unlink),
  getLibraries: handler(getLibraries),
  search: handler(search),
  getStatus: handler(getStatus),
  getSync: handler(getSync),
  saveSync: handler(saveSync),
  startSync: handler(startSync),
}
