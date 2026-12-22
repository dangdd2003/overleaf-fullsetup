import OError from '@overleaf/o-error'

/**
 * A reference manager request that failed. `code` is what the API and Sync
 * settings report: 'relink' | 'rate_limited' | 'timeout' | 'provider_error' |
 * 'not_found' | 'library_full'.
 */
export class ProviderError extends OError {
  constructor(code, message, info) {
    super(message ?? code, info)
    this.code = code
  }
}

/**
 * Adds the collections to each library. A group whose library this account may
 * not read is left out, instead of failing the list.
 */
export async function withCollections(libraries, getCollections) {
  const results = await Promise.all(
    libraries.map(async library => {
      try {
        return [{ ...library, collections: await getCollections(library) }]
      } catch (error) {
        const unreadable = ['relink', 'not_found'].includes(error.code)
        if (library.libraryType === 'group' && unreadable) return []
        throw error
      }
    })
  )
  return results.flat()
}
