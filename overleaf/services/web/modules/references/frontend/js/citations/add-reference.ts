import { postJSON, FetchError } from '@/infrastructure/fetch-json'
import getMeta from '@/utils/meta'
import { addProjectEntry } from './project-entries'
import { CitationHit } from './types'

export type AddResult = { path: string; key: string; added: boolean }

/**
 * Copies an entry from outside the project into the project's .bib file, where
 * everyone who edits the project can edit it. Only now is the whole entry
 * loaded, by the server. Failures are shown as a toast and resolve to undefined.
 */
export async function addReferenceToProject(
  hit: CitationHit,
  projectId: string = getMeta('ol-project_id')
): Promise<AddResult | undefined> {
  const { source, id, key } = hit
  try {
    const result = await postJSON<AddResult>(
      `/project/${projectId}/references/add`,
      { body: { source, id, key } }
    )
    if (result.added) {
      addProjectEntry(hit, result.key)
      window.dispatchEvent(new Event('reference:added'))
      showToast(
        source === 'library'
          ? 'reference-added-library'
          : 'reference-added-provider',
        { filePath: result.path, provider: source }
      )
    }
    return result
  } catch (error) {
    const forbidden =
      error instanceof FetchError && error.response?.status === 403
    showToast(
      forbidden ? 'reference-not-saved-forbidden' : 'reference-not-saved',
      {}
    )
    return undefined
  }
}

function showToast(key: string, params: Record<string, string>) {
  window.dispatchEvent(
    new CustomEvent('ide:show-toast', {
      detail: { key, handle: `${key}-${Date.now()}`, ...params },
    })
  )
}
