// Publishing templates from projects, and the admin review of them.
//
// Editor (project owner or site admin):
//   GET    /gallery/api/projects/:projectId/template  publish mode + template
//   POST   /gallery/api/projects/:projectId/template  publish or submit
//   DELETE /gallery/api/projects/:projectId/template  withdraw
// Admin (under /admin/templates/api, site admins only):
//   GET    /submissions                              list (filter, owner, page)
//   POST   /submissions/:token/{approve,reject,unpublish}
//   DELETE /submissions/:token
//   GET    /submissions/:token/files/:version/:format (pdf or zip)
//   GET    /publish-settings, POST /publish-settings
import { expressify } from '@overleaf/promise-utils'
import SessionManager from '../../../../../app/src/Features/Authentication/SessionManager.mjs'
import AuthorizationManager from '../../../../../app/src/Features/Authorization/AuthorizationManager.mjs'
import PublishService, { ADMIN_FILTER_NAMES } from '../publish/PublishService.mjs'
import Lifecycle from '../Lifecycle.mjs'
import PublishSettings from '../publish/PublishSettings.mjs'
import { isValidToken } from '../util/GalleryUrls.mjs'
import { logError } from '../observability/Log.mjs'

const PAGE_SIZE_MAX = 100

function userIdOf(req) {
  return SessionManager.getLoggedInUserId(req.session)
}

async function isSiteAdmin(userId) {
  try {
    return Boolean(await AuthorizationManager.promises.isUserSiteAdmin(userId))
  } catch {
    return false
  }
}

// Coded errors become { error: code }; anything else is an internal error
function sendFailure(res, err, event) {
  if (err?.code && err?.status && err.status < 500) {
    return res.status(err.status).json({ error: err.code })
  }
  logError(event, err)
  return res.status(500).json({ error: 'internal_error' })
}

function positiveInt(value, fallback, max) {
  const n = Number.parseInt(String(value ?? ''), 10)
  if (!Number.isFinite(n) || n < 1) return fallback
  return Math.min(n, max)
}

// ---------------------------------------------------------------------------
// editor

async function getProjectTemplate(req, res) {
  const userId = userIdOf(req)
  try {
    const result = await PublishService.getForProject({
      projectId: req.params.projectId,
      userId,
      isAdmin: await isSiteAdmin(userId),
    })
    res.json(result)
  } catch (err) {
    sendFailure(res, err, 'tg.publish.get_failed')
  }
}

async function publishProjectTemplate(req, res) {
  const userId = userIdOf(req)
  if (!Lifecycle.getReadinessState().uploadIndexesOk) {
    return res.status(503).json({ error: 'gallery_unavailable' })
  }
  const body = req.body || {}
  try {
    const result = await PublishService.publishFromProject({
      projectId: req.params.projectId,
      userId,
      isAdmin: await isSiteAdmin(userId),
      fields: body,
      expectedVersion: body.expectedVersion,
    })
    res.json(result)
  } catch (err) {
    sendFailure(res, err, 'tg.publish.failed')
  }
}

async function withdrawProjectTemplate(req, res) {
  const userId = userIdOf(req)
  try {
    const result = await PublishService.withdrawForProject({
      expectedVersion: req.body?.expectedVersion,
      projectId: req.params.projectId,
      userId,
      isAdmin: await isSiteAdmin(userId),
    })
    res.json(result)
  } catch (err) {
    sendFailure(res, err, 'tg.publish.withdraw_failed')
  }
}

// ---------------------------------------------------------------------------
// admin

function tokenOf(req, res) {
  const token = String(req.params?.token || '')
  if (isValidToken(token)) return token
  res.status(404).json({ error: 'template_not_found' })
  return null
}

