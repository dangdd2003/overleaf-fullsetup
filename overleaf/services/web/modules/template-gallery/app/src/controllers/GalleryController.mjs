import Path from 'node:path'
import Settings from '@overleaf/settings'
import SessionManager from '../../../../../app/src/Features/Authentication/SessionManager.mjs'
import AuthorizationManager from '../../../../../app/src/Features/Authorization/AuthorizationManager.mjs'
import mongodb from 'mongodb-legacy'
import GalleryReadService from '../services/GalleryReadService.mjs'
import BlobStore from '../storage/BlobStore.mjs'
import TemplateFiles from '../publish/TemplateFiles.mjs'
import { LICENSES } from '../publish/Licenses.mjs'
import TemplateSourceAcquisitionService from '../services/TemplateSourceAcquisitionService.mjs'
import {
  isValidToken,
  scopeBase,
  scopeForFamily,
  itemHref,
  itemPdfHref,
  itemOpenHref,
  thumbHref,
  previewHref,
  taggedHref,
} from '../util/GalleryUrls.mjs'
import { buildPagination } from '../util/Pagination.mjs'
import {
  scopeCopy,
  categoryTiles,
  categoryTitleKey,
  filterLinks,
  LISTING_DESCRIPTION_KEY,
} from '../util/GalleryCopy.mjs'
import { isTransientError } from '../transport/RateGate.mjs'
import { logError } from '../observability/Log.mjs'

const { ObjectId } = mongodb

const VIEWS_DIR = Path.resolve(import.meta.dirname, '../../views')

const PAGE_PARAM_REGEX = /^[1-9]\d{0,6}$/
const SEARCH_QUERY_MAX = 100
const META_DESCRIPTION_MAX = 155

// Private: a CDN must not hand these files to visitors who are not logged in
const MEDIA_CACHE_CONTROL = 'private, max-age=86400'
const FALLBACK_MEDIA_CACHE_CONTROL = 'private, max-age=3600'
const DATA_URI_REGEX =
  /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/i

function view(name) {
  return Path.join(VIEWS_DIR, name)
}

async function isSiteAdmin(req) {
  const userId = SessionManager.getLoggedInUserId(req.session)
  if (!userId) return false
  try {
    return Boolean(await AuthorizationManager.promises.isUserSiteAdmin(userId))
  } catch {
    return false
  }
}

// The signed-in user as an ObjectId, which owns the templates they published
function viewerIdOf(req) {
  const userId = SessionManager.getLoggedInUserId(req.session)
  return userId && ObjectId.isValid(String(userId))
    ? new ObjectId(String(userId))
    : null
}

// The item as its visitor may see it. The admin check is a user lookup and only
// matters for an item that is not public, so it is made when nothing was found.
async function findVisible(req, find) {
  const { token } = req.params
  const viewerId = viewerIdOf(req)
  const item = await find(token, { viewerId })
  if (item || !(await isSiteAdmin(req))) return { item, isAdmin: false }
  return {
    item: await find(token, { viewerId, includeUnpublished: true }),
    isAdmin: true,
  }
}

function isLocal(item) {
  return item?.origin === 'local'
}

// Whether servePdf can return the PDF, judged from the item alone: a local
// template always has its PDF, a mirrored one has a stored blob or is fetched
// on demand (also in manual sync mode), unless the fetch is known to fail or
// is backing off.
function canServePdf(item) {
  if (isLocal(item) || item.media?.pdfSha) return true
  if (!item.objectID && !item.mirror?.pdfHref) return false
  if (item.mirror?.removedAt || item.mirror?.pdfAt) return false
  const nextAttemptAt = item.mirror?.pdfNextAttemptAt
  return !(nextAttemptAt && new Date(nextAttemptAt) > new Date())
}

function localLicenseLabel(req, item) {
  const label = LICENSES[item.license]
  if (label) return label
  return req.i18n?.translate
    ? req.i18n.translate('template_gallery_license_other')
    : null
}

function canonicalUrl(path) {
  const origin = String(Settings.siteUrl || '').replace(/\/+$/, '')
  return `${origin}${path}`
}

