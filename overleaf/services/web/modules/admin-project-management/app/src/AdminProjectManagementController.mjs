import Path from 'node:path'
import { fileURLToPath } from 'node:url'
import logger from '@overleaf/logger'
import Settings from '@overleaf/settings'
import { db, ObjectId } from '../../../../app/src/infrastructure/mongodb.mjs'
import ProjectGetter from '../../../../app/src/Features/Project/ProjectGetter.mjs'
import UserGetter from '../../../../app/src/Features/User/UserGetter.mjs'
import CollaboratorsGetter from '../../../../app/src/Features/Collaborators/CollaboratorsGetter.mjs'
import OwnershipTransferHandler from '../../../../app/src/Features/Collaborators/OwnershipTransferHandler.mjs'
import SessionManager from '../../../../app/src/Features/Authentication/SessionManager.mjs'
import EditorController from '../../../../app/src/Features/Editor/EditorController.mjs'
import DocstoreManager from '../../../../app/src/Features/Docstore/DocstoreManager.mjs'
import { Project } from '../../../../app/src/models/Project.mjs'
import { ProjectAuditLogEntry } from '../../../../app/src/models/ProjectAuditLogEntry.mjs'
import _ from 'lodash'

const __dirname = Path.dirname(fileURLToPath(import.meta.url))

// The only ids this module puts into redirect paths: 24 hex characters.
// ObjectId.isValid also accepts any 12-character string, which can carry ? or #.
const OBJECT_ID_RE = /^[0-9a-f]{24}$/i

// Accepts either a bare project id or a pasted project URL
// (e.g. https://example.com/project/<id>) and pulls the id out of it.
function extractProjectId(input) {
  if (!input) return null
  const match = String(input).trim().match(/[0-9a-f]{24}/i)
  return match ? match[0] : null
}

const PROJECTS_PER_PAGE = 50

async function emailsById(userIds) {
  const ids = [...new Set(userIds.filter(Boolean).map(String))]
  if (ids.length === 0) return new Map()
  const users = await UserGetter.promises.getUsers(ids, { email: 1 })
  return new Map(users.map(user => [user._id.toString(), user.email]))
}

// Owner, invited and link-sharing members, as the share modal lists them
async function loadMembers(projectId) {
  const members =
    await CollaboratorsGetter.promises.getMemberIdsWithPrivilegeLevels(
      projectId
    )
  const emails = await emailsById(members.map(member => member.id))
  return members.map(member => ({
    id: member.id.toString(),
    email: emails.get(member.id.toString()) ?? null,
    privilegeLevel: member.privilegeLevel,
    source: member.source,
    pending: Boolean(member.pendingEditor || member.pendingReviewer),
  }))
}

// A docstore failure leaves the tab empty with a notice, not the whole page
async function loadDeletedDocs(projectId) {
  try {
    const docs = await DocstoreManager.promises.getAllDeletedDocs(projectId)
    return docs
      .map(doc => ({ name: doc.name, deletedAt: doc.deletedAt }))
      .sort((a, b) => new Date(b.deletedAt) - new Date(a.deletedAt))
  } catch (err) {
    logger.warn({ err, projectId }, 'admin could not load deleted docs')
    return null
  }
}

// Who did it, as the user audit trail shows them: name and email, or the
// deleted account's while it is kept
async function loadInitiators(initiatorIds) {
  const ids = [...new Set(initiatorIds.filter(Boolean).map(String))]
  const byId = new Map()
  if (ids.length === 0) return byId
  const users = await UserGetter.promises.getUsers(ids, {
    email: 1,
    first_name: 1,
    last_name: 1,
  })
  const nameOf = user =>
    [user?.first_name, user?.last_name].filter(Boolean).join(' ')
  for (const user of users) {
    byId.set(user._id.toString(), { name: nameOf(user), email: user.email })
  }
  const missing = ids.filter(id => !byId.has(id))
  if (missing.length) {
    const deleted = await db.deletedUsers
      .find(
        {
          'deleterData.deletedUserId': {
            $in: missing.map(id => new ObjectId(id)),
          },
        },
        {
          projection: {
            'deleterData.deletedUserId': 1,
            'user.email': 1,
            'user.first_name': 1,
            'user.last_name': 1,
          },
        }
      )
      .toArray()
    for (const doc of deleted) {
      byId.set(doc.deleterData.deletedUserId.toString(), {
        name: nameOf(doc.user),
        email: doc.user?.email,
        deleted: true,
      })
    }
  }
  return byId
}

