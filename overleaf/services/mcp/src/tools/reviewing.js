import * as z from 'zod/v4'
import { CODES, OverleafApiError } from '../errors.js'
import { okResult, runTool, tokenFrom } from '../context.js'
import { clip, lines, ref } from '../format.js'
import { envelope, looseObject, projectId, READ_ONLY, WRITES } from '../schemas.js'
import { requireFilePath } from '../parsers/paths.js'
import { applyEdits, findExact } from '../parsers/textEdit.js'
import {
  changeSchema,
  editDocument,
  MAX_EDIT_STRING_LENGTH,
  renderChanges,
} from './files.js'

/** Longest comment Overleaf accepts from a tool, in characters. */
const MAX_COMMENT_LENGTH = 10_000
/** Text of one tracked change shown in a list. */
const MAX_LISTED_TEXT = 500

/** These write, but what they write can be removed in the editor's review panel. */
const REVIEW_WRITES = { ...WRITES, destructiveHint: false, idempotentHint: false }

const docPath = z
  .string()
  .min(1)
  .describe('Project path, e.g. /main.tex; the leading / is optional')

const threadId = z
  .string()
  .min(1)
  .describe('Id of the comment thread, from list_comments')

const commentText = z.string().min(1).max(MAX_COMMENT_LENGTH)

const line = z.number().int().min(1)

const threadFields = {
  threadId: z.string().describe('Id of the comment thread'),
  path: z.string().describe('Document the comment is on'),
  startLine: z.number().int().describe('First commented line, 1-based'),
  endLine: z.number().int().describe('Last commented line, inclusive'),
  text: z.string().describe('Commented text'),
}

const commentThread = looseObject({
  ...threadFields,
  messages: z
    .array(
      looseObject({
        author: z.string().describe('Who wrote the message'),
        content: z.string().describe('The message text'),
        time: z.string().describe('ISO time of the message'),
      })
    )
    .describe('Messages in the thread, oldest first'),
})

const trackedChange = looseObject({
  path: z.string().describe('Document the change is in'),
  type: z.enum(['added', 'deleted']).describe('Whether text was added or deleted'),
  startLine: z
    .number()
    .int()
    .describe('First line of the added text, or the line the deleted text was on'),
  endLine: z.number().int().describe('Last line, inclusive'),
  text: z.string().describe('The added or deleted text'),
  author: z.string().describe('Who made the change'),
  time: z.string().nullable().describe('ISO time of the change, when known'),
})

/** Text on one line, clipped so a long quote does not flood the reply. */
function quote(text, max = 100) {
  return clip(String(text ?? '').replace(/\s+/g, ' ').trim(), max)
}

function shortTime(iso) {
  return String(iso ?? '')
    .replace('T', ' ')
    .slice(0, 16)
}

/** One thread: its id, location and quote, then each message indented under it. */
function renderThread(thread) {
  const messages = (thread.messages ?? []).map(
    message =>
      `  ${message.author}, ${shortTime(message.time)}: ${String(message.content ?? '').replace(/\n/g, '\n  ')}`
  )
  return lines(
    `${thread.threadId}  ${ref(thread.path, thread.startLine, thread.endLine)}  "${quote(thread.text)}"${thread.resolved ? '  (resolved)' : ''}`,
    messages
  )
}

function renderReview(change) {
  const sign = change.type === 'added' ? '+' : '-'
  return `${ref(change.path, change.startLine, change.endLine)}  ${change.author} ${shortTime(change.time)}  ${sign} ${quote(change.text, MAX_LISTED_TEXT)}`
}

/**
 * Applies the replacement to the named lines when the text is there exactly
 * once, or else to its only match in the document, as edit_file does.
 */
function suggestEdit(content, { oldString, newString, startLine = 1, endLine }, path) {
  const edits = [{ oldString, newString }]
  if (startLine === 1 && endLine === undefined) return applyEdits(content, edits, { path })
  const rows = content.split('\n')
  const last = endLine ?? rows.length
  if (last < startLine || last > rows.length) {
    throw new OverleafApiError(
      CODES.VALIDATION_ERROR,
      `lines ${startLine}-${last} are not in ${path}, which has ${rows.length} lines`,
      400,
      { hint: 'Call read_file on the document to confirm the line numbers.' }
    )
  }
  const block = rows.slice(startLine - 1, last).join('\n')
  if (findExact(block, oldString).length !== 1) {
    return applyEdits(content, edits, { path })
  }
  const applied = applyEdits(block, edits, { path })
  return {
    ...applied,
    text: [...rows.slice(0, startLine - 1), applied.text, ...rows.slice(last)].join('\n'),
    changes: applied.changes.map(change => ({
      ...change,
      startLine: change.startLine + startLine - 1,
      endLine: change.endLine + startLine - 1,
    })),
  }
}

