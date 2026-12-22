import * as LibraryManager from './LibraryManager.mjs'
import * as MendeleyClient from './MendeleyClient.mjs'
import { documentToEntry } from './MendeleyEntries.mjs'
import { ProviderError } from './ProviderError.mjs'
import * as ZoteroClient from './ZoteroClient.mjs'
import { zoteroItemToEntry } from './ZoteroEntries.mjs'

const SOURCES = {
  library: (userId, id) => LibraryManager.getEntry(userId, id),

  async zotero(userId, id) {
    const [libraryType, libraryId, itemKey] = id.split('/')
    const account = await ZoteroClient.getAccount(userId)
    const valid =
      (libraryType === 'group' || libraryId === account.accountId) &&
      ZoteroClient.isLibraryId(libraryId ?? '') &&
      ZoteroClient.isCollectionId(itemKey ?? '')
    if (!valid) return null
    const [item] = await ZoteroClient.getItems(
      account,
      { libraryType, libraryId },
      [itemKey]
    )
    return item ? zoteroItemToEntry(item) : null
  },

  async mendeley(userId, id) {
    if (!MendeleyClient.isLibraryId(id)) return null
    const account = await MendeleyClient.getAccount(userId)
    return documentToEntry(await MendeleyClient.getDocument(account, id))
  },
}

/** The complete entry of a search result, loaded only when it is picked. */
export async function getReference(userId, { source, id }) {
  const entry = await SOURCES[source](userId, id)
  if (!entry) throw new ProviderError('not_found', 'reference not found')
  return entry
}