// Page number from a /page/:page segment; null when it is not a positive
// integer, so the route falls through to the 404 handler.
function parsePageParam(raw) {
  if (raw === undefined) return 1
  const value = String(raw)
  return PAGE_PARAM_REGEX.test(value) ? Number(value) : null
}

function searchState(req) {
  const q = typeof req.query?.q === 'string' ? req.query.q.trim() : ''
  const page = typeof req.query?.page === 'string' ? req.query.page : ''
  return {
    query: q.slice(0, SEARCH_QUERY_MAX),
    page: PAGE_PARAM_REGEX.test(page) ? page : '',
  }
}

function tagTitle(req, { name, title }) {
  const key = categoryTitleKey(name)
  return (key && req.i18n?.translate(key)) || title || name
}

function toCard(item, badge = null) {
  return {
    token: item.token,
    title: item.title || '',
    author: item.author || '',
    description: item.description || '',
    href: itemHref(item),
    thumbUrl: thumbHref(item),
    badge,
  }
}

function truncate(text, max) {
  const value = String(text || '')
    .replace(/\s+/g, ' ')
    .trim()
  return value.length > max ? `${value.slice(0, max)}...` : value
}

function renderError(res, status, { titleKey, messageKey }) {
  return res.status(status).render(view('error'), {
    statusCode: status,
    titleKey,
    messageKey,
  })
}

function failPage(req, res, err, event) {
  logError(event, err, { path: req.path })
  if (res.headersSent) return
  return renderError(res, 500, {
    titleKey: 'generic_something_went_wrong',
    messageKey: 'something_went_wrong_server',
  })
}

// ---------------------------------------------------------------------------
// Listing pages: /latex/templates, /latex/examples, /articles, /gallery
// ---------------------------------------------------------------------------

async function renderListing(req, res, { scope, page, recentOnly }) {
  const recentBase = `${scopeBase(scope)}/recent`
  const isRoot = !recentOnly
  const [listing, featured] = await Promise.all([
    GalleryReadService.listPage({ scope, page }),
    isRoot && scopeCopy(scope).hasFeatured
      ? GalleryReadService.listFeatured(scope)
      : [],
  ])

  const path = isRoot
    ? scopeBase(scope)
    : page > 1
      ? `${recentBase}/page/${page}`
      : recentBase

  res.render(view('listing'), {
    scope,
    copy: scopeCopy(scope),
    filters: filterLinks(scope),
    canonicalURL: canonicalUrl(path),
    isRoot,
    categories: isRoot ? categoryTiles(scope) : [],
    recent: listing.items.map(item => toCard(item)),
    pagination: buildPagination({
      current: listing.page,
      total: listing.totalPages,
      basePath: recentBase,
    }),
    featured: featured.map(item =>
      toCard(item, item.official === true ? 'official' : null)
    ),
    search: searchState(req),
  })
}

export function renderScopeRoot(scope) {
  return async function renderScopeRootHandler(req, res) {
    try {
      await renderListing(req, res, { scope, page: 1, recentOnly: false })
    } catch (err) {
      failPage(req, res, err, 'tg.listing.render_failed')
    }
  }
}

export function renderRecent(scope) {
  return async function renderRecentHandler(req, res, next) {
    const page = parsePageParam(req.params?.page)
    if (page === null) return next()
    if (req.params?.page !== undefined && page === 1) {
      return res.redirect(301, `${scopeBase(scope)}/recent`)
    }
    try {
      await renderListing(req, res, { scope, page, recentOnly: true })
    } catch (err) {
      failPage(req, res, err, 'tg.recent.render_failed')
    }
  }
}

// ---------------------------------------------------------------------------
// Tag pages: /<scope base>/tagged/:name[/page/:page]
// ---------------------------------------------------------------------------

