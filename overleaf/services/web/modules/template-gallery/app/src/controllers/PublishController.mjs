// Publishing templates from projects, and the admin review of them.
//
// Editor (project owner or site admin):
//   GET    /gallery/api/projects/:projectId/template  publish mode + template
//   POST   /gallery/api/projects/:projectId/template  publish or submit
//   DELETE /gallery/api/projects/:projectId/template  withdraw
// Template management page (/user/templates, the signed-in user's templates):
//   GET    /user/templates/api/templates             list, publish mode, storage
//   POST   /user/templates/api/uploads               upload a ZIP as a template
//   POST   /user/templates/api/templates/:token/publication  publish an upload
//   DELETE /user/templates/api/templates/:token/publication  unpublish
//   DELETE /user/templates/api/templates/:token      delete an upload
//   GET    /user/templates/api/templates/:token/files/:version/:format
// Admin (under /admin/templates/api, site admins only):
//   GET    /submissions                              list (filter, owner, page)
//   POST   /submissions/:token/{approve,reject,unpublish}
//   DELETE /submissions/:token
//   GET    /submissions/:token/files/:version/:format (pdf or zip)
//   GET    /publish-settings, POST /publish-settings
import fs from 'node:fs'
import Path from 'node:path'
import { expressify } from '@overleaf/promise-utils'
import SessionManager from '../../../../../app/src/Features/Authentication/SessionManager.mjs'
import AuthorizationManager from '../../../../../app/src/Features/Authorization/AuthorizationManager.mjs'
import PublishService, { ADMIN_FILTER_NAMES } from '../publish/PublishService.mjs'
import TemplateStorage from '../publish/TemplateStorage.mjs'
import TemplateUploads from '../publish/TemplateUploads.mjs'
import UserGetter from '../../../../../app/src/Features/User/UserGetter.mjs'
import Lifecycle from '../Lifecycle.mjs'
import PublishSettings from '../publish/PublishSettings.mjs'
import { isValidToken } from '../util/GalleryUrls.mjs'
import { logError } from '../observability/Log.mjs'

const PAGE_SIZE_MAX = 100
const VIEWS_DIR = Path.resolve(import.meta.dirname, '../../views')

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
    // Some refusals come with a text in the user's language
    return res.status(err.status).json({
      error: err.code,
      ...(err.messageKey ? { message: res.req.i18n.translate(err.messageKey) } : {}),
    })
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
// template management page

function renderManagementPage(req, res) {
  res.render(Path.join(VIEWS_DIR, 'manage'))
}

async function listOwnTemplates(req, res) {
  const userId = userIdOf(req)
  try {
    const user = await UserGetter.promises.getUser(userId, {
      first_name: 1,
      last_name: 1,
    })
    const [mode, templates, storage] = await Promise.all([
      isSiteAdmin(userId).then(isAdmin =>
        PublishService.ownPublishMode({ userId, isAdmin })
      ),
      PublishService.listOwn(userId),
      TemplateStorage.getStorage(user._id),
    ])
    res.json({
      mode,
      templates,
      storage,
      userName: `${user.first_name || ''} ${user.last_name || ''}`.trim(),
    })
  } catch (err) {
    sendFailure(res, err, 'tg.publish.own_list_failed')
  }
}

async function uploadTemplate(req, res) {
  const userId = userIdOf(req)
  const path = req.file?.path
  try {
    if (!Lifecycle.getReadinessState().uploadIndexesOk) {
      return res.status(503).json({ error: 'gallery_unavailable' })
    }
    if (!path) return res.status(400).json({ error: 'invalid_zip' })
    const template = await TemplateUploads.createFromZip({
      userId,
      isAdmin: await isSiteAdmin(userId),
      name: Path.basename(req.file.originalname, '.zip'),
      path,
    })
    res.json({ template })
  } catch (err) {
    sendFailure(res, err, 'tg.publish.upload_failed')
  } finally {
    if (path) await fs.promises.rm(path, { force: true })
  }
}

// The user's own template named by the route, or a coded failure
function ownTemplateAction(event, action) {
  return async function ownTemplateActionHandler(req, res) {
    const token = tokenOf(req, res)
    if (!token) return
    try {
      const body = req.body || {}
      const result = await action({
        token,
        userId: userIdOf(req),
        expectedVersion: body.expectedVersion,
        body,
      })
      if (result) res.json(result)
      else res.sendStatus(204)
    } catch (err) {
      sendFailure(res, err, event)
    }
  }
}

const publishOwnUpload = ownTemplateAction(
  'tg.publish.own_publish_failed',
  async ({ body, ...own }) =>
    PublishService.publishUpload({
      ...own,
      isAdmin: await isSiteAdmin(own.userId),
      fields: body,
    })
)

const withdrawOwnTemplate = ownTemplateAction(
  'tg.publish.own_withdraw_failed',
  ({ body, ...own }) =>
    PublishService.withdrawOwn({ ...own, updateOnly: body.updateOnly === true })
)

const deleteOwnTemplate = ownTemplateAction(
  'tg.publish.own_delete_failed',
  ({ body, ...own }) => PublishService.removeOwn(own)
)

async function getOwnFile(req, res) {
  await sendTemplateFile(req, res, (token, version, format) =>
    PublishService.ownFile({ token, version, format, userId: userIdOf(req) })
  )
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
    // For one user's templates: how much of their storage is used
    const owner = PublishService.toObjectId(req.query?.owner)
    const storage = owner ? await TemplateStorage.getStorage(owner) : undefined
    res.json({ ...list, filter, counts, storage })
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
  await sendTemplateFile(req, res, PublishService.adminFile)
}

async function sendTemplateFile(req, res, read) {
  const token = tokenOf(req, res)
  if (!token) return
  const format = req.params.format
  if (format !== 'pdf' && format !== 'zip') {
    return res.status(404).json({ error: 'template_not_found' })
  }
  try {
    const { stream } = await read(token, req.params.version, format)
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
      logError('tg.publish.file_stream_failed', err, { token })
      if (!res.headersSent) res.status(404).end()
      else res.destroy(err)
    })
    res.on('close', () => stream.destroy?.())
    stream.pipe(res)
  } catch (err) {
    if (err?.code) return sendFailure(res, err, 'tg.publish.file_failed')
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
  renderManagementPage,
  listOwnTemplates: expressify(listOwnTemplates),
  uploadTemplate: expressify(uploadTemplate),
  publishOwnUpload: expressify(publishOwnUpload),
  withdrawOwnTemplate: expressify(withdrawOwnTemplate),
  deleteOwnTemplate: expressify(deleteOwnTemplate),
  getOwnFile: expressify(getOwnFile),
  listSubmissions: expressify(listSubmissions),
  approveSubmission: expressify(reviewAction('approve')),
  rejectSubmission: expressify(reviewAction('reject')),
  unpublishSubmission: expressify(reviewAction('unpublish')),
  deleteSubmission: expressify(deleteSubmission),
  getSubmissionFile: expressify(getSubmissionFile),
  getPublishSettings: expressify(getPublishSettings),
  savePublishSettings: expressify(savePublishSettings),
}
