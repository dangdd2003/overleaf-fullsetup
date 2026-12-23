// app/src/SyncFileOps.mjs
import fs from 'node:fs/promises'
import path from 'node:path'
import EditorController from '../../../../app/src/Features/Editor/EditorController.mjs'
import FileTypeManager from '../../../../app/src/Features/Uploads/FileTypeManager.mjs'
import Errors from '../../../../app/src/Features/Errors/Errors.js'
import SyncEngine from './SyncEngine.mjs'
import ProjectContentIO, { docHash } from './ProjectContentIO.mjs'
import { classifyText, classifySyncEntry, overleafRejects } from './Exclusions.mjs'

// ctx: { source, codePrefix }. source tags the editor changes; codePrefix names
// the warning codes ('github' gives 'github_symlink_error'). Both come from the
// provider, so this module carries no provider name. ctx.written, when given, is
// a Map filled with the content hash of every document written, by document id.

// On import there is no prior snapshot. Only create files in the blank
// project; never overwrite a path added while the clone was downloading.
function expectedTarget(ctx, relPath) {
  return ctx.expected?.get(relPath) ?? 'new'
}

function _deepestFirst(paths) {
  return [...paths].sort(
    (a, b) =>
      b.split('/').length - a.split('/').length || b.length - a.length
  )
}

// Text that Overleaf stores as a doc has to be written as one: a doc is never
// replaced by a binary file.
async function _textType(relPath, fsPath, target) {
  if (classifyText(relPath)) return { text: true, encoding: 'utf8' }
  const { binary, encoding } = await FileTypeManager.promises.getType(
    relPath,
    fsPath,
    target.hash?.startsWith('doc:') ? 'doc' : null
  )
  return { text: !binary, encoding }
}

async function _upsertFromRepo(projectId, userId, repoDir, relPath, warnings, symlinkPaths, ctx) {
  const resolvedRepoDir = path.resolve(repoDir)
  const absPath = path.join(repoDir, relPath)
  const resolvedAbsPath = path.resolve(absPath)
  if (!resolvedAbsPath.startsWith(resolvedRepoDir + path.sep)) {
    warnings.push({ path: relPath, code: 'invalid_path' })
    return
  }

  let current = resolvedRepoDir
  let stat = null
  for (const segment of path.relative(resolvedRepoDir, resolvedAbsPath).split(path.sep)) {
    if (!segment) continue
    current = path.join(current, segment)
    if (symlinkPaths.has(path.relative(resolvedRepoDir, current).split(path.sep).join('/'))) {
      warnings.push({ path: relPath, code: `${ctx.codePrefix}_symlink_error` })
      return
    }
    const segStat = await fs.lstat(current).catch(err => {
      if (err?.code === 'ENOENT' || err?.code === 'ENOTDIR') return null
      throw err
    })
    if (!segStat) {
      stat = null
      break
    }
    if (segStat.isSymbolicLink()) {
      warnings.push({ path: relPath, code: `${ctx.codePrefix}_symlink_error` })
      return
    }
    stat = segStat
  }

  // A submodule is an empty directory: Overleaf has nothing to store for it
  if (stat?.isDirectory()) {
    warnings.push({ path: relPath, code: `${ctx.codePrefix}_submodule_error` })
    return
  }

  let fsPath = absPath
  let tmpDir = null
  if (!stat) {
    // not present in the working tree — stage a copy from git
    const staged = await SyncEngine.promises.writeFileFromRepo(repoDir, relPath)
    fsPath = staged.tmpPath
    tmpDir = staged.tmpDir
  }
  try {
    const effectiveStat =
      stat || (await fs.lstat(fsPath).catch(() => null))
    const symlinkTarget = effectiveStat?.isSymbolicLink()
      ? await fs.readlink(fsPath)
      : null
    const verdict = classifySyncEntry(relPath, {
      sizeBytes: effectiveStat?.size,
      symlinkTarget,
      codePrefix: ctx.codePrefix,
    })
    if (verdict.verdict === 'skip') {
      warnings.push({ path: relPath, code: verdict.code })
      return
    }
    const target = expectedTarget(ctx, relPath)
    const { text, encoding } = await _textType(relPath, fsPath, target)
    if (text) {
      const content = await fs.readFile(fsPath, encoding)
      const lines = content.split(/\r\n|\n|\r/)
      if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop()
      const result = await EditorController.promises.upsertDocWithPath(
        projectId,
        relPath,
        lines,
        ctx.source,
        userId,
        target
      )
      if (result?.doc) ctx.written?.set(String(result.doc._id), docHash(lines))
    } else {
      await EditorController.promises.upsertFileWithPath(
        projectId,
        relPath,
        fsPath,
        null,
        ctx.source,
        userId,
        target
      )
    }
  } finally {
    if (tmpDir) await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {})
  }
}