export function renderTagged(scope) {
  return async function renderTaggedHandler(req, res, next) {
    const tagName = GalleryReadService.normalizeTagName(req.params?.name)
    const page = parsePageParam(req.params?.page)
    if (!tagName || page === null) return next()

    try {
      const listing = await GalleryReadService.listPage({
        scope,
        tagName,
        page,
      })
      const tag = await GalleryReadService.getTagView({
        scope,
        tagName,
        page,
        count: listing.total,
      })
      const basePath = taggedHref(scope, tagName)
      const path =
        req.params?.page !== undefined ? `${basePath}/page/${page}` : basePath

      res.render(view('tagged'), {
        scope,
        copy: scopeCopy(scope),
        filters: filterLinks(scope, tagName),
        canonicalURL: canonicalUrl(path),
        backHref: scopeBase(scope),
        tag: {
          ...tag,
          title: tagTitle(req, tag),
          related: tag.related.map(related => ({
            name: related.name,
            title: tagTitle(req, related),
            href: taggedHref(scope, related.name),
          })),
        },
        topPicks: tag.topPicks.map(item => toCard(item, 'top-pick')),
        recent: listing.items.map(item => toCard(item)),
        pagination: buildPagination({
          current: listing.page,
          total: listing.totalPages,
          basePath,
        }),
      })
    } catch (err) {
      failPage(req, res, err, 'tg.tagged.render_failed')
    }
  }
}

// ---------------------------------------------------------------------------
// Detail page: /<family base>/:slug/:token
// ---------------------------------------------------------------------------

function formatRelativeTime(date, locale) {
  const diffSeconds = Math.round((date.getTime() - Date.now()) / 1000)
  const units = [
    ['year', 31536000],
    ['month', 2592000],
    ['day', 86400],
    ['hour', 3600],
    ['minute', 60],
    ['second', 1],
  ]
  let rtf
  try {
    rtf = new Intl.RelativeTimeFormat(locale || 'en', { numeric: 'auto' })
  } catch {
    rtf = new Intl.RelativeTimeFormat('en', { numeric: 'auto' })
  }
  for (const [unit, secondsInUnit] of units) {
    if (Math.abs(diffSeconds) >= secondsInUnit || unit === 'second') {
      return rtf.format(Math.round(diffSeconds / secondsInUnit), unit)
    }
  }
  return rtf.format(0, 'second')
}

function lastUpdated(value, locale) {
  if (!value) return null
  const date = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(date.getTime())) return null
  return {
    epoch: Math.floor(date.getTime() / 1000),
    relative: formatRelativeTime(date, locale),
  }
}

export async function renderDetail(req, res, next) {
  const token = req.params?.token
  if (!isValidToken(token)) return next()

  try {
    const { item, isAdmin } = await findVisible(
      req,
      GalleryReadService.getItemByToken
    )
    if (!item) return next()
    const local = isLocal(item)
    const notPublic = item.state !== 'published'

    const scope = scopeForFamily(item.family)
    const href = itemHref(item)
    const description = truncate(item.description, META_DESCRIPTION_MAX)

    res.render(view('detail'), {
      scope,
      copy: scopeCopy(scope),
      canonicalURL: canonicalUrl(href),
      metaDescription: description,
      backHref: scopeBase(scope),
      adminPreviewState:
        isAdmin && notPublic && !local ? String(item.state || '') : null,
      // A published template that is not listed, shown to its owner or an admin
      privateStateKey:
        local && notPublic ? `template_gallery_state_${item.state}` : null,
      item: {
        token: item.token,
        title: item.title || '',
        author: item.author || '',
        official: item.official === true,
        licenseLabel: local
          ? localLicenseLabel(req, item)
          : item.licenseLabel || null,
        abstractHtml: item.abstractHtml || null,
        description: item.description || '',
        mainText: typeof item.mainText === 'string' ? item.mainText : null,
        lastUpdated: lastUpdated(
          item.lastUpdatedAt || item.updatedAt || item.createdAt,
          req.language || req.locale || req.lng
        ),
        tags: (item.tags || [])
          .filter(tag => tag?.name)
          .map(tag => ({
            name: tag.name,
            title: tagTitle(req, tag),
            href: taggedHref('gallery', tag.name),
          })),
        openHref:
          local || (await TemplateSourceAcquisitionService.canOpen(item))
            ? itemOpenHref(item)
            : null,
        pdfHref: canServePdf(item) ? itemPdfHref(item) : null,
        previewUrl: previewHref(item),
      },
    })
  } catch (err) {
    failPage(req, res, err, 'tg.detail.render_failed')
  }
}

