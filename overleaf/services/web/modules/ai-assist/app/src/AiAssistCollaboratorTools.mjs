import { CollaboratorError } from './AgentProjectGateway.mjs'
import { formatTime, getHistoryDiff, listHistory } from './AiAssistHistory.mjs'

// Comments, tracked changes and version history, as chat tools. add_review
// plans its text as edit_file does, so AiAssistTools runs it; the rest is here.

/** Threads or tracked changes listed in one result. */
const MAX_LISTED = 200
/** Text of one tracked change shown in a list. */
const MAX_LISTED_TEXT_CHARS = 2000

const THREAD_ID = {
  type: 'string',
  description: 'The threadId that list_comments gave',
}

export const COLLABORATOR_TOOL_SPECS = [
  {
    name: 'list_comments',
    description:
      'The open comment threads people left on the project: each with its threadId, file, lines, the text it is on, and its messages with their authors. Read it before add_comment, so you do not repeat a point, and for the threadId that reply_comment and resolve_comment take. Resolved threads are listed only with includeResolved, and then each is marked as resolved.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Only the comments on this file' },
        includeResolved: {
          type: 'boolean',
          description: 'Also list the resolved threads, marked as resolved',
        },
      },
    },
  },
  {
    name: 'add_comment',
    description:
      "Start a comment thread on existing text, under the user's name, for the project's collaborators to read. The document's text does not change. Quote the text in oldText as read_file shows it, and give the lines it is on. Call list_comments first. Refused in Plan mode.",
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Path to file' },
        startLine: {
          type: 'number',
          description: '1-based first line of the quoted text, as numbered by read_file',
        },
        endLine: { type: 'number', description: '1-based last line, inclusive' },
        oldText: {
          type: 'string',
          description: 'The exact text to comment on, which stays as it is. Keep it short: a phrase or a sentence.',
        },
        comment: { type: 'string', description: 'The comment, as plain text' },
      },
      required: ['path', 'startLine', 'endLine', 'oldText', 'comment'],
    },
  },
  {
    name: 'reply_comment',
    description:
      "Reply in an open comment thread, under the user's name. Refused in Plan mode.",
    parameters: {
      type: 'object',
      properties: {
        threadId: THREAD_ID,
        comment: { type: 'string', description: 'The reply, as plain text' },
      },
      required: ['threadId', 'comment'],
    },
  },
  {
    name: 'resolve_comment',
    description:
      'Mark a comment thread as resolved, or reopen a resolved one with reopen true. Nothing is deleted. Resolve a thread only when what it asks for is done, or the user says so. Refused in Plan mode.',
    parameters: {
      type: 'object',
      properties: {
        threadId: THREAD_ID,
        reopen: {
          type: 'boolean',
          description: 'Reopen a resolved thread instead. Defaults to false.',
        },
      },
      required: ['threadId'],
    },
  },
  {
    name: 'list_reviews',
    description:
      'The tracked changes still waiting to be accepted or rejected: each with its file, lines, the text added or deleted, its author and time. People accept or reject them in the review panel; no tool does. Added text is already part of what read_file returns, and deleted text is not.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Only the changes in this file' },
      },
    },
  },
  {
    name: 'add_review',
    description:
      "Save a change as a tracked change under the user's name, for people to accept or reject in the review panel. Use it only when the user asks for a suggestion or a tracked change, or cannot edit the file; edit_file makes normal edits. It takes the arguments of edit_file with the same rules: replace oldText with newText, or pass startLine and endLine without oldText to replace those lines. Change as little text as possible, so the suggestion is easy to judge. Refused in Plan mode.",
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Path to file' },
        oldText: {
          type: 'string',
          description:
            'The exact text to replace, matching the file exactly once. Omit it when passing startLine and endLine. Pass an empty string "" to append content to the end of the file.',
        },
        newText: {
          type: 'string',
          description:
            'Replacement text (or text to append if oldText is empty). Pass an empty string "" to delete.',
        },
        startLine: {
          type: 'number',
          description:
            '1-based first line, as numbered by read_file. With endLine and no oldText, the lines to replace; with oldText, narrows where to look for it.',
        },
        endLine: {
          type: 'number',
          description: '1-based last line, inclusive. See startLine.',
        },
      },
      required: ['path', 'newText'],
    },
  },
  {
    name: 'list_history',
    description:
      'Who changed the project, and when, from its version history. Without path: one line per file, with the kind of change, versions, editing sessions, authors and last time. With path: one line per stretch of editing of that file, with its start and end, authors and versions. startDate and endDate are YYYY-MM-DD for a whole day, or YYYY-MM-DDTHH:mm for an exact time, in the user\'s time zone; without endDate it runs until now. One call answers "who edited this file last night?".',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Exact path of one file' },
        startDate: {
          type: 'string',
          description: 'YYYY-MM-DD or YYYY-MM-DDTHH:mm. Give one when you can: reading all of a long history is slow.',
        },
        endDate: { type: 'string', description: 'YYYY-MM-DD or YYYY-MM-DDTHH:mm' },
      },
    },
  },
  {
    name: 'get_history_diff',
    description:
      'The text added and deleted in one file between two versions, with authors and the line numbers of the newer version. Take the versions from list_history. A long diff without startLine and endLine comes back as a map of the changed ranges; call again with the lines of one range to read it.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Exact path of the file' },
        fromVersion: { type: 'number', description: 'The older version' },
        toVersion: { type: 'number', description: 'The newer version' },
        startLine: {
          type: 'number',
          description: '1-based first line to show, in the newer version',
        },
        endLine: { type: 'number', description: '1-based last line, inclusive' },
      },
      required: ['path', 'fromVersion', 'toVersion'],
    },
  },
]

