import fs from 'node:fs'
import Path from 'node:path'
import crypto from 'node:crypto'
import logger from '@overleaf/logger'
import Settings from '@overleaf/settings'
import urlValidator from 'valid-url'
import LinkedFilesErrors from './LinkedFilesErrors.mjs'
import LinkedFilesHandler from './LinkedFilesHandler.mjs'
import UrlHelper from '../Helpers/UrlHelper.mjs'
import { fetchStream, RequestFailedError } from '@overleaf/fetch-utils'
import { callbackify } from '@overleaf/promise-utils'
import { FileTooLargeError } from '../Errors/Errors.js'
import RemoteFileFetcher from '../../infrastructure/RemoteFileFetcher.mjs'

const { InvalidUrlError, UrlFetchFailedError } = LinkedFilesErrors

async function createLinkedFile(
  projectId,
  linkedFileData,
  name,
  parentFolderId,
  userId,
  _historySource
) {
  logger.info(
    { projectId, userId, url: linkedFileData.url },
    'create linked file'
  )
  linkedFileData = _sanitizeData(linkedFileData)
  if (!Settings.apis.linkedUrlProxy?.url) {
    return await _importWithoutProxy(
      projectId,
      linkedFileData,
      name,
      parentFolderId,
      userId
    )
  }
  const fetchUrl = _getUrl(projectId, linkedFileData, userId)
  try {
    const readStream = await fetchStream(fetchUrl)
    const file = await LinkedFilesHandler.promises.importFromStream(
      projectId,
      readStream,
      linkedFileData,
      name,
      parentFolderId,
      userId
    )
    return file._id
  } catch (error) {
    if (error instanceof RequestFailedError && /too large/.test(error.body)) {
      throw new FileTooLargeError('file too large', {
        url: linkedFileData.url,
      }).withCause(error)
    }
    throw new UrlFetchFailedError('url fetch failed', {
      url: linkedFileData.url,
    }).withCause(error)
  }
}

// Without a linkedUrlProxy this server downloads the file itself, so it uses
// the fetcher that refuses private addresses on every redirect.
async function _importWithoutProxy(
  projectId,
  linkedFileData,
  name,
  parentFolderId,
  userId
) {
  const { url } = linkedFileData
  _checkUrl(url)
  const fsPath = Path.join(
    Settings.path.dumpFolder,
    `${projectId}_url-agent_${crypto.randomUUID()}`
  )
  try {
    try {
      await RemoteFileFetcher.fetchToFile(
        url,
        fsPath,
        { remaining: Settings.maxUploadSize },
        new AbortController().signal
      )
    } catch (error) {
      if (error.key === 'too_large') {
        throw new FileTooLargeError('file too large', { url }).withCause(error)
      }
      if (error.key === 'invalid_url') {
        throw new InvalidUrlError(`invalid url: ${url}`).withCause(error)
      }
      throw new UrlFetchFailedError('url fetch failed', { url }).withCause(
        error
      )
    }
    const file = await LinkedFilesHandler.promises.importFromStream(
      projectId,
      fs.createReadStream(fsPath),
      linkedFileData,
      name,
      parentFolderId,
      userId
    )
    return file._id
  } finally {
    await fs.promises.rm(fsPath, { force: true })
  }
}

async function refreshLinkedFile(
  projectId,
  linkedFileData,
  name,
  parentFolderId,
  userId,
  historySource
) {
  return await createLinkedFile(
    projectId,
    linkedFileData,
    name,
    parentFolderId,
    userId,
    historySource
  )
}

function _sanitizeData(data) {
  return {
    provider: data.provider,
    url: UrlHelper.prependHttpIfNeeded(data.url),
    importedAt: data.importedAt,
  }
}

function _checkUrl(url) {
  if (!urlValidator.isWebUri(url)) {
    throw new InvalidUrlError(`invalid url: ${url}`)
  }
}

function _getUrl(projectId, data, currentUserId) {
  let { url } = data
  _checkUrl(url)
  url = UrlHelper.wrapUrlWithProxy(url)
  return url
}

export default {
  createLinkedFile: callbackify(createLinkedFile),
  refreshLinkedFile: callbackify(refreshLinkedFile),
  promises: { createLinkedFile, refreshLinkedFile },
}