// ---------------------------------------------------------------------------
// Media: thumbnails, detail previews and PDFs mirrored into the BlobStore
// ---------------------------------------------------------------------------

async function lookupMediaItem(req) {
  const token = req.params?.token
  if (!isValidToken(token)) return null
  return (await findVisible(req, GalleryReadService.getMediaItem)).item
}

// Media of a published template, streamed from filestore. Images are the
// PDF's first page, which filestore converts (and caches) on request.
async function streamLocalFile(req, res, item, { format, style, mime, extraHeaders = {} }) {
  const etag = `"${item._id}-${item.version}-${style || format}"`
  res.setHeader('X-Content-Type-Options', 'nosniff')
  // A moderator can withdraw a public file at any time. Recheck visibility before a 304.
  res.setHeader('Cache-Control', 'private, no-cache')
  res.setHeader('ETag', etag)
  for (const [name, value] of Object.entries(extraHeaders)) {
    res.setHeader(name, value)
  }
  if (req.headers?.['if-none-match'] === etag) {
    return res.status(304).end()
  }
  let file
  try {
    file = await TemplateFiles.getStream(item._id, item.version, format, { style })
  } catch (err) {
    logError('tg.media.local_failed', err, { token: item.token, format, style })
    return res.sendStatus(404)
  }
  res.setHeader('Content-Type', mime || file.contentType || 'application/octet-stream')
  file.stream.on('error', err => {
    logError('tg.media.stream_failed', err, { token: item.token })
    if (!res.headersSent) res.status(404).end()
    else res.destroy(err)
  })
  res.on('close', () => file.stream.destroy?.())
  file.stream.pipe(res)
}

// The blob, or null when there is none. With S3 it is opened here, because a check
// before that costs a second call to another region. A browser that already has
// the blob gets a 304, which needs no call at all: a blob never changes.
async function existingBlob(req, sha) {
  if (!sha) return null
  if (BlobStore.isRemote()) {
    if (req.headers?.['if-none-match'] === `"${sha}"`) return { sha }
    const remoteStream = await BlobStore.openRemote(sha)
    return remoteStream && { sha, remoteStream }
  }
  return (await BlobStore.exists(sha)) ? { sha } : null
}

function streamBlob(req, res, { sha, remoteStream, mime, cacheControl, extraHeaders = {} }) {
  if (remoteStream && res.destroyed) {
    // The client left while S3 was answering
    remoteStream.destroy()
    return
  }
  const etag = `"${sha}"`
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('Cache-Control', cacheControl)
  res.setHeader('ETag', etag)
  for (const [name, value] of Object.entries(extraHeaders)) {
    res.setHeader(name, value)
  }
  if (req.headers?.['if-none-match'] === etag) {
    return res.status(304).end()
  }
  res.setHeader('Content-Type', mime)
  const stream = remoteStream || BlobStore.getStream(sha)
  stream.on('error', err => {
    logError('tg.media.stream_failed', err, { sha })
    if (!res.headersSent) {
      // A lost connection to S3 says nothing about the blob
      if (remoteStream) res.setHeader('Cache-Control', 'no-store')
      res.status(404).end()
    } else {
      res.destroy(err)
    }
  })
  // A client that disconnects mid-transfer leaves the file descriptor open otherwise
  res.on('close', () => stream.destroy())
  stream.pipe(res)
}

function sendDataUri(res, dataUri) {
  const match = DATA_URI_REGEX.exec(String(dataUri || '').replace(/\s+/g, ''))
  if (!match) return false
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('Cache-Control', FALLBACK_MEDIA_CACHE_CONTROL)
  res.setHeader('Content-Type', match[1].toLowerCase())
  res.status(200).send(Buffer.from(match[2], 'base64'))
  return true
}