// A comma-separated list of action codes from the page, kept to code shapes
function parseOperationList(value) {
  if (typeof value !== 'string') return []
  return value
    .split(',')
    .filter(code => /^[a-z0-9][a-z0-9-]{0,99}$/.test(code))
    .slice(0, 200)
}

const queryText = value =>
  typeof value === 'string' ? value.trim().slice(0, 100) : ''

export const AdminProjectManagementController = {
  // The lookup form, above every project on the site, newest activity first
  async renderLookupPage(req, res, next) {
    try {
      const search = String(req.query.search || '').trim()
      const page = Math.max(1, parseInt(req.query.page, 10) || 1)
      const filter = search
        ? { name: new RegExp(_.escapeRegExp(search), 'i') }
        : {}
      const [projects, total] = await Promise.all([
        Project.find(filter, {
          name: 1,
          owner_ref: 1,
          lastUpdated: 1,
          archived: 1,
          trashed: 1,
        })
          .sort({ lastUpdated: -1, _id: -1 })
          .skip((page - 1) * PROJECTS_PER_PAGE)
          .limit(PROJECTS_PER_PAGE)
          .lean()
          .exec(),
        Project.countDocuments(filter).exec(),
      ])
      const owners = await emailsById(projects.map(p => p.owner_ref))
      res.render(Path.resolve(__dirname, '../views/project_lookup'), {
        error: req.query.error || null,
        search,
        page,
        pageCount: Math.max(1, Math.ceil(total / PROJECTS_PER_PAGE)),
        total,
        projects: projects.map(project => ({
          id: project._id.toString(),
          name: project.name,
          ownerEmail: owners.get(String(project.owner_ref)) ?? null,
          lastUpdated: project.lastUpdated,
          // archived and trashed are per user: set for anyone counts here
          archived: Boolean(project.archived?.length),
          trashed: Boolean(project.trashed?.length),
        })),
      })
    } catch (err) {
      return next(err)
    }
  },

  resolveLookup(req, res) {
    const projectId = extractProjectId(req.query.query)
    if (!projectId) {
      return res.redirect('/admin/project?error=not_found')
    }
    res.redirect(`/admin/project/${projectId}`)
  },

  async renderProjectDetail(req, res, next) {
    try {
      const { projectId } = req.params
      if (!OBJECT_ID_RE.test(projectId)) {
        return res.redirect('/admin/project?error=not_found')
      }

      const project = await ProjectGetter.promises.getProject(projectId, {
        name: 1,
        owner_ref: 1,
        lastUpdated: 1,
        imageName: 1,
      })
      if (!project) {
        return res.redirect('/admin/project?error=not_found')
      }

      const [owner, members, deletedDocs] = await Promise.all([
        UserGetter.promises.getUser(project.owner_ref, { email: 1 }),
        loadMembers(projectId),
        loadDeletedDocs(projectId),
      ])

      res.render(Path.resolve(__dirname, '../views/project_detail'), {
        project: {
          id: project._id.toString(),
          name: project.name,
          lastUpdated: project.lastUpdated,
          // the bare name the editor's TeX Live menu uses
          imageName: project.imageName
            ? Path.basename(project.imageName)
            : null,
        },
        imageNames: Settings.allowedImageNames || [],
        ownerEmail: owner
          ? owner.email
          : (req.i18n?.translate?.('admin_unknown_owner') ?? '(unknown)'),
        // members include the owner, so exclude them from the count
        collaboratorCount: Math.max(0, members.length - 1),
        members,
        deletedDocs,
        success: req.query.success || null,
        error: req.query.error || null,
      })
    } catch (err) {
      return next(err)
    }
  },

  // The project's audit log, in the user audit trail's shape: newest first,
  // paged, searched by action or IP, with counts for the action filter
  async getAuditLogs(req, res) {
    const { projectId } = req.params
    if (!OBJECT_ID_RE.test(projectId)) {
      return res.status(400).json({ error: 'invalid_project_id' })
    }
    try {
      const page = Math.max(1, parseInt(req.query.page, 10) || 1)
      const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 10))
      const operation = queryText(req.query.operation)
      const search = queryText(req.query.search)

      const scope = { projectId: new ObjectId(projectId) }
      if (search) {
        // "send invite" finds send-invite, as the user audit trail search does
        scope.$or = [
          { operation: new RegExp(_.escapeRegExp(search.replace(/\s+/g, '-')), 'i') },
          { ipAddress: new RegExp(_.escapeRegExp(search), 'i') },
        ]
        // actions whose translated label matched, sent by the page
        const labelMatches = parseOperationList(req.query.searchOperations)
        if (labelMatches.length) {
          scope.$or.push({ operation: { $in: labelMatches } })
        }
      }
      const match = operation ? { ...scope, operation } : scope

      const [entries, rows] = await Promise.all([
        ProjectAuditLogEntry.find(match, {
          operation: 1,
          initiatorId: 1,
          ipAddress: 1,
          timestamp: 1,
          info: 1,
        })
          .sort({ timestamp: -1, _id: -1 })
          .skip((page - 1) * limit)
          .limit(limit)
          .lean()
          .exec(),
        // the filter counts every action, under the search
        ProjectAuditLogEntry.aggregate([
          { $match: scope },
          { $group: { _id: '$operation', count: { $sum: 1 } } },
          { $sort: { count: -1, _id: 1 } },
        ]).exec(),
      ])
      const all = rows.reduce((sum, row) => sum + row.count, 0)
      const total = operation
        ? (rows.find(row => row._id === operation)?.count ?? 0)
        : all
      const initiators = await loadInitiators(entries.map(e => e.initiatorId))

      return res.json({
        auditLogs: entries.map(entry => ({
          ...entry,
          initiator: entry.initiatorId
            ? initiators.get(entry.initiatorId.toString()) || null
            : null,
        })),
        total,
        page,
        totalPages: Math.ceil(total / limit) || 1,
        counts: {
          all,
          operations: rows.map(row => ({ operation: row._id, count: row.count })),
        },
      })
    } catch (err) {
      logger.error({ err, projectId }, 'admin could not load project audit log')
      return res.status(500).json({ error: 'failed_to_get_audit_logs' })
    }
  },

  // Same change as the editor's TeX Live menu: open editors follow it
  async setTexLiveImage(req, res) {
    const { projectId } = req.params
    const imageName = String(req.body.imageName || '')

    if (!OBJECT_ID_RE.test(projectId)) {
      return res.redirect('/admin/project?error=not_found')
    }
    if (
      !(Settings.allowedImageNames || []).some(
        image => image.imageName === imageName
      )
    ) {
      return res.redirect(`/admin/project/${projectId}?error=tex_live_failed`)
    }

    try {
      const project = await ProjectGetter.promises.getProject(projectId, {
        _id: 1,
      })
      if (!project) {
        return res.redirect('/admin/project?error=not_found')
      }
      await EditorController.promises.setImageName(projectId, imageName)
      return res.redirect(`/admin/project/${projectId}?success=tex_live`)
    } catch (err) {
      logger.error({ err, projectId }, 'admin TeX Live version change failed')
      return res.redirect(`/admin/project/${projectId}?error=tex_live_failed`)
    }
  },

  async transferOwnership(req, res) {
    const { projectId } = req.params
    const newOwnerEmail = String(req.body.newOwnerEmail || '')
      .trim()
      .toLowerCase()

    if (!OBJECT_ID_RE.test(projectId)) {
      return res.redirect('/admin/project?error=not_found')
    }
    if (!newOwnerEmail) {
      return res.redirect(`/admin/project/${projectId}?error=missing_email`)
    }

    try {
      const newOwner = await UserGetter.promises.getUserByAnyEmail(
        newOwnerEmail,
        { _id: 1, holdingAccount: 1, suspended: 1 }
      )
      if (!newOwner) {
        return res.redirect(
          `/admin/project/${projectId}?error=user_not_found`
        )
      }
      if (newOwner.holdingAccount || newOwner.suspended) {
        return res.redirect(
          `/admin/project/${projectId}?error=invalid_target_user`
        )
      }

      const sessionUser = SessionManager.getSessionUser(req.session)

      await OwnershipTransferHandler.promises.transferOwnership(
        projectId,
        newOwner._id,
        {
          allowTransferToNonCollaborators: true,
          sessionUserId: sessionUser && sessionUser._id,
          ipAddress: req.ip,
        }
      )

      return res.redirect(`/admin/project/${projectId}?success=transferred`)
    } catch (err) {
      logger.error(
        { err, projectId },
        'admin project ownership transfer failed'
      )
      return res.redirect(`/admin/project/${projectId}?error=transfer_failed`)
    }
  },
}

export default AdminProjectManagementController
