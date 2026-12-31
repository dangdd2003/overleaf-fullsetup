import { fromRoot, normalizeProjectPath } from './AiAssistProjectPath.mjs'
import logger from '@overleaf/logger'
import Settings from '@overleaf/settings'
import './ModuleSettings.mjs'
import defaultCheckpointStore, {
  OBJECT_ID,
  isValidChatId,
  isValidUserMessageId,
  reasonToKeep,
} from './AiAssistCheckpointStore.mjs'
import defaultChatHistoryStore from './AiAssistChatHistoryStore.mjs'
import { labelBeforeChange as defaultLabelBeforeChange } from './AiAssistVersionLabels.mjs'
import { listEntities, moveFileTo, pathToWaitAt } from './AiAssistFileTools.mjs'
import {
  restoreUploadedFile,
  runInProjectScope,
} from './AgentProjectGateway.mjs'
import DocumentUpdaterHandler from '../../../../app/src/Features/DocumentUpdater/DocumentUpdaterHandler.mjs'
import ProjectEntityHandler from '../../../../app/src/Features/Project/ProjectEntityHandler.mjs'
import EditorController from '../../../../app/src/Features/Editor/EditorController.mjs'
import { docHash } from '../../../git-sync/app/src/ProjectContentIO.mjs'
import SessionManager from '../../../../app/src/Features/Authentication/SessionManager.mjs'

// Files that the agent made, moved or deleted are followed by their id. Older
// checkpoints, and files that were only edited, have no such entries.
const isTracked = info =>
  Boolean(
    info.kind || info.replacedBy || info.others || (info.isNew && info.docId)
  )

const hasEntry = (files, id) =>
  Object.values(files).some(({ docId }) => docId === id)

const FORK_WAIT_MS = 5000
const FORK_POLL_MS = 250
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

export class AiAssistCheckpointController {
  constructor({
    checkpointStore = defaultCheckpointStore,
    chatHistoryStore = defaultChatHistoryStore,
    docUpdater = DocumentUpdaterHandler.promises,
    entityHandler = ProjectEntityHandler.promises,
    editorController = EditorController,
    labelBeforeChange = defaultLabelBeforeChange,
    restoreFile = (ids, path, info) =>
      runInProjectScope(ids, () =>
        restoreUploadedFile(ids.projectId, path, info)
      ),
    forkWaitMs = FORK_WAIT_MS,
  } = {}) {
    this.checkpointStore = checkpointStore
    this.chatHistoryStore = chatHistoryStore
    this.docUpdater = docUpdater
    this.entityHandler = entityHandler
    this.editorController = editorController
    this.labelBeforeChange = labelBeforeChange
    this.restoreFile = restoreFile
    this.forkWaitMs = forkWaitMs
  }

