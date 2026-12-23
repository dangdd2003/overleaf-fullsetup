import ReviewService, {
  ReviewError,
} from '../../../collaboration/app/src/ReviewService.mjs'
import { reviewToolsRefusal } from '../../../ai-assist/app/src/AiAssistPreference.mjs'
import McpErrors from './McpErrors.mjs'
import { invalid } from './McpRequestParams.mjs'

const STILL_ALLOWED_HINT =
  'Do not retry. Normal edits still work: use edit_file or edit_lines without suggest.'

/** How each ReviewError code is reported; no hint means the client's default. */
const REVIEW_ERRORS = {
  disabled: { code: McpErrors.CODES.FORBIDDEN, hint: STILL_ALLOWED_HINT },
  forbidden: { code: McpErrors.CODES.FORBIDDEN },
  notFound: {
    code: McpErrors.CODES.NOT_FOUND,
    hint: 'Call list_files to find the exact path.',
  },
  invalid: { code: McpErrors.CODES.VALIDATION },
  conflict: {
    code: McpErrors.CODES.CONFLICT,
    hint: 'Read the lines again, then retry with what they say now.',
  },
}

export function sendReviewError(res, err) {
  const { code, hint } = REVIEW_ERRORS[err.code]
  return McpErrors.send(res, code, err.message, { hint })
}

/**
 * Throws unless the user lets AI comment on and suggest changes to their
 * projects. Ordinary reads and edits never ask.
 */
export async function assertReviewTools(userId) {
  const refusal = await reviewToolsRefusal(userId)
  if (refusal) throw new ReviewError('disabled', refusal)
}

async function listComments(req, res) {
  await assertReviewTools(req.mcpUserId)
  const { path } = req.query
  if (path !== undefined && (typeof path !== 'string' || path === '')) {
    return invalid(res, 'path must be a non-empty string')
  }
  const comments = await ReviewService.listComments({
    projectId: req.params.projectId,
    userId: req.mcpUserId,
    path,
  })
  res.json({ comments })
}

async function addComment(req, res) {
  await assertReviewTools(req.mcpUserId)
  const { path, startLine, endLine, comment } = req.body || {}
  if (typeof path !== 'string' || path === '' || typeof comment !== 'string') {
    return invalid(res, 'path and comment are required')
  }
  const result = await ReviewService.addComment({
    projectId: req.params.projectId,
    userId: req.mcpUserId,
    path,
    startLine,
    endLine,
    comment,
  })
  res.json(result)
}

export default { listComments, addComment }
