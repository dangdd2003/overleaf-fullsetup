import SessionManager from '../../../../app/src/Features/Authentication/SessionManager.mjs'
import AuthorizationManager from '../../../../app/src/Features/Authorization/AuthorizationManager.mjs'
import PrivilegeLevels from '../../../../app/src/Features/Authorization/PrivilegeLevels.mjs'
import ProjectGetter from '../../../../app/src/Features/Project/ProjectGetter.mjs'
import ProjectHelper from '../../../../app/src/Features/Project/ProjectHelper.mjs'
import TokenAccessHandler from '../../../../app/src/Features/TokenAccess/TokenAccessHandler.mjs'
import {
  parseReq,
  z,
  zz,
} from '../../../../app/src/infrastructure/Validation.mjs'
import { findProblems } from './Problems.mjs'
import { apply, preview, RenameError } from './Rename.mjs'
import { findTarget } from './TargetLookup.mjs'
import { findUsages } from './Usages.mjs'

const params = z.object({ Project_id: zz.objectId() })
const name = z.string().min(1).max(200)
const anyType = z.enum(['label', 'citation', 'macro'])
const context = {
  // The document that is open, whose own files are looked at first
  doc_id: zz.objectId().optional(),
  // The file that a Typst document imports the name from, as it is written
  module: z.string().max(1000).optional(),
}
const renameBody = {
  type: anyType,
  from: name,
  to: name,
  ...context,
}

const namedSchema = z.object({
  params,
  query: z.object({ type: anyType, name, ...context }),
})

const problemsSchema = z.object({
  params: z.object({ Project_id: zz.objectId(), doc_id: zz.objectId() }),
})

const previewSchema = z.object({ params, body: z.object(renameBody) })

const renameSchema = z.object({
  params,
  body: z.object({
    ...renameBody,
    files: z
      .array(z.object({ docId: zz.objectId(), version: z.number().int() }))
      .max(2000),
  }),
})

function sendRenameError(res, err) {
  if (!(err instanceof RenameError)) throw err
  res.status(err.status).json({ error: err.code, path: err.path })
}

async function getTarget(req, res) {
  const { params, query } = parseReq(req, namedSchema)
  const target = await findTarget(
    params.Project_id,
    query.type,
    query.name,
    query.doc_id,
    query.module
  )
  res.json({ target })
}

async function getUsages(req, res) {
  const { params, query } = parseReq(req, namedSchema)
  res.json(
    await findUsages(
      params.Project_id,
      query.type,
      query.name,
      query.doc_id,
      query.module
    )
  )
}

async function getProblems(req, res) {
  const { params } = parseReq(req, problemsSchema)
  res.json(await findProblems(params.Project_id, params.doc_id))
}

async function previewRename(req, res) {
  const { params, body } = parseReq(req, previewSchema)
  const { doc_id: docId, ...change } = body
  try {
    res.json(await preview(params.Project_id, { ...change, docId }))
  } catch (err) {
    sendRenameError(res, err)
  }
}

/** A reviewer's changes are always tracked. */
async function mustTrack(req, userId, projectId) {
  const [privilege, project] = await Promise.all([
    AuthorizationManager.promises.getPrivilegeLevelForProject(
      userId,
      projectId,
      TokenAccessHandler.getRequestToken(req, projectId)
    ),
    ProjectGetter.promises.getProject(projectId, { track_changes: 1 }),
  ])
  return (
    privilege === PrivilegeLevels.REVIEW ||
    ProjectHelper.isTrackChangesEnabledForUser(project.track_changes, userId)
  )
}

async function rename(req, res) {
  const { params, body } = parseReq(req, renameSchema)
  const { doc_id: docId, ...change } = body
  const userId = SessionManager.getLoggedInUserId(req.session)
  const trackChanges = await mustTrack(req, userId, params.Project_id)
  try {
    res.json(
      await apply(params.Project_id, userId, { ...change, docId, trackChanges })
    )
  } catch (err) {
    sendRenameError(res, err)
  }
}

export default { getTarget, getUsages, getProblems, previewRename, rename }
