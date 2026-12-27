import {
  CollaboratorError,
  documentNotFound,
  normalisePath,
} from '../../../collaboration/app/src/CollaboratorTools.mjs'
import CommentService from '../../../collaboration/app/src/CommentService.mjs'
import ReviewService from '../../../collaboration/app/src/ReviewService.mjs'
import DocumentUpdaterHandler from '../../../../app/src/Features/DocumentUpdater/DocumentUpdaterHandler.mjs'
import ProjectEntityHandler from '../../../../app/src/Features/Project/ProjectEntityHandler.mjs'
import McpErrors from './McpErrors.mjs'
import { contentHash } from './McpFilesController.mjs'
import { invalid, splitLines } from './McpRequestParams.mjs'

// Comments and tracked changes over MCP. The collaboration module's services
// do the work and check what the user may do, as they do for the AI chat.

const CODES = {
  disabled: McpErrors.CODES.FORBIDDEN,
  forbidden: McpErrors.CODES.FORBIDDEN,
  notFound: McpErrors.CODES.NOT_FOUND,
  invalid: McpErrors.CODES.VALIDATION,
  conflict: McpErrors.CODES.CONFLICT,
}

/** Answers a service's refusal with its message and hint. */
function withRefusals(handler) {
  return async (req, res) => {
    try {
      await handler(req, res)
    } catch (err) {
      if (!(err instanceof CollaboratorError)) throw err
      McpErrors.send(res, CODES[err.code], err.message, { hint: err.hint })
    }
  }
}

const scopeOf = req => ({
  projectId: req.params.projectId,
  userId: req.mcpUserId,
})

const isMissing = value => typeof value !== 'string' || value === ''

function badPathFilter(req) {
  return req.query.path !== undefined && isMissing(req.query.path)
}

async function listComments(req, res) {
  if (badPathFilter(req)) return invalid(res, 'path must be a non-empty string')
  const comments = await CommentService.listComments({
    ...scopeOf(req),
    path: req.query.path,
    includeResolved: req.query.includeResolved === 'true',
  })
  res.json({ comments })
}

async function addComment(req, res) {
  const { path, startLine, endLine, oldString, comment } = req.body || {}
  if (isMissing(path) || isMissing(oldString) || isMissing(comment)) {
    return invalid(res, 'path, oldString and comment are required')
  }
  res.json(
    await CommentService.addComment({
      ...scopeOf(req),
      path,
      startLine,
      endLine,
      oldText: oldString,
      comment,
    })
  )
}

async function replyToComment(req, res) {
  const { comment } = req.body || {}
  if (isMissing(comment)) return invalid(res, 'comment is required')
  res.json(
    await CommentService.replyToComment({
      ...scopeOf(req),
      threadId: req.params.threadId,
      comment,
    })
  )
}

async function resolveComment(req, res) {
  const { reopen = false } = req.body || {}
  if (typeof reopen !== 'boolean') {
    return invalid(res, 'reopen must be true or false')
  }
  res.json(
    await CommentService.resolveComment({
      ...scopeOf(req),
      threadId: req.params.threadId,
      reopen,
    })
  )
}

async function listReviews(req, res) {
  if (badPathFilter(req)) return invalid(res, 'path must be a non-empty string')
  const reviews = await ReviewService.listReviews({
    ...scopeOf(req),
    path: req.query.path,
  })
  res.json({ reviews })
}

/** Saves a document's new text as tracked changes, if it still reads as it did. */
async function addReview(req, res) {
  const { path, content, expectedHash } = req.body || {}
  if (isMissing(path) || typeof content !== 'string' || isMissing(expectedHash)) {
    return invalid(res, 'path, content and expectedHash are required')
  }
  const scope = scopeOf(req)
  const target = normalisePath(path)
  const { docs } = await ProjectEntityHandler.promises.getAllEntities(
    scope.projectId
  )
  const entity = docs.find(({ path: docPath }) => docPath === target)
  if (!entity) throw documentNotFound(target)
  const docId = String(entity.doc._id)
  const { lines, version } = await DocumentUpdaterHandler.promises.getDocument(
    scope.projectId,
    docId,
    -1
  )
  if (contentHash(lines) !== expectedHash) {
    return McpErrors.send(
      res,
      McpErrors.CODES.CONFLICT,
      `${target} changed since it was read; nothing was written`,
      { hint: 'Read the document again, then retry.' }
    )
  }
  await ReviewService.addReview({
    ...scope,
    docId,
    lines: splitLines(content),
    version,
    source: 'mcp',
  })
  res.json({ path: target, docId })
}

export default {
  listComments: withRefusals(listComments),
  addComment: withRefusals(addComment),
  replyToComment: withRefusals(replyToComment),
  resolveComment: withRefusals(resolveComment),
  listReviews: withRefusals(listReviews),
  addReview: withRefusals(addReview),
}
