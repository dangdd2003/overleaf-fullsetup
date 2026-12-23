import Settings from '@overleaf/settings'
import AuthorizationManager from '../../../../app/src/Features/Authorization/AuthorizationManager.mjs'
import PermissionsManager from '../../../../app/src/Features/Authorization/PermissionsManager.mjs'
import DocstoreManager from '../../../../app/src/Features/Docstore/DocstoreManager.mjs'
import DocumentUpdaterHandler from '../../../../app/src/Features/DocumentUpdater/DocumentUpdaterHandler.mjs'
import ProjectEntityHandler from '../../../../app/src/Features/Project/ProjectEntityHandler.mjs'
import { getAdminFeatureOverride } from '../../../../app/src/Features/Subscription/AdminFeatureOverride.mjs'

// What the comment and review services share. They act for a tool (the AI
// chat, the MCP server) rather than for a request from the editor, so every
// call checks the user's access itself, as the module's routes do.

/** The site admin's per-user switch for the AI collaborator tools. */
export const COLLABORATOR_TOOLS_FEATURE = 'collaboratorTools'

/**
 * Why a collaborator tool was refused, in words a caller can show. `code`:
 * 'disabled' | 'forbidden' | 'notFound' | 'invalid' | 'conflict'. `hint` says
 * what to do next.
 */
export class CollaboratorError extends Error {
  constructor(code, message, hint) {
    super(message)
    this.name = 'CollaboratorError'
    this.code = code
    this.hint = hint
  }
}

const NO_RETRY = 'Do not retry; tell the user.'

// The checks of the matching routes in ../../index.mjs
const ACTIONS = {
  readComments: { needs: 'canUserReadProject', capability: 'chat' },
  readReviews: { needs: 'canUserReadProject' },
  comment: {
    needs: 'canUserWriteOrReviewProjectContent',
    capability: 'comment',
  },
  review: { needs: 'canUserWriteOrReviewProjectContent' },
}

/**
 * Throws unless the user may do `action` ('readComments' | 'readReviews' |
 * 'comment' | 'review') on the project.
 */
export async function assertAccess(userId, projectId, action) {
  if (!Settings.enableCollaboration) {
    throw new CollaboratorError(
      'disabled',
      'Comments and tracked changes are not enabled on this server.',
      NO_RETRY
    )
  }
  if (
    (await getAdminFeatureOverride(userId, COLLABORATOR_TOOLS_FEATURE)) ===
    false
  ) {
    throw new CollaboratorError(
      'disabled',
      'A site admin turned the collaborator tools off for this account.',
      NO_RETRY
    )
  }
  const { needs, capability } = ACTIONS[action]
  const [allowed, restricted, permitted] = await Promise.all([
    AuthorizationManager.promises[needs](userId, projectId, null),
    AuthorizationManager.promises.isRestrictedUserForProject(
      userId,
      projectId,
      null
    ),
    capability
      ? PermissionsManager.promises.checkUserPermissions({ _id: userId }, [
          capability,
        ])
      : true,
  ])
  if (!allowed || restricted || !permitted) {
    throw new CollaboratorError(
      'forbidden',
      'The user does not have permission to do this in this project.',
      NO_RETRY
    )
  }
}

export function normalisePath(path) {
  return `/${String(path ?? '')
    .trim()
    .replace(/^\.?\/+/, '')}`
}

/** A lookup from an offset in the text to its 1-based line. */
export function lineLookup(text) {
  const starts = [0]
  for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) {
    starts.push(i + 1)
  }
  return offset => {
    let low = 0
    let high = starts.length
    while (high - low > 1) {
      const middle = (low + high) >> 1
      if (starts[middle] <= offset) low = middle
      else high = middle
    }
    return low + 1
  }
}

/** The name to show for a user, as the review panel does. */
export function authorName(user) {
  return (
    [user?.first_name, user?.last_name].filter(Boolean).join(' ') ||
    user?.email?.split('@')[0] ||
    'Unknown user'
  )
}

/**
 * The project's documents in path order, with their text, comment ranges and
 * tracked changes. `path` narrows them to one document.
 *
 * @returns {Promise<Array<{ docId: string, path: string, text: string,
 *   comments: object[], changes: object[] }>>}
 */
export async function getDocsWithRanges(projectId, path) {
  // Docstore then also reflects documents that are only open in Redis
  await DocumentUpdaterHandler.promises.flushProjectToMongo(projectId)
  const [ranges, docs] = await Promise.all([
    DocstoreManager.promises.getAllRanges(projectId),
    ProjectEntityHandler.promises.getAllDocs(projectId),
  ])
  let entries = Object.entries(docs)
  if (path !== undefined) {
    const only = normalisePath(path)
    entries = entries.filter(([docPath]) => docPath === only)
    if (entries.length === 0) throw documentNotFound(only)
  }
  const rangesById = new Map(ranges.map(doc => [String(doc._id), doc.ranges]))
  return entries
    .map(([docPath, doc]) => {
      const docId = String(doc._id)
      return {
        docId,
        path: docPath,
        text: doc.lines.join('\n'),
        comments: rangesById.get(docId)?.comments ?? [],
        changes: rangesById.get(docId)?.changes ?? [],
      }
    })
    .sort((a, b) => (a.path < b.path ? -1 : 1))
}

export function documentNotFound(path) {
  return new CollaboratorError(
    'notFound',
    `Document not found: ${path}`,
    'Call list_files to find the exact path.'
  )
}