async function listSubmissions(req, res) {
  const filter = ADMIN_FILTER_NAMES.includes(req.query?.filter)
    ? req.query.filter
    : 'review'
  try {
    const [list, counts] = await Promise.all([
      PublishService.listForAdmin({
        filter,
        ownerId: typeof req.query?.owner === 'string' ? req.query.owner : null,
        page: positiveInt(req.query?.page, 1, 100_000),
        pageSize: positiveInt(req.query?.pageSize, 25, PAGE_SIZE_MAX),
      }),
      PublishService.countsForAdmin(),
    ])
    res.json({ ...list, filter, counts })
  } catch (err) {
    sendFailure(res, err, 'tg.publish.admin_list_failed')
  }
}

function reviewAction(action) {
  return async function reviewActionHandler(req, res) {
    const token = tokenOf(req, res)
    if (!token) return
    try {
      const adminId = userIdOf(req)
      const expectedVersion = req.body?.expectedVersion
      const item =
        action === 'reject'
          ? await PublishService.reject(token, adminId, expectedVersion, req.body?.reason)
          : await PublishService[action](token, adminId, expectedVersion)
      res.json({ item })
    } catch (err) {
      sendFailure(res, err, `tg.publish.admin_${action}_failed`)
    }
  }
}

async function deleteSubmission(req, res) {
  const token = tokenOf(req, res)
  if (!token) return
  try {
    await PublishService.removeByToken(token, req.body?.expectedVersion)
    res.sendStatus(204)
  } catch (err) {
    sendFailure(res, err, 'tg.publish.admin_delete_failed')
  }
}

async function getSubmissionFile(req, res) {
  const token = tokenOf(req, res)
  if (!token) return
  const format = req.params.format
  if (format !== 'pdf' && format !== 'zip') {
    return res.status(404).json({ error: 'template_not_found' })
  }
  try {
    const { stream } = await PublishService.adminFile(
      token,
      req.params.version,
      format
    )
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Cache-Control', 'private, no-cache')
    res.setHeader(
      'Content-Type',
      format === 'pdf' ? 'application/pdf' : 'application/zip'
    )
    res.setHeader(
      'Content-Disposition',
      `${format === 'pdf' ? 'inline' : 'attachment'}; filename="${token}-v${Number(req.params.version)}.${format}"`
    )
    stream.on('error', err => {
      logError('tg.publish.admin_file_stream_failed', err, { token })
      if (!res.headersSent) res.status(404).end()
      else res.destroy(err)
    })
    res.on('close', () => stream.destroy?.())
    stream.pipe(res)
  } catch (err) {
    if (err?.code) return sendFailure(res, err, 'tg.publish.admin_file_failed')
    // filestore has no such file
    res.status(404).json({ error: 'template_not_found' })
  }
}

async function getPublishSettings(req, res) {
  try {
    res.json(await PublishSettings.get())
  } catch (err) {
    sendFailure(res, err, 'tg.publish.settings_get_failed')
  }
}

async function savePublishSettings(req, res) {
  try {
    res.json(
      await PublishSettings.save({
        allowUserSubmissions: req.body?.allowUserSubmissions,
      })
    )
  } catch (err) {
    if (err?.code === 'invalid_allow_user_submissions') {
      return res.status(400).json({ error: err.code })
    }
    sendFailure(res, err, 'tg.publish.settings_save_failed')
  }
}

export default {
  getProjectTemplate: expressify(getProjectTemplate),
  publishProjectTemplate: expressify(publishProjectTemplate),
  withdrawProjectTemplate: expressify(withdrawProjectTemplate),
  listSubmissions: expressify(listSubmissions),
  approveSubmission: expressify(reviewAction('approve')),
  rejectSubmission: expressify(reviewAction('reject')),
  unpublishSubmission: expressify(reviewAction('unpublish')),
  deleteSubmission: expressify(deleteSubmission),
  getSubmissionFile: expressify(getSubmissionFile),
  getPublishSettings: expressify(getPublishSettings),
  savePublishSettings: expressify(savePublishSettings),
}
