import { callbackify } from '@overleaf/promise-utils'
import LinkedFilesErrors from '../../../../app/src/Features/LinkedFiles/LinkedFilesErrors.mjs'
import LinkedFilesHandler from '../../../../app/src/Features/LinkedFiles/LinkedFilesHandler.mjs'
import ProjectLocator from '../../../../app/src/Features/Project/ProjectLocator.mjs'
import { generateCitationKey } from '../../shared/generated-key.mts'
import { toBibtex } from './BibtexCodec.mjs'
import {
  baseCitationKey,
  fieldsToRecord,
  pickAvailableKey,
} from './LibraryManager.mjs'
import * as MendeleyClient from './MendeleyClient.mjs'
import { documentToEntry } from './MendeleyEntries.mjs'
import { ProviderError } from './ProviderError.mjs'
import { getAccess } from './ReferencesAccess.mjs'
import { noteZoteroVersion } from './ReferencesSearch.mjs'
import { loadStored } from './ReferencesSyncManager.mjs'
import * as ZoteroClient from './ZoteroClient.mjs'

const {
  BadDataError,
  FeatureNotAvailableError,
  NotOriginalImporterError,
  RemoteServiceError,
} = LinkedFilesErrors

// LinkedFilesController turns 403 into "link again" and 429 into "try later"
const STATUS = { relink: 403, rate_limited: 429 }

const ENTRY_KEY = /^(\s*@[a-z]+\{)([^,\s]+)(?=,)/gim

/**
 * Zotero numbers the keys of each export page on its own, so two works on
 * different pages can get the same key. A key an earlier page used gets a,
 * b, ...; the keys within a page are kept as Zotero wrote them.
 */
export function uniqueKeysAcrossPages(pages) {
  const earlier = new Set()
  return pages
    .map(page => {
      const avoid = new Set([
        ...earlier,
        ...[...page.matchAll(ENTRY_KEY)].map(match => match[2]),
      ])
      const result = page.replace(ENTRY_KEY, (match, start, key) => {
        if (!earlier.has(key)) return match
        const unique = pickAvailableKey(key, avoid)
        avoid.add(unique)
        return start + unique
      })
      for (const match of result.matchAll(ENTRY_KEY)) earlier.add(match[2])
      return result
    })
    .join('\n')
}

async function downloadZotero(userId, data) {
  const account = await ZoteroClient.getAccount(userId)
  const library = {
    libraryType: data.group_id ? 'group' : 'user',
    libraryId: data.group_id || account.accountId,
  }
  const result = await ZoteroClient.exportLibrary(account, library, {
    collectionId: data.collection_id || undefined,
    format: data.format ?? 'bibtex',
    version: data.library_version,
  })
  if (result.notModified) return { notModified: true }
  await noteZoteroVersion(account, library, result.version)
  return {
    content: uniqueKeysAcrossPages(result.pages),
    libraryVersion: result.version,
  }
}

async function downloadMendeley(userId, data) {
  const account = await MendeleyClient.getAccount(userId)
  const library = {
    libraryType: data.group_id ? 'group' : 'user',
    libraryId: data.group_id || account.accountId,
  }
  const [documents, folder, stored] = await Promise.all([
    MendeleyClient.getDocuments(account, library),
    data.collection_id
      ? MendeleyClient.getFolderDocumentIds(account, data.collection_id)
      : null,
    loadStored({ userId, provider: 'mendeley', ...library }),
  ])
  const inFolder = folder && new Set(folder)
  const entries = documents
    .filter(({ id }) => !inFolder || inFolder.has(id))
    .map(doc => {
      const entry = documentToEntry(doc)
      return { ...entry, key: entry.key || (stored.get(doc.id)?.key ?? '') }
    })
  // Mendeley's citation keys are kept as they are. A document without one gets
  // the key it has in the Library, or one made the same way
  const taken = new Set(
    [...entries, ...stored.values()].map(({ key }) => key).filter(Boolean)
  )
  const bibtex = entries.map(entry => {
    if (entry.key) return toBibtex(entry)
    const fields = fieldsToRecord(entry.fields)
    const key = generateCitationKey(
      baseCitationKey(fields),
      entry.type,
      fields,
      taken
    )
    taken.add(key)
    return toBibtex({ ...entry, key })
  })
  return { content: bibtex.join('\n') }
}

async function findFile(projectId, folderId, name) {
  const { element } = await ProjectLocator.promises.findElement({
    project_id: projectId,
    element_id: folderId,
    type: 'folder',
  })
  return element.fileRefs.find(file => file.name === name)
}

/** The upstream LinkedFiles agent of one reference manager. */
export function createAgent(provider) {
  async function download(userId, data) {
    const access = await getAccess(userId)
    if (!access.linkedBibFiles || !access.providers[provider]) {
      throw new FeatureNotAvailableError()
    }
    try {
      return provider === 'zotero'
        ? await downloadZotero(userId, data)
        : await downloadMendeley(userId, data)
    } catch (error) {
      if (!(error instanceof ProviderError)) throw error
      throw new RemoteServiceError({
        message: `${provider} import failed`,
        info: { statusCode: STATUS[error.code] ?? 502 },
      }).withCause(error)
    }
  }

  async function importFile(projectId, data, name, parentFolderId, userId) {
    const result = await download(userId, data)
    if (result.notModified) {
      const current = await findFile(projectId, parentFolderId, name)
      if (current) return current._id
    }
    const { content, libraryVersion } = result.notModified
      ? await download(userId, { ...data, library_version: undefined })
      : result
    const file = await LinkedFilesHandler.promises.importContent(
      projectId,
      content,
      {
        provider,
        importer_id: String(userId),
        importedAt: data.importedAt,
        ...(data.group_id && { group_id: data.group_id }),
        ...(data.collection_id && { collection_id: data.collection_id }),
        ...(provider === 'zotero' && { format: data.format ?? 'bibtex' }),
        ...(libraryVersion && { library_version: libraryVersion }),
      },
      name,
      parentFolderId,
      userId
    )
    return file._id
  }

  async function createLinkedFile(projectId, data, name, folderId, userId) {
    if (!name.toLowerCase().endsWith('.bib')) {
      throw new BadDataError('a reference manager import is a .bib file')
    }
    // The stored version is only meaningful on refresh
    const { library_version: _, importer_id: __, ...source } = data
    return await importFile(projectId, source, name, folderId, userId)
  }

  async function refreshLinkedFile(projectId, data, name, folderId, userId) {
    if (data.importer_id !== String(userId)) {
      throw new NotOriginalImporterError()
    }
    return await importFile(projectId, data, name, folderId, userId)
  }

  return {
    createLinkedFile: callbackify(createLinkedFile),
    refreshLinkedFile: callbackify(refreshLinkedFile),
    promises: { createLinkedFile, refreshLinkedFile },
  }
}
