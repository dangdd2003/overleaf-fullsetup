import { ObjectId } from '../../../../app/src/infrastructure/mongodb.mjs'
import AuthorizationManager from '../../../../app/src/Features/Authorization/AuthorizationManager.mjs'
import PrivilegeLevels from '../../../../app/src/Features/Authorization/PrivilegeLevels.mjs'
import DocumentUpdaterHandler from '../../../../app/src/Features/DocumentUpdater/DocumentUpdaterHandler.mjs'
import ProjectGetter from '../../../../app/src/Features/Project/ProjectGetter.mjs'
import { getAdminFeatureOverride } from '../../../../app/src/Features/Subscription/AdminFeatureOverride.mjs'
import UserGetter from '../../../../app/src/Features/User/UserGetter.mjs'
import {
  CollaboratorError,
  assertAccess,
  authorName,
  getDocsWithRanges,
  lineLookup,
} from './CollaboratorTools.mjs'

// Tracked changes for the AI tools: list the ones waiting and add new ones.
// Accepting and rejecting them stays with people, in the review panel.

/**
 * The tracked changes waiting to be accepted or rejected, in document order.
 * `path` narrows the list to one document. A deletion has the line where its
 * text was.
 *
 * @returns {Promise<Array<{ path: string, type: 'added'|'deleted',
 *   startLine: number, endLine: number, text: string, author: string,
 *   time: string|null }>>}
 */
export async function listReviews({ projectId, userId, path }) {
  await assertAccess(userId, projectId, 'readReviews')
  const docs = await getDocsWithRanges(projectId, path)
  const userIds = new Set(
    docs
      .flatMap(doc => doc.changes.map(change => change.metadata?.user_id))
      .filter(id => typeof id === 'string' && ObjectId.isValid(id))
  )
  const users = await UserGetter.promises.getUsers([...userIds], {
    email: 1,
    first_name: 1,
    last_name: 1,
  })
  const names = new Map(
    users.map(user => [user._id.toString(), authorName(user)])
  )

  return docs.flatMap(doc => {
    const lineAt = lineLookup(doc.text)
    return [...doc.changes]
      .sort((a, b) => a.op.p - b.op.p)
      .map(({ op, metadata }) => {
        const added = op.i !== undefined
        return {
          path: doc.path,
          type: added ? 'added' : 'deleted',
          startLine: lineAt(op.p),
          endLine: lineAt(op.p + (added ? op.i.length : 0)),
          text: added ? op.i : op.d,
          author: names.get(metadata?.user_id) ?? 'Unknown user',
          time: metadata?.ts ? new Date(metadata.ts).toISOString() : null,
        }
      })
  })
}

/**
 * Throws when a site admin turned reviewing off for the project's owner, which
 * hides the review panel. A Reviewer's edits are tracked even then.
 */
async function assertReviewingOn(projectId, userId) {
  const project = await ProjectGetter.promises.getProject(projectId, {
    owner_ref: 1,
  })
  if (
    (await getAdminFeatureOverride(project.owner_ref, 'trackChanges')) !== false
  ) {
    return
  }
  const level = await AuthorizationManager.promises.getPrivilegeLevelForProject(
    userId,
    projectId,
    null
  )
  if (level === PrivilegeLevels.REVIEW) return
  throw new CollaboratorError(
    'disabled',
    'Tracked changes are turned off for this project.',
    'Do not retry; edit the file normally if the user wants the change made.'
  )
}

/**
 * Saves a document's new lines as tracked changes by the user, whatever the
 * project's track-changes switch says. `version` is the document version the
 * lines were made from: when it has moved on, nothing is written.
 */
export async function addReview({
  projectId,
  userId,
  docId,
  lines,
  version,
  source,
}) {
  await assertAccess(userId, projectId, 'review')
  await assertReviewingOn(projectId, userId)
  const result = await DocumentUpdaterHandler.promises.setDocument(
    projectId,
    docId,
    userId,
    lines,
    source,
    true,
    version
  )
  if (result?.versionConflict) {
    throw new CollaboratorError(
      'conflict',
      'The document changed since it was read; nothing was written.',
      'Read the lines again, then retry.'
    )
  }
}

export default { listReviews, addReview }
