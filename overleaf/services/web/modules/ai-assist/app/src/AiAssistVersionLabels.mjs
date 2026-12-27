import logger from '@overleaf/logger'
import Settings from '@overleaf/settings'
import { fetchJson, fetchNothing } from '@overleaf/fetch-utils'
import { getAdminFeatureOverride } from './AgentProjectGateway.mjs'

const VERSION_TIMEOUT_MS = 5000
const LABEL_TIMEOUT_MS = 30_000

// Every collaborator sees labels, so they never quote the user's private chat.
// The history view shows a translation of these (labelText in utils/label.ts).
const COMMENTS = {
  'ai-edit': 'Before AI edits',
  'ai-rewind': 'Before AI rewind',
}

/**
 * Puts a history label on the project's current version, for the user to go
 * back to. Resolves once that version is known, so the caller can then write;
 * the label itself is saved in the background. Never throws: a missing label
 * must not stop the change.
 *
 * @param {object} options
 * @param {string} options.projectId
 * @param {string} options.userId who started the run or the rewind
 * @param {'ai-edit' | 'ai-rewind'} options.kind
 * @param {AbortSignal} [options.signal]
 */
export async function labelBeforeChange({ projectId, userId, kind, signal }) {
  const onError = err =>
    logger.warn({ err, projectId, kind }, '[AiAssist] version label not saved')
  try {
    if ((await getAdminFeatureOverride(userId, 'autoVersionLabels')) === false) {
      return
    }
    const projectUrl = `${Settings.apis.project_history.url}/project/${projectId}`
    const timeout = AbortSignal.timeout(VERSION_TIMEOUT_MS)
    const { version } = await fetchJson(`${projectUrl}/version`, {
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    })
    fetchNothing(`${projectUrl}/labels`, {
      method: 'POST',
      json: {
        version,
        user_id: userId,
        comment: COMMENTS[kind],
        automatic: kind,
        validate_exists: false,
      },
      signal: AbortSignal.timeout(LABEL_TIMEOUT_MS),
    }).catch(onError)
  } catch (err) {
    onError(err)
  }
}
