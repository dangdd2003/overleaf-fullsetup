import * as z from 'zod/v4'
import { CODES, OverleafApiError } from '../errors.js'
import { okResult, runTool, tokenFrom } from '../context.js'
import { clip, lines, ref } from '../format.js'
import { envelope, looseObject, projectId, READ_ONLY, WRITES } from '../schemas.js'
import { requireFilePath } from '../parsers/paths.js'

const docPath = z
  .string()
  .min(1)
  .describe('Project path, e.g. /main.tex; the leading / is optional')

const commentMessage = looseObject({
  author: z.string().describe('Who wrote the message'),
  content: z.string().describe('The message text'),
})

const commentFields = {
  threadId: z.string().describe('Id of the comment thread'),
  path: z.string().describe('Document the comment is on'),
  startLine: z.number().int().describe('First commented line, 1-based'),
  endLine: z.number().int().describe('Last commented line, inclusive'),
  text: z.string().describe('Commented text'),
}

const commentThread = looseObject({
  ...commentFields,
  messages: z.array(commentMessage).describe('Messages in the thread, oldest first'),
})

/** The commented text on one line, clipped so a long quote does not flood the reply. */
function quote(text) {
  return clip(String(text ?? '').replace(/\s+/g, ' ').trim(), 100)
}

/** One comment: its location and quote, then each message indented under it. */
function renderThread(thread) {
  const head = `${ref(thread.path, thread.startLine, thread.endLine)}  "${quote(thread.text)}"`
  const messages = (thread.messages ?? []).map(
    message => `  ${message.author}: ${String(message.content ?? '').replace(/\n/g, '\n  ')}`
  )
  return lines(head, messages)
}

/**
 * Register the comment tools: list open comments and add one on lines of a
 * document. Both use the same comment service as the chatbot, so a comment
 * shows in the editor margin like one written there.
 *
 * @param {object} server an McpServer
 * @param {{ client: object, staticToken: string }} deps
 */
export function registerCommentTools(server, { client, staticToken }) {
  server.registerTool(
    'list_comments',
    {
      title: 'List comments',
      description:
        'List the open comments of a project, or of one document, with the lines and text they are on. Resolved comments are left out.',
      annotations: READ_ONLY,
      inputSchema: z.object({
        projectId,
        path: docPath
          .optional()
          .describe('Only comments in this document, e.g. /main.tex'),
      }),
      outputSchema: envelope(
        looseObject({
          comments: z.array(commentThread).describe('Open comment threads'),
        })
      ),
    },
    runTool(async ({ projectId: id, path }, ctx) => {
      const target = path === undefined ? undefined : requireFilePath(path)
      const data = await client.get(tokenFrom(ctx, staticToken), `/projects/${id}/comments`, {
        path: target,
      })
      const comments = data.comments ?? []
      return okResult({
        summary: comments.length
          ? `${comments.length} open comment(s)`
          : `No open comments${target ? ` in ${target}` : ''}`,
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
        'Comment on lines of a text document, for its authors to read in the margin. The text is not changed. Call list_comments first so a comment is not repeated.',
      annotations: { ...WRITES, destructiveHint: false, idempotentHint: false },
      inputSchema: z.object({
        projectId,
        path: docPath.describe('Text document to comment on, e.g. /main.tex'),
        startLine: z.number().int().min(1).describe('First line to comment on, 1-based'),
        endLine: z
          .number()
          .int()
          .min(1)
          .describe('Last line, inclusive; may equal startLine'),
        comment: z.string().min(1).describe('The comment, as plain text'),
      }),
      outputSchema: envelope(looseObject(commentFields)),
    },
    runTool(async ({ projectId: id, path, startLine, endLine, comment }, ctx) => {
      const target = requireFilePath(path)
      if (endLine < startLine) {
        throw new OverleafApiError(
          CODES.VALIDATION_ERROR,
          `endLine ${endLine} is before startLine ${startLine}`,
          400,
          { hint: 'Set endLine to the last line you want, at or after startLine.' }
        )
      }
      const data = await client.post(tokenFrom(ctx, staticToken), `/projects/${id}/comments`, {
        path: target,
        startLine,
        endLine,
        comment,
      })
      return okResult({
        summary: `Commented on ${ref(data.path, data.startLine, data.endLine)}`,
        text: `"${quote(data.text)}"`,
        data,
      })
    })
  )
}