/**
 * Register the comment and tracked-change tools. They go through the same
 * services as the review panel, so everything shows live in open editors.
 *
 * @param {object} server an McpServer
 * @param {{ client: object, staticToken: string }} deps
 */
export function registerReviewingTools(server, { client, staticToken }) {
  server.registerTool(
    'list_comments',
    {
      title: 'List comments',
      description:
        'List the open comment threads of a project, or of one document: thread id, lines, the text they are on, and the messages. Resolved threads are left out unless includeResolved is true, and then each is marked as resolved.',
      annotations: READ_ONLY,
      inputSchema: z.object({
        projectId,
        path: docPath
          .optional()
          .describe('Only comments in this document, e.g. /main.tex'),
        includeResolved: z
          .boolean()
          .optional()
          .describe('Also list the resolved threads, marked as resolved'),
      }),
      outputSchema: envelope(
        looseObject({
          comments: z.array(commentThread).describe('Comment threads'),
        })
      ),
    },
    runTool(async ({ projectId: id, path, includeResolved }, ctx) => {
      const target = path === undefined ? undefined : requireFilePath(path)
      const data = await client.get(tokenFrom(ctx, staticToken), `/projects/${id}/comments`, {
        path: target,
        ...(includeResolved === true ? { includeResolved: 'true' } : {}),
      })
      const comments = data.comments ?? []
      const empty = includeResolved
        ? `No comments${target ? ` in ${target}` : ''}.`
        : `No open comments${target ? ` in ${target}` : ''}. Resolved threads were not included: use includeResolved to list them.`
      return okResult({
        summary: comments.length
          ? `${comments.length} ${includeResolved ? '' : 'open '}comment(s)`
          : empty,
        text: comments.map(renderThread).join('\n'),
        data: { comments },
      })
    })
  )

  server.registerTool(
    'add_comment',
    {
      title: 'Add comment',
      description:
        "Start a comment thread on existing text of a document, under the user's name. The text is not changed. Call list_comments first so a point is not repeated.",
      annotations: REVIEW_WRITES,
      inputSchema: z.object({
        projectId,
        path: docPath.describe('Text document to comment on, e.g. /main.tex'),
        startLine: line.describe('First line of the quoted text, 1-based'),
        endLine: line.describe('Last line, inclusive; may equal startLine'),
        oldString: z
          .string()
          .min(1)
          .max(MAX_EDIT_STRING_LENGTH)
          .describe('Exact text to comment on, which stays as it is; a phrase or a sentence'),
        comment: commentText.describe('The comment, as plain text'),
      }),
      outputSchema: envelope(looseObject(threadFields)),
    },
    runTool(async ({ projectId: id, path, startLine, endLine, oldString, comment }, ctx) => {
      const data = await client.post(tokenFrom(ctx, staticToken), `/projects/${id}/comments`, {
        path: requireFilePath(path),
        startLine,
        endLine,
        oldString,
        comment,
      })
      return okResult({
        summary: `Commented on ${ref(data.path, data.startLine, data.endLine)}, thread ${data.threadId}`,
        text: `"${quote(data.text)}"`,
        data,
      })
    })
  )

  server.registerTool(
    'reply_comment',
    {
      title: 'Reply to comment',
      description:
        "Reply in an open comment thread, under the user's name. The document text is not changed.",
      annotations: REVIEW_WRITES,
      inputSchema: z.object({
        projectId,
        threadId,
        comment: commentText.describe('The reply, as plain text'),
      }),
      outputSchema: envelope(looseObject(threadFields)),
    },
    runTool(async ({ projectId: id, threadId: thread, comment }, ctx) => {
      const data = await client.post(
        tokenFrom(ctx, staticToken),
        `/projects/${id}/comments/${encodeURIComponent(thread)}/reply`,
        { comment }
      )
      return okResult({
        summary: `Replied to the comment on ${ref(data.path, data.startLine, data.endLine)}`,
        text: '',
        data,
      })
    })
  )

  server.registerTool(
    'resolve_comment',
    {
      title: 'Resolve or reopen comment',
      description:
        'Mark a comment thread as resolved, or reopen a resolved one with reopen true. Nothing is deleted. Resolve only when what the thread asks for is done, or the user says so.',
      annotations: REVIEW_WRITES,
      inputSchema: z.object({
        projectId,
        threadId,
        reopen: z
          .boolean()
          .optional()
          .describe('Reopen a resolved thread instead (default false)'),
      }),
      outputSchema: envelope(
        looseObject({
          ...threadFields,
          resolved: z.boolean().describe('Whether the thread is resolved now'),
        })
      ),
    },
    runTool(async ({ projectId: id, threadId: thread, reopen = false }, ctx) => {
      const data = await client.post(
        tokenFrom(ctx, staticToken),
        `/projects/${id}/comments/${encodeURIComponent(thread)}/resolve`,
        { reopen }
      )
      return okResult({
        summary: `${data.resolved ? 'Resolved' : 'Reopened'} the comment on ${ref(data.path, data.startLine, data.endLine)}`,
        text: '',
        data,
      })
    })
  )

  server.registerTool(
    'list_reviews',
    {
      title: 'List tracked changes',
      description:
        'List the tracked changes still waiting to be accepted or rejected, in a project or one document. People accept or reject them in the editor; no tool does.',
      annotations: READ_ONLY,
      inputSchema: z.object({
        projectId,
        path: docPath
          .optional()
          .describe('Only changes in this document, e.g. /main.tex'),
      }),
      outputSchema: envelope(
        looseObject({
          reviews: z.array(trackedChange).describe('Tracked changes in document order'),
        })
      ),
    },
    runTool(async ({ projectId: id, path }, ctx) => {
      const target = path === undefined ? undefined : requireFilePath(path)
      const data = await client.get(tokenFrom(ctx, staticToken), `/projects/${id}/reviews`, {
        path: target,
      })
      const reviews = data.reviews ?? []
      return okResult({
        summary: reviews.length
          ? `${reviews.length} tracked change(s) waiting`
          : `No tracked changes waiting${target ? ` in ${target}` : ''}`,
        text: reviews.map(renderReview).join('\n'),
        data: { reviews },
      })
    })
  )

  server.registerTool(
    'add_review',
    {
      title: 'Suggest a tracked change',
      description:
        "Replace exact text in a document as a tracked change under the user's name, for people to accept or reject in the editor. Only when the user asks for a suggestion or a tracked change, or may not edit the file; edit_file makes normal edits. oldString must match once, or once within startLine and endLine.",
      annotations: REVIEW_WRITES,
      inputSchema: z.object({
        projectId,
        path: docPath.describe('Text document to change, e.g. /main.tex'),
        oldString: z
          .string()
          .min(1)
          .max(MAX_EDIT_STRING_LENGTH)
          .describe('Exact text to find, without line-number prefixes'),
        newString: z
          .string()
          .max(MAX_EDIT_STRING_LENGTH)
          .describe('Replacement; "" deletes oldString'),
        startLine: line
          .optional()
          .describe('First line to look for oldString in, 1-based'),
        endLine: line.optional().describe('Last line to look in, inclusive'),
      }),
      outputSchema: envelope(
        looseObject({
          path: z.string().describe('Document that was changed'),
          changes: z
            .array(changeSchema)
            .describe('Where the change landed in the updated document'),
        })
      ),
    },
    runTool(async ({ projectId: id, path, oldString, newString, startLine, endLine }, ctx) => {
      const target = requireFilePath(path)
      const { outcome, response } = await editDocument(
        client,
        tokenFrom(ctx, staticToken),
        id,
        target,
        content => suggestEdit(content, { oldString, newString, startLine, endLine }, target),
        'reviews'
      )
      if (!response) {
        return okResult({
          summary: `Nothing to suggest for ${target}: the text already reads that way`,
          text: '',
          data: { path: target, changes: [] },
        })
      }
      return okResult({
        summary: `Saved a tracked change in ${target}, waiting to be accepted or rejected`,
        text: renderChanges(outcome.text, outcome.changes),
        data: { path: target, changes: outcome.changes },
        warnings: outcome.warnings.length ? outcome.warnings : undefined,
      })
    })
  )
}