// The listing thumbnail and the detail preview are the same published JPEG on
// overleaf.com, so each one can stand in for the other.
function serveImage(kind) {
  const [primary, secondary] =
    kind === 'thumb' ? ['thumb', 'preview'] : ['preview', 'thumb']

  return async function serveImageHandler(req, res) {
    try {
      const item = await lookupMediaItem(req)
      if (!item) return res.sendStatus(404)
      if (isLocal(item)) {
        // filestore renders the page as PNG
        return streamLocalFile(req, res, item, {
          format: 'pdf',
          style: kind === 'thumb' ? 'thumbnail' : 'preview',
          mime: 'image/png',
        })
      }
      const media = item.media || {}

      for (const k of [primary, secondary]) {
        const blob = await existingBlob(req, media[`${k}Sha`])
        if (blob) {
          return streamBlob(req, res, {
            ...blob,
            mime: media[`${k}Mime`] || 'image/jpeg',
            cacheControl: MEDIA_CACHE_CONTROL,
          })
        }
      }

      const mirrored = await GalleryReadService.ensureMedia(item, primary)
      const blob = await existingBlob(req, mirrored?.sha)
      if (blob) {
        return streamBlob(req, res, {
          ...blob,
          mime: mirrored.mime || 'image/jpeg',
          cacheControl: MEDIA_CACHE_CONTROL,
        })
      }

      if (kind === 'thumb' && sendDataUri(res, item.thumbDataUri)) return
      return res.sendStatus(404)
    } catch (err) {
      if (isTransientError(err)) {
        if (!res.headersSent) return res.sendStatus(404)
      }
      logError('tg.media.failed', err, { kind, token: req.params?.token })
      if (!res.headersSent) res.sendStatus(500)
    }
  }
}

export const serveThumbnail = serveImage('thumb')
export const servePreview = serveImage('preview')

export async function servePdf(req, res, next) {
  // Express matches paths case-insensitively; only the lower-case .pdf
  // suffix is a PDF route (".PDF" is a 404, not an error page).
  if (!req.path.endsWith('.pdf') || !isValidToken(req.params?.token)) {
    return next()
  }
  try {
    const item = await lookupMediaItem(req)
    if (!item) return next()
    if (isLocal(item)) {
      return streamLocalFile(req, res, item, {
        format: 'pdf',
        mime: 'application/pdf',
        extraHeaders: {
          'Content-Disposition': `inline; filename="${item.token}.pdf"`,
        },
      })
    }

    let blob = await existingBlob(req, item.media?.pdfSha)
    if (!blob) {
      const mirrored = await GalleryReadService.ensurePdf(item)
      blob = await existingBlob(req, mirrored?.sha)
    }
    if (!blob) return next()

    return streamBlob(req, res, {
      ...blob,
      mime: 'application/pdf',
      cacheControl: MEDIA_CACHE_CONTROL,
      extraHeaders: {
        'Content-Disposition': `inline; filename="${item.token}.pdf"`,
      },
    })
  } catch (err) {
    if (isTransientError(err)) {
      return next()
    }
    logError('tg.pdf.failed', err, { token: req.params?.token })
    if (!res.headersSent) res.sendStatus(500)
  }
}

// ---------------------------------------------------------------------------
// Legacy /templates URLs of the previous module version
// ---------------------------------------------------------------------------

export function redirectLegacyGallery(req, res) {
  const { query } = searchState(req)
  const target = query
    ? `${scopeBase('templates')}?q=${encodeURIComponent(query)}`
    : scopeBase('templates')
  res.redirect(301, target)
}

export function redirectLegacyItem(suffix = '') {
  return async function redirectLegacyItemHandler(req, res, next) {
    try {
      const item = await GalleryReadService.findLegacyItemBySlug(
        req.params?.slug
      )
      if (!item) return next()
      const targets = {
        '': itemHref(item),
        thumbnail: thumbHref(item),
        pdf: itemPdfHref(item),
      }
      res.redirect(301, targets[suffix] ?? itemHref(item))
    } catch (err) {
      next(err)
    }
  }
}

const GalleryController = {
  renderScopeRoot,
  renderRecent,
  renderTagged,
  renderDetail,
  serveThumbnail,
  servePreview,
  servePdf,
  redirectLegacyGallery,
  redirectLegacyItem,
}

export default GalleryController