  #checkEnabled(res) {
    if (!Settings.aiAssist?.enabled) {
      res.status(403).json({ error: 'AI Assist is disabled' })
      return false
    }
    return true
  }

  #ids(req, res) {
    const projectId = req.params.Project_id
    const userId = String(SessionManager.getLoggedInUserId(req.session) || '')
    const chatId = req.params.chatId
    if (!OBJECT_ID.test(String(projectId)) || !OBJECT_ID.test(userId)) {
      res.status(400).json({ error: 'Invalid project or user id' })
      return null
    }
    if (chatId !== undefined && !isValidChatId(chatId)) {
      res.status(400).json({ error: 'Invalid chat id' })
      return null
    }
    return { projectId, userId, chatId }
  }

  #userMessageIds(req) {
    const ids = req.body?.userMessageIds
    if (!Array.isArray(ids) || !ids.every(id => typeof id === 'string')) {
      return undefined
    }
    return ids
  }

  /** The project's files when one of the entries is tracked by its id. */
  async #loadEntities(projectId, checkpointFiles) {
    if (
      !this.entityHandler?.getAllEntities ||
      !Object.values(checkpointFiles ?? {}).some(isTracked)
    ) {
      return null
    }
    return listEntities(await this.entityHandler.getAllEntities(projectId))
  }

  async #getText(projectId, docId) {
    const { lines } = await this.docUpdater.getDocument(projectId, docId, -1)
    return lines.join('\n')
  }

  /** The file an entry is about: also one that a rewind made anew at its path. */
  async #findEntity(projectId, entities, path, files) {
    const { docId, kind, hash, originalContent } = files[path]
    const own = entities.find(({ id }) => id === docId)
    if (own) return own
    const other = entities.find(item => item.path === path)
    if (!other || other.kind !== (kind ?? 'doc')) return undefined
    // Another of these files has the path for now, maybe with the same text
    if (hasEntry(files, other.id)) return undefined
    const isSame =
      kind === 'file'
        ? other.hash === hash
        : (await this.#getText(projectId, other.id)) === originalContent
    return isSame ? other : undefined
  }

  /** What a tracked entry looks like now, for checkRewind; null when it is gone. */
  async #currentOf(projectId, entities, path, files) {
    const info = files[path]
    const made = entities.filter(
      ({ id }) =>
        info.replacedBy?.includes(id) || (info.isNew && id === info.docId)
    )
    const entity = info.isNew
      ? made[0]
      : await this.#findEntity(projectId, entities, path, files)
    for (const { docId, originalContent } of info.others ?? []) {
      const other = entities.find(({ id }) => id === docId)
      if (
        other?.kind === 'doc' &&
        (await this.#getText(projectId, docId)) !== originalContent
      ) {
        return { content: '', path: null }
      }
    }
    if (!entity) return null
    return {
      content:
        entity.kind === 'doc' ? await this.#getText(projectId, entity.id) : '',
      // Not in place either while a newer file has to go. One that was only
      // edited is in place wherever someone else moved it.
      path: made.length > 0 ? null : info.kind ? entity.path : path,
    }
  }

  async #fetchCurrentFiles(projectId, checkpointFiles) {
    const currentFiles = {}
    const entities = await this.#loadEntities(projectId, checkpointFiles)
    // The project's docs are read at most once, and only if a file needs them
    let allDocs = null
    for (const [filePath, fileInfo] of Object.entries(checkpointFiles || {})) {
      const normalizedPath = normalizeProjectPath(filePath)
      if (!normalizedPath) continue
      if (entities && isTracked(fileInfo)) {
        currentFiles[normalizedPath] = await this.#currentOf(
          projectId,
          entities,
          normalizedPath,
          checkpointFiles
        )
        continue
      }
      let docId = fileInfo.docId

      if (!docId && this.entityHandler?.getDocIdByPath) {
        try {
          docId = await this.entityHandler.getDocIdByPath(
            projectId,
            normalizedPath
          )
        } catch {}
      }

      let content = null
      if (docId && this.docUpdater?.getDocument) {
        try {
          const doc = await this.docUpdater.getDocument(projectId, docId, -1)
          if (doc?.lines) {
            content = doc.lines.join('\n')
          }
        } catch {}
      }

      if (content === null && this.entityHandler?.getAllDocs) {
        try {
          allDocs ??= this.entityHandler.getAllDocs(projectId)
          // getAllDocs returns docs keyed by '/path'
          const doc = (await allDocs)?.[`/${normalizedPath}`]
          if (doc) {
            content = (doc.lines || []).join('\n')
          }
        } catch {}
      }

      currentFiles[normalizedPath] = content
    }
    return currentFiles
  }

  // The stored docId if the doc still exists, else the doc at the path, else null.
  async #resolveDocId(projectId, normalizedPath, storedDocId) {
    if (storedDocId) {
      if (!this.entityHandler?.getDocPathByProjectIdAndDocId) {
        return storedDocId
      }
      try {
        await this.entityHandler.getDocPathByProjectIdAndDocId(
          projectId,
          storedDocId
        )
        return storedDocId
      } catch {}
    }

    if (this.entityHandler?.getDocIdByPath) {
      try {
        return (
          (await this.entityHandler.getDocIdByPath(
            projectId,
            normalizedPath
          )) || null
        )
      } catch {}
    }
    return null
  }

  /**
   * The live document, and why a rewind must leave it alone, or null.
   * `original` is null for a file that the rewind would delete.
   */
  async #judge(projectId, written, docId, original) {
    const { lines, version, ranges } = await this.docUpdater.getDocument(
      projectId,
      docId,
      -1
    )
    const reason = reasonToKeep(written, docId, lines.join('\n'), original)
    return { lines, version, ranges, reason }
  }

  // Gives the document its old text, unless someone wrote in it: then the
  // reason is returned. The write is refused if the text moves on in between.
  // Undoing, so that putting back text a tracked change replaced also
  // clears that tracked change. Tracked as long as the agent's own tracked
  // changes wait: only so does each part of them cancel out, and what others
  // suggested stays a suggestion. Once they are accepted it is a plain change.
  async #restoreText({ projectId, userId }, written, docId, content) {
    const { version, ranges, reason } = await this.#judge(
      projectId,
      written,
      docId,
      content ?? ''
    )
    if (reason) return reason
    const trackChanges = Boolean(
      written?.[docId]?.isTracked &&
        ranges?.changes?.some(({ metadata }) => metadata?.user_id === userId)
    )
    let result
    try {
      result = await this.docUpdater.setDocument(
        projectId,
        docId,
        userId,
        (content ?? '').split('\n'),
        'ai-assist',
        trackChanges,
        version,
        true
      )
    } catch (err) {
      // The live text is changed before it is saved, and saved again later
      const text = await this.#getText(projectId, docId).catch(() => null)
      if (text !== (content ?? '')) throw err
      logger.warn({ err, projectId, docId }, '[AiAssist] file restored but not saved yet')
    }
    return result?.versionConflict ? 'edited' : null
  }

  // Deletes a document the agent made, unless someone has written in it
  async #deleteMade({ projectId, userId }, written, docId, path) {
    const { lines, reason } = await this.#judge(projectId, written, docId, null)
    if (reason) return reason
    try {
      // Core compares the text again under the lock that it deletes with
      await this.editorController.promises.deleteEntityWithPath(
        projectId,
        fromRoot(path),
        'ai-assist',
        userId,
        { id: docId, hash: docHash(lines) }
      )
    } catch (err) {
      if (err.name !== 'UploadConflictError') throw err
      return 'edited'
    }
    return null
  }

  /** The files that a rewind would leave alone, for the check before it. */
  async #findSkipped(projectId, { files = {}, written }) {
    const entities = this.entityHandler?.getAllEntities
      ? listEntities(await this.entityHandler.getAllEntities(projectId))
      : null
    const skippedFiles = []
    for (const [path, info] of Object.entries(files)) {
      const targets = [
        [info.docId, info.isNew ? null : (info.originalContent ?? '')],
        ...(info.replacedBy ?? []).map(id => [id, null]),
        ...(info.others ?? []).map(other => [
          other.docId,
          other.originalContent,
        ]),
      ]
      for (let [docId, original] of targets) {
        // Older checkpoints have no ids
        docId ??= entities
          ? entities.find(item => item.path === path && item.kind === 'doc')?.id
          : await this.#resolveDocId(projectId, path)
        if (!docId) continue
        if (
          entities &&
          !entities.some(item => item.id === docId && item.kind === 'doc')
        ) {
          continue
        }
        let reason
        try {
          ;({ reason } = await this.#judge(projectId, written, docId, original))
        } catch {
          // Gone, so there is no text to keep
          continue
        }
        if (reason) {
          skippedFiles.push({ path, reason })
          break
        }
      }
    }
    return skippedFiles
  }

  /** Removes the folders the agent made that are empty now, deepest first. */
  async #removeFolders({ projectId, userId }, folderIds) {
    const depth = ({ path }) => path.split('/').length
    const folders = listEntities(
      await this.entityHandler.getAllEntities(projectId)
    )
      .filter(({ id, kind }) => kind === 'folder' && folderIds.includes(id))
      .sort((a, b) => depth(b) - depth(a))
    for (const { id, path } of folders) {
      try {
        // Core refuses a folder that is not empty
        await this.editorController.promises.deleteEntityWithPath(
          projectId,
          fromRoot(path),
          'ai-assist',
          userId,
          { id, hash: 'folder' }
        )
      } catch (err) {
        if (err.name !== 'UploadConflictError') {
          logger.warn({ err, projectId, path }, '[AiAssist] folder not removed')
        }
      }
    }
  }

  /**
   * Restores the files: deletes those the agent made, and gives the others
   * back their text and their path, wherever they are now.
   */
  async #restoreTracked(ids, { files, written }, restoredFiles, fail, skip) {
    const { projectId, userId } = ids
    const newIds = {}
    const editor = this.editorController.promises
    const load = async () =>
      listEntities(await this.entityHandler.getAllEntities(projectId))
    const entities = await load()
    const pending = new Map()
    for (const [path, info] of Object.entries(files)) {
      try {
        for (const { id, kind, path: current } of entities) {
          const isMade = info.docId
            ? id === info.docId
            : // Older checkpoints have no id, and the agent only makes documents
              kind === 'doc' && current === path && !hasEntry(files, id)
          if ((info.isNew && isMade) || info.replacedBy?.includes(id)) {
            if (kind !== 'doc') {
              await editor.deleteEntity(projectId, id, kind, 'ai-assist', userId)
              continue
            }
            const reason = await this.#deleteMade(ids, written, id, current)
            if (reason) skip(path, reason)
          }
        }
        for (const { docId, originalContent, kind } of info.others ?? []) {
          const other = entities.find(({ id }) => id === docId)
          if (other?.kind === 'doc') {
            const reason = await this.#restoreText(
              ids,
              written,
              docId,
              originalContent
            )
            if (reason) skip(path, reason)
          }
          // The path is the one of the first file, so this one has no place
          if (kind && other?.path !== path) {
            fail(path, new Error('A newer file from this path was not put back'))
          }
        }
        if (info.isNew) {
          if (!skip.has(path)) restoredFiles.push(path)
          continue
        }
        if (entities.some(({ id, kind }) => id === info.docId && kind === 'doc')) {
          const reason = await this.#restoreText(
            ids,
            written,
            info.docId,
            info.originalContent
          )
          // Left where it is, too
          if (reason) {
            skip(path, reason)
            continue
          }
        }
        pending.set(path, info)
      } catch (err) {
        fail(path, err)
      }
    }

    // A path can be taken by another of these files until that one has moved
    // back. One that is taken by anything else is never overwritten.
    let isStuck = false
    while (pending.size > 0 && !isStuck) {
      isStuck = true
      for (const [path, info] of pending) {
        try {
          const entities = await load()
          const entity = await this.#findEntity(projectId, entities, path, files)
          // One that was only edited stays where someone else moved it
          const isInPlace = entity && !info.kind
          const isTaken = entities.some(
            item => item.path === path && item !== entity
          )
          if (isTaken && !isInPlace) continue
          pending.delete(path)
          isStuck = false
          if (!entity && info.kind === 'file') {
            const { file } = await this.restoreFile(ids, path, info)
            newIds[info.docId] = String(file._id)
          } else if (!entity) {
            const { doc } = await editor.upsertDocWithPath(
              projectId,
              fromRoot(path),
              (info.originalContent ?? '').split('\n'),
              'ai-assist',
              userId,
              'new'
            )
            if (info.docId) newIds[info.docId] = String(doc._id)
          } else if (!isInPlace && entity.path !== path) {
            await moveFileTo(editor, { projectId, userId, entities }, entity, path)
          }
          restoredFiles.push(path)
        } catch (err) {
          pending.delete(path)
          fail(path, err)
        }
      }
      if (isStuck) {
        // When this fails, the files are reported as failed below
        isStuck = !(await this.#breakCycle(ids, pending).catch(() => false))
      }
    }
    for (const path of pending.keys()) {
      fail(path, new Error('Another file has this path now'))
    }
    if (Object.keys(newIds).length > 0) {
      await this.checkpointStore
        .saveNewIds(projectId, userId, newIds)
        .catch(err => logger.warn({ err, projectId }, '[AiAssist] failed to save the new ids of restored files'))
    }
  }

  /** Files that swapped their names wait for each other: moves one aside. */
  async #breakCycle(ids, pending) {
    const entities = listEntities(
      await this.entityHandler.getAllEntities(ids.projectId)
    )
    const waitingFor = path => {
      const { id } = entities.find(item => item.path === path) ?? {}
      return [...pending].find(([, info]) => info.docId === id)?.[0]
    }
    for (const start of pending.keys()) {
      const seen = new Set()
      let path = start
      while (path && !seen.has(path)) {
        seen.add(path)
        path = waitingFor(path)
      }
      if (path !== start) continue
      const entity = entities.find(item => item.path === start)
      await moveFileTo(
        this.editorController.promises,
        { ...ids, entities },
        entity,
        pathToWaitAt(entity, start)
      )
      return true
    }
    return false
  }

  async #restoreFile(ids, written, filePath, fileInfo, restoredFiles, skip) {
    const normalizedPath = normalizeProjectPath(filePath)
    if (!normalizedPath) throw new Error('invalid checkpoint path')
    const docId = await this.#resolveDocId(
      ids.projectId,
      normalizedPath,
      fileInfo.docId
    )

    if (fileInfo.isNew) {
      if (docId) {
        const reason = await this.#deleteMade(
          ids,
          written,
          docId,
          normalizedPath
        )
        if (reason) return skip(normalizedPath, reason)
      }
      restoredFiles.push(normalizedPath)
      return
    }

    if (docId && this.docUpdater?.setDocument) {
      const reason = await this.#restoreText(
        ids,
        written,
        docId,
        fileInfo.originalContent
      )
      if (reason) return skip(normalizedPath, reason)
    } else if (this.editorController?.promises?.upsertDocWithPath) {
      // The doc was deleted after the checkpoint: recreate it at its path.
      await this.editorController.promises.upsertDocWithPath(
        ids.projectId,
        fromRoot(normalizedPath),
        (fileInfo.originalContent ?? '').split('\n'),
        'ai-assist',
        ids.userId
      )
    } else {
      throw new Error('document no longer exists')
    }
    restoredFiles.push(normalizedPath)
  }

  check = async (req, res) => {
    if (!this.#checkEnabled(res)) return
    const ids = this.#ids(req, res)
    if (!ids) return

    const userMessageId = req.body?.userMessageId
    if (!isValidUserMessageId(userMessageId)) {
      return res.status(400).json({ error: 'Invalid or missing userMessageId' })
    }
    const userMessageIds = this.#userMessageIds(req)

    try {
      const checkpoint = await this.checkpointStore.getRewindCheckpoint(
        ids.projectId,
        ids.userId,
        ids.chatId,
        userMessageId,
        { userMessageIds }
      )

      if (!checkpoint) {
        return res.json({
          canRewind: false,
          filesChanged: [],
          insertions: 0,
          deletions: 0,
        })
      }

      let currentFiles = req.body?.currentFiles
      if (
        !currentFiles ||
        typeof currentFiles !== 'object' ||
        // Text alone does not show that a file was moved
        Object.values(checkpoint.files).some(isTracked)
      ) {
        currentFiles = await this.#fetchCurrentFiles(
          ids.projectId,
          checkpoint.files
        )
      }

      const skippedFiles = await this.#findSkipped(ids.projectId, checkpoint)

      const result = await this.checkpointStore.checkRewind(
        ids.projectId,
        ids.userId,
        ids.chatId,
        userMessageId,
        currentFiles,
        { userMessageIds, checkpoint, skippedFiles }
      )

      res.json(result)
    } catch (err) {
      logger.error(
        { err, projectId: ids.projectId, chatId: ids.chatId, userMessageId },
        '[AiAssist] check rewind failed'
      )
      res.status(500).json({ error: 'Failed to check rewind' })
    }
  }

  rewind = async (req, res) => {
    if (!this.#checkEnabled(res)) return
    const ids = this.#ids(req, res)
    if (!ids) return

    const userMessageId = req.body?.userMessageId
    if (!isValidUserMessageId(userMessageId)) {
      return res.status(400).json({ error: 'Invalid or missing userMessageId' })
    }

    const restoreCode = Boolean(req.body?.restoreCode)
    const restoreConversation = Boolean(req.body?.restoreConversation)
    const userMessageIds = this.#userMessageIds(req)

    try {
      const restoredFiles = []
      const failedFiles = []
      const skippedFiles = []

      if (restoreCode) {
        const checkpoint = await this.checkpointStore.getRewindCheckpoint(
          ids.projectId,
          ids.userId,
          ids.chatId,
          userMessageId,
          { userMessageIds }
        )

        const filePaths = Object.keys(checkpoint?.files || {})
        if (filePaths.length > 0) {
          await this.labelBeforeChange({
            projectId: ids.projectId,
            userId: ids.userId,
            kind: 'ai-rewind',
          })
        }

        const fail = (path, err) => {
          logger.warn(
            {
              err,
              projectId: ids.projectId,
              chatId: ids.chatId,
              userMessageId,
              path,
            },
            '[AiAssist] failed to restore file during rewind'
          )
          failedFiles.push({ path, error: err?.message || String(err) })
        }
        const skip = (path, reason) => {
          if (!skip.has(path)) skippedFiles.push({ path, reason })
        }
        skip.has = path => skippedFiles.some(file => file.path === path)

        const canTrack = Boolean(this.entityHandler?.getAllEntities)
        if (canTrack && filePaths.length > 0) {
          await this.#restoreTracked(
            ids,
            checkpoint,
            restoredFiles,
            fail,
            skip
          )
          if (checkpoint.folders?.length > 0) {
            await this.#removeFolders(ids, checkpoint.folders).catch(err =>
              logger.warn({ err, projectId: ids.projectId }, '[AiAssist] folders not removed')
            )
          }
        }

        for (const filePath of canTrack ? [] : filePaths) {
          try {
            await this.#restoreFile(
              ids,
              checkpoint.written,
              filePath,
              checkpoint.files[filePath],
              restoredFiles,
              skip
            )
          } catch (err) {
            fail(filePath, err)
          }
        }

        if (failedFiles.length > 0 && restoredFiles.length === 0) {
          return res
            .status(500)
            .json({ error: 'Failed to rewind', failedFiles, skippedFiles })
        }
      }

      let transcript = undefined
      if (restoreConversation) {
        const inclusive = req.body?.inclusive !== false
        const updatedChat = await this.chatHistoryStore.truncateChat(
          ids.projectId,
          ids.userId,
          ids.chatId,
          userMessageId,
          { inclusive }
        )
        if (updatedChat && Array.isArray(updatedChat.transcript)) {
          transcript = updatedChat.transcript
        } else {
          transcript = []
        }
      }

      const response = {
        success: true,
        restoredFiles,
        failedFiles,
        skippedFiles,
      }
      if (transcript !== undefined) {
        response.transcript = transcript
      }
      res.json(response)
    } catch (err) {
      logger.error(
        { err, projectId: ids.projectId, chatId: ids.chatId, userMessageId },
        '[AiAssist] rewind failed'
      )
      res.status(500).json({ error: 'Failed to rewind' })
    }
  }

  #chatExists(ids, chatId) {
    return this.chatHistoryStore
      .getChat(ids.projectId, ids.userId, chatId)
      .then(Boolean)
  }

  // The panel sends the save of a forked chat and its fork request together
  async #waitForChat(ids, chatId) {
    const deadline = Date.now() + this.forkWaitMs
    while (!(await this.#chatExists(ids, chatId))) {
      if (Date.now() >= deadline) return false
      await sleep(FORK_POLL_MS)
    }
    return true
  }

  fork = async (req, res) => {
    if (!this.#checkEnabled(res)) return
    const ids = this.#ids(req, res)
    if (!ids) return

    const targetChatId = req.body?.targetChatId
    if (!isValidChatId(targetChatId)) {
      return res.status(400).json({ error: 'Invalid target chat id' })
    }
    const userMessageIds = req.body?.userMessageIds
    if (!Array.isArray(userMessageIds)) {
      return res.status(400).json({ error: 'userMessageIds must be an array' })
    }

    try {
      // Checkpoints are only removed with their chat, so without one the
      // copies would stay for good, outside every limit on chats
      if (!(await this.#waitForChat(ids, targetChatId))) {
        return res.status(404).json({ error: 'Chat not found' })
      }
      const copied = await this.checkpointStore.copyCheckpoints(
        ids.projectId,
        ids.userId,
        ids.chatId,
        targetChatId,
        userMessageIds
      )
      // Deleted meanwhile, maybe before the last of the copies was written
      if (!(await this.#chatExists(ids, targetChatId))) {
        await this.checkpointStore.deleteChatCheckpoints(
          ids.projectId,
          ids.userId,
          targetChatId
        )
        return res.status(404).json({ error: 'Chat not found' })
      }
      res.json({ copied })
    } catch (err) {
      logger.error(
        { err, projectId: ids.projectId, chatId: ids.chatId, targetChatId },
        '[AiAssist] fork checkpoints failed'
      )
      res.status(500).json({ error: 'Failed to fork checkpoints' })
    }
  }
}

export default new AiAssistCheckpointController()
