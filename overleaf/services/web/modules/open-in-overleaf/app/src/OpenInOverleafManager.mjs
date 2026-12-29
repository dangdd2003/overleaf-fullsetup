import fs from 'node:fs'
import Path from 'node:path'
import { pipeline } from 'node:stream/promises'
import archiver from 'archiver'
import pLimit from 'p-limit'
import Settings from '@overleaf/settings'
import logger from '@overleaf/logger'
import DocumentHelper from '../../../../app/src/Features/Documents/DocumentHelper.mjs'
import ProjectCreationHandler from '../../../../app/src/Features/Project/ProjectCreationHandler.mjs'
import FileTypeManager from '../../../../app/src/Features/Uploads/FileTypeManager.mjs'
import ProjectUploadManager from '../../../../app/src/Features/Uploads/ProjectUploadManager.mjs'
import ProjectGetter from '../../../../app/src/Features/Project/ProjectGetter.mjs'
import ProjectOptionsHandler from '../../../../app/src/Features/Project/ProjectOptionsHandler.mjs'
import ProjectRootDocManager from '../../../../app/src/Features/Project/ProjectRootDocManager.mjs'
import ProjectDetailsHandler from '../../../../app/src/Features/Project/ProjectDetailsHandler.mjs'
import ProjectHelper from '../../../../app/src/Features/Project/ProjectHelper.mjs'
import RemoteFileFetcher from './RemoteFileFetcher.mjs'
import OpenInOverleafError from './OpenInOverleafError.mjs'

const ZIP_MAGIC = Buffer.from([0x50, 0x4b, 0x03, 0x04]) // "PK\x03\x04"
const IMPORT_TIMEOUT_MS = 120_000
const MAX_ACTIVE_IMPORTS = 4
let activeImports = 0

// A snippet without \documentclass is wrapped so the project compiles
const DOCUMENT_WRAPPER_HEAD = [
  '\\documentclass[12pt]{article}',
  '\\usepackage[english]{babel}',
  '\\usepackage{amsmath}',
  '\\IfFileExists{tikz.sty}{\\usepackage{tikz}}{}',
  '\\begin{document}',
]
const DOCUMENT_WRAPPER_TAIL = ['\\end{document}']

function prepareSnippet(content) {
  const normalised = content.replace(/\r\n/g, '\n')
  if (DocumentHelper.contentHasDocumentclass(normalised, normalised.length)) {
    return normalised
  }
  return [...DOCUMENT_WRAPPER_HEAD, normalised, ...DOCUMENT_WRAPPER_TAIL].join(
    '\n'
  )
}

async function looksLikeZip(path) {
  const file = await fs.promises.open(path)
  try {
    const magic = Buffer.alloc(4)
    await file.read(magic, 0, 4, 0)
    return magic.equals(ZIP_MAGIC)
  } finally {
    await file.close()
  }
}

// Without an explicit name, the archive's \title names the project
async function importZipFile(ownerId, projectName, zipPath, preserveName) {
  if (preserveName) {
    const { project } =
      await ProjectUploadManager.promises.createProjectFromZipArchiveWithName(
        ownerId,
        projectName,
        zipPath
      )
    return project
  }
  return await ProjectUploadManager.promises.createProjectFromZipArchive(
    ownerId,
    projectName,
    zipPath
  )
}

async function packFiles(files, path, signal) {
  const archive = archiver('zip')
  archive.on('warning', err => archive.destroy(err))
  const done = pipeline(
    archive,
    fs.createWriteStream(path, { flags: 'wx', mode: 0o600 }),
    { signal }
  )
  for (const file of files) archive.file(file.path, { name: file.name })
  archive.finalize().catch(err => archive.destroy(err))
  await done
}