// A name Overleaf refuses is skipped with a warning and never fails the sync:
// a failure here would repeat on every later pull and block the project.
async function _upsertOrWarn(projectId, userId, repoDir, relPath, warnings, symlinkPaths, ctx) {
  try {
    await _upsertFromRepo(projectId, userId, repoDir, relPath, warnings, symlinkPaths, ctx)
  } catch (err) {
    if (_isEditConflict(err)) {
      warnings.push({ path: relPath, code: 'edited_during_sync' })
      return
    }
    if (!(err instanceof Errors.InvalidNameError)) throw err
    warnings.push({ path: relPath, code: `${ctx.codePrefix}_invalid_name_error` })
  }
}

// The editor changed or removed the path after the snapshot. Its version wins:
// the path is skipped like planRemoteApply's skips and the next push sends it.
function _isEditConflict(err) {
  return err instanceof Errors.UploadConflictError || err instanceof Errors.NotFoundError
}

async function applyChangeSet(projectId, userId, repoDir, changes, ctx) {
  const warnings = []

  const deletions = changes.filter(c => c.type === 'D').map(c => c.path)
  const renameSources = changes.filter(c => c.type === 'R').map(c => c.oldPath)
  for (const delPath of _deepestFirst([...deletions, ...renameSources])) {
    // Overleaf never held a name it rejects, so there is nothing to delete
    if (overleafRejects(delPath)) {
      warnings.push({ path: delPath, code: `${ctx.codePrefix}_invalid_name_error` })
      continue
    }
    try {
      await EditorController.promises.deleteEntityWithPath(projectId, delPath, ctx.source, userId, expectedTarget(ctx, delPath))
    } catch (err) {
      if (!_isEditConflict(err)) throw err
      warnings.push({ path: delPath, code: 'edited_during_sync' })
    }
  }

  const upserts = changes.filter(c => ['A', 'M', 'R'].includes(c.type))
  // Only upserts read the index, so a delete-only change set skips the git call
  const symlinkPaths =
    upserts.length > 0 ? await SyncEngine.promises.getSymlinkPaths(repoDir) : new Set()
  for (const change of upserts) {
    await _upsertOrWarn(projectId, userId, repoDir, change.path, warnings, symlinkPaths, ctx)
  }

  return warnings
}

async function applyImportTree(projectId, userId, repoDir, ctx) {
  const warnings = []
  const symlinkPaths = await SyncEngine.promises.getSymlinkPaths(repoDir)
  const tree = await ProjectContentIO.promises.readProjectTree(repoDir, symlinkPaths)
  for (const entry of tree) {
    const verdict = classifySyncEntry(entry.relPath, {
      sizeBytes: entry.sizeBytes,
      symlinkTarget: entry.symlinkTarget,
      isSymlink: entry.isSymlink,
      codePrefix: ctx.codePrefix,
    })
    if (verdict.verdict === 'skip') {
      warnings.push({ path: entry.relPath, code: verdict.code })
      continue
    }
    await _upsertOrWarn(projectId, userId, repoDir, entry.relPath, warnings, symlinkPaths, ctx)
  }
  return warnings
}

const SyncFileOps = {
  promises: { applyChangeSet, applyImportTree },
}

export default SyncFileOps