const COMMENT_ACTIONS = {
  add_comment: 'add',
  reply_comment: 'reply',
  resolve_comment: 'resolve',
}

/** A refusal of the comment and review services, as a tool result. */
export function collaboratorFailure(err) {
  if (!(err instanceof CollaboratorError)) throw err
  return { status: 'error', error: [err.message, err.hint].filter(Boolean).join(' ') }
}

const relativePath = path => path.replace(/^\/+/, '')

/** What the services return, with the paths and times the chat's tools use. */
function forChat(item, timeZone) {
  const local = time => formatTime(Date.parse(time), timeZone)
  return {
    ...item,
    path: relativePath(item.path),
    ...(item.time ? { time: local(item.time) } : {}),
    ...(item.messages
      ? {
          messages: item.messages.map(message => ({
            ...message,
            time: local(message.time),
          })),
        }
      : {}),
  }
}

function clipListed(text) {
  return text.length > MAX_LISTED_TEXT_CHARS
    ? `${text.slice(0, MAX_LISTED_TEXT_CHARS)}... [${text.length - MAX_LISTED_TEXT_CHARS} more characters]`
    : text
}

function listed(key, items, path, timeZone) {
  return {
    ...(path ? { path } : {}),
    timeZone,
    [key]: items.slice(0, MAX_LISTED).map(item => {
      const shown = forChat(item, timeZone)
      return { ...shown, text: clipListed(shown.text) }
    }),
    total: items.length,
  }
}

function pathMissing(path) {
  return {
    status: 'error',
    error: `File not found: ${path}. Use list_files to find the exact path.`,
  }
}

/** What a comment call would act on, for the user to approve. */
export async function previewCommentCall(name, args, { collaborator, resolvePath, timeZone }) {
  try {
    const path = args.path ? await resolvePath(args.path) : undefined
    if (args.path && !path) return pathMissing(args.path)
    const preview = await collaborator.previewComment(COMMENT_ACTIONS[name], {
      ...args,
      ...(path ? { path } : {}),
    })
    return { status: 'ok', ...forChat(preview, timeZone) }
  } catch (err) {
    return collaboratorFailure(err)
  }
}

/**
 * Runs one tool of the group, except add_review.
 *
 * @param {string} name
 * @param {object} args
 * @param {{ collaborator: object, history: object, timeZone: string,
 *   resolvePath: (path: string) => Promise<string|null>,
 *   isFile: (path: string) => Promise<boolean>,
 *   commit: () => void, signal?: AbortSignal }} context `resolvePath` gives a
 *   document's full path, or null; `isFile` is true for any file of the
 *   project; `commit` is called right before a write
 */
export async function runCollaboratorTool(name, args, context) {
  const { collaborator, history, resolvePath, isFile, commit, signal, timeZone } =
    context
  if (name === 'get_history_diff') {
    return getHistoryDiff(history, args, { signal })
  }
  if (name === 'list_history') {
    const result = await listHistory(history, args, { timeZone, signal })
    // An empty answer for a mistyped path would read as "nobody changed it"
    if (result.sessions?.length === 0 && !(await isFile(result.path))) {
      return {
        status: 'error',
        error: `No file ${result.path} in the project, and no change to one in this period. Use list_files for the exact path, or list_history without path, which also shows deleted and renamed files.`,
      }
    }
    return result
  }

  try {
    const path = args.path ? await resolvePath(args.path) : undefined
    if (args.path && !path) return pathMissing(args.path)
    const scoped = { ...args, ...(path ? { path } : {}) }
    switch (name) {
      case 'list_comments': {
        const includeResolved = args.includeResolved === true
        const comments = await collaborator.listComments({ path, includeResolved })
        return { ...listed('comments', comments, path, timeZone), includeResolved }
      }
      case 'list_reviews':
        return listed('reviews', await collaborator.listReviews({ path }), path, timeZone)
      case 'add_comment': {
        if (!path) return { status: 'error', error: "Parameter 'path' is required for add_comment." }
        commit()
        const thread = await collaborator.addComment(scoped)
        return { status: 'commented', ...forChat(thread, timeZone), comment: args.comment }
      }
      case 'reply_comment': {
        commit()
        const thread = await collaborator.replyToComment(args)
        return { status: 'replied', ...forChat(thread, timeZone), comment: args.comment }
      }
      case 'resolve_comment': {
        commit()
        const { resolved, ...thread } = await collaborator.resolveComment(args)
        return { status: resolved ? 'resolved' : 'reopened', ...forChat(thread, timeZone) }
      }
      default:
        return { error: `Unknown tool: ${name}` }
    }
  } catch (err) {
    return collaboratorFailure(err)
  }
}