async function stageFiles(params, dir, budget, signal) {
  const limit = pLimit(3)
  const group = new AbortController()
  const transfer = AbortSignal.any([signal, group.signal])
  const files = params.files.map((file, index) => ({
    ...file,
    path: Path.join(dir, String(index)),
  }))
  const pending = files.map(file =>
    limit(async () => {
      transfer.throwIfAborted()
      await RemoteFileFetcher.fetchToFile(file.url, file.path, budget, transfer)
      file.isZip = await looksLikeZip(file.path)
    })
  )
  try {
    await Promise.all(pending)
  } catch (err) {
    // Drain writers before removing the staging directory.
    group.abort(err)
    await Promise.allSettled(pending)
    throw err
  }
  if (params.source === 'zip_uri' && !files[0].isZip)
    throw new OpenInOverleafError('not_zip')
  if (files.length === 1 && files[0].isZip) return { archive: files[0].path }
  if (files.some(file => file.isZip))
    throw new OpenInOverleafError('zip_not_alone')
  if (files.length === 1 && /\.tex$/i.test(files[0].name)) {
    const { name, path } = files[0]
    const { binary, encoding } = await FileTypeManager.promises.getType(
      name,
      path
    )
    if (!binary)
      return {
        snippet: await fs.promises.readFile(path, { encoding, signal }),
        name,
      }
  }
  const archive = Path.join(dir, 'project.zip')
  await packFiles(files, archive, signal)
  return { archive }
}

async function applyOptions(project, params) {
  if (params.mainDocument) {
    try {
      await ProjectRootDocManager.promises.setRootDocFromName(
        project._id,
        params.mainDocument
      )
    } catch (err) {
      logger.warn(
        { err, projectId: project._id, mainDocument: params.mainDocument },
        'open-in-overleaf: failed to set main document'
      )
    }
  }
  if (params.engine) {
    const compiler = ProjectHelper.compilerFromV1Engine(params.engine)
    if (compiler) {
      try {
        const current = await ProjectGetter.promises.getProject(project._id, {
          compiler: 1,
        })
        if (current.compiler === 'typst') {
          // the main document is a .typ file, which no LaTeX engine reads
          project.compiler = 'typst'
          return
        }
        await ProjectOptionsHandler.promises.setCompiler(project._id, compiler)
        project.compiler = compiler
      } catch (err) {
        logger.warn(
          { err, projectId: project._id, engine: params.engine },
          'open-in-overleaf: failed to set compiler'
        )
      }
    }
  }
}

// Stage and validate before committing. Once the native project writer starts,
// let it finish or roll back rather than racing its writes with cleanup.
async function createProject(params, ownerId, defaultName, clientSignal) {
  if (activeImports >= MAX_ACTIVE_IMPORTS) throw new OpenInOverleafError('busy')
  const deadline = AbortSignal.timeout(IMPORT_TIMEOUT_MS)
  const signal = clientSignal
    ? AbortSignal.any([clientSignal, deadline])
    : deadline
  const budget = { remaining: Settings.maxUploadSize }
  let dir
  activeImports++
  try {
    signal.throwIfAborted()
    const name = ProjectDetailsHandler.fixProjectName(
      params.projectName || defaultName
    )
    let staged
    if (params.files.length) {
      dir = await fs.promises.mkdtemp(
        Path.join(Settings.path.dumpFolder, 'open-in-overleaf-')
      )
      staged = await stageFiles(params, dir, budget, signal)
    } else {
      budget.remaining -= Buffer.byteLength(params.snippet)
      staged = { snippet: params.snippet }
    }
    signal.throwIfAborted()
    let project
    if (staged.archive) {
      project = await importZipFile(
        ownerId,
        name,
        staged.archive,
        Boolean(params.projectName)
      )
    } else {
      const text = prepareSnippet(staged.snippet)
      if (budget.remaining < 0 || text.length >= Settings.max_doc_length)
        throw RemoteFileFetcher.tooLarge()
      if (!FileTypeManager.isEditable(text))
        throw new OpenInOverleafError('invalid_input')
      project = await ProjectCreationHandler.promises.createProjectFromSnippet(
        ownerId,
        name,
        text.split('\n'),
        staged.name
      )
    }
    await applyOptions(project, params)
    return { project, bytes: Settings.maxUploadSize - budget.remaining }
  } catch (err) {
    if (deadline.aborted) throw new OpenInOverleafError('deadline')
    throw err
  } finally {
    activeImports--
    if (dir) await fs.promises.rm(dir, { recursive: true, force: true })
  }
}

export default { createProject, prepareSnippet }
