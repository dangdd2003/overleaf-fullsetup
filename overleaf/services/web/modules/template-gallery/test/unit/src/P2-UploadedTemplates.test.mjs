import fs from 'node:fs'
import os from 'node:os'
import Path from 'node:path'
import { Readable } from 'node:stream'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

vi.mock('../../../../../app/src/infrastructure/RedisWrapper.mjs', () => ({
  default: {
    client: () => ({
      on: () => {},
      once: () => {},
      disconnect: async () => {},
      quit: async () => {},
      defineCommand: () => {},
    }),
    cleanupTestRedis: async () => {},
  },
}))

import { db, ObjectId } from '../../../../../app/src/infrastructure/mongodb.mjs'
import { setCollectionOverrideForTests } from '../../../app/src/persistence/Collections.mjs'
import PublishService from '../../../app/src/publish/PublishService.mjs'
import PublishSettings from '../../../app/src/publish/PublishSettings.mjs'
import TemplateFiles from '../../../app/src/publish/TemplateFiles.mjs'
import TemplateStorage from '../../../app/src/publish/TemplateStorage.mjs'
import TemplateUploads from '../../../app/src/publish/TemplateUploads.mjs'
import ProjectUploadManager from '../../../../../app/src/Features/Uploads/ProjectUploadManager.mjs'
import ProjectRootDocManager from '../../../../../app/src/Features/Project/ProjectRootDocManager.mjs'
import ProjectEntityHandler from '../../../../../app/src/Features/Project/ProjectEntityHandler.mjs'
import ProjectOptionsHandler from '../../../../../app/src/Features/Project/ProjectOptionsHandler.mjs'
import ProjectDeleter from '../../../../../app/src/Features/Project/ProjectDeleter.mjs'
import CompileManager from '../../../../../app/src/Features/Compile/CompileManager.mjs'
import ClsiManager from '../../../../../app/src/Features/Compile/ClsiManager.mjs'
import { InvalidZipFileError } from '../../../../../app/src/Features/Uploads/ArchiveErrors.mjs'
import { FakeCollection } from './support/FakeCollection.mjs'

const OWNER = '5f0000000000000000000001'
const OTHER = '5f0000000000000000000002'
const ADMIN = '5f0000000000000000000003'
const TEMPORARY_PROJECT = '5f00000000000000000000bb'

const FIELDS = {
  title: 'Report',
  author: 'Ada',
  description: '',
  license: 'cc_by_4.0',
  category: '',
}

const MAIN = ['\\documentclass{article}', '\\title{Lab report}', '\\begin{document}', '\\end{document}']

function failure(promise) {
  return promise.then(
    () => {
      throw new Error('expected a rejection')
    },
    err => err
  )
}

describe('Uploaded templates', () => {
  let uploads
  let dir
  let zip
  let limitBytes

  const upload = (options = {}) =>
    TemplateUploads.createFromZip({
      userId: OWNER,
      isAdmin: false,
      name: 'report',
      path: zip,
      ...options,
    })

  const publish = (template, options = {}) =>
    PublishService.publishUpload({
      token: template.token,
      userId: OWNER,
      isAdmin: false,
      fields: FIELDS,
      expectedVersion: template.version,
      ...options,
    })

  const adminSets = features =>
    db.users.findOne.mockResolvedValue({
      featuresOverrides: [{ note: 'admin-panel', features }],
    })

  beforeEach(async () => {
    uploads = new FakeCollection()
    setCollectionOverrideForTests({
      templateGalleryUploads: uploads,
      templateGalleryItems: new FakeCollection(),
      templateGalleryConfig: new FakeCollection(),
      templateGalleryTags: new FakeCollection(),
    })
    PublishSettings.resetForTests()
    await PublishSettings.save({ allowUserSubmissions: true })

    dir = fs.mkdtempSync(Path.join(os.tmpdir(), 'tg-upload-test-'))
    zip = Path.join(dir, 'upload.zip')
    fs.writeFileSync(zip, 'zip')

    vi.spyOn(db.users, 'findOne').mockResolvedValue(null)
    limitBytes = 100_000
    vi.spyOn(TemplateStorage, 'getStorage').mockImplementation(async owner => ({
      usedBytes: await TemplateStorage.getUsedBytes(owner),
      limitBytes,
    }))
    vi.spyOn(ProjectUploadManager.promises, 'createProjectFromZipArchive').mockResolvedValue({
      _id: TEMPORARY_PROJECT,
      compiler: 'pdflatex',
    })
    vi.spyOn(ProjectRootDocManager.promises, 'ensureRootDocumentIsValid').mockResolvedValue({
      rootResourcePath: '/main.tex',
    })
    vi.spyOn(ProjectEntityHandler.promises, 'getAllDocs').mockResolvedValue({
      '/main.tex': { lines: MAIN },
    })
    vi.spyOn(ProjectOptionsHandler.promises, 'setCompiler').mockResolvedValue()
    vi.spyOn(ProjectDeleter.promises, 'deleteProject').mockResolvedValue()
    vi.spyOn(ProjectDeleter.promises, 'expireDeletedProject').mockResolvedValue()
    vi.spyOn(CompileManager.promises, 'compile').mockImplementation(async (id, user, options) => {
      options.onCompileSnapshot({
        docs: { '/main.tex': { lines: MAIN } },
        files: {},
        historyId: 'history',
        rootResourcePath: 'main.tex',
        compiler: 'pdflatex',
        imageName: null,
      })
      return { status: 'success', outputFiles: [{ path: 'output.pdf', build: 'build' }] }
    })
    vi.spyOn(ClsiManager.promises, 'getOutputFileStream').mockImplementation(async () =>
      Readable.from([Buffer.from('%PDF-1.5 test')])
    )
    vi.spyOn(TemplateFiles, 'upload').mockResolvedValue()
    vi.spyOn(TemplateFiles, 'downloadTo').mockResolvedValue()
    vi.spyOn(TemplateFiles, 'removeVersion').mockResolvedValue()
  })

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true })
    setCollectionOverrideForTests(null)
    vi.restoreAllMocks()
  })

  it('has no limit unless an admin set one for the user', async () => {
    TemplateStorage.getStorage.mockRestore()
    const owner = new ObjectId(OWNER)
    expect(await TemplateStorage.getStorage(owner)).toEqual({ usedBytes: 0, limitBytes: null })
    adminSets({ templateStorage: 3 })
    expect(await TemplateStorage.getStorage(owner)).toEqual({
      usedBytes: 0,
      limitBytes: 3 * 1024 * 1024,
    })
  })

  it('lets a user whose publishing is off only take templates out', async () => {
    const waiting = await upload()
    const listed = await upload()
    await publish(listed)
    await PublishService.approve(listed.token, ADMIN, listed.version)
    adminSets({ templatePublishing: false })

    for (const isAdmin of [false, true]) {
      expect(await PublishService.ownPublishMode({ userId: OWNER, isAdmin })).toBe(null)
      expect(await failure(upload({ isAdmin }))).toMatchObject({ code: 'submissions_disabled' })
      expect(await failure(publish(waiting, { isAdmin }))).toMatchObject({
        code: 'submissions_disabled',
      })
    }
    const byToken = token => uploads.docs.find(doc => doc.token === token)
    expect(byToken(listed.token).state).toBe('published')
    await PublishService.withdrawOwn({
      token: listed.token,
      userId: OWNER,
      expectedVersion: listed.version,
    })
    expect(byToken(listed.token).state).toBe('unpublished')
    await PublishService.removeOwn({
      token: waiting.token,
      userId: OWNER,
      expectedVersion: waiting.version,
    })
    expect(byToken(waiting.token)).toBe(undefined)
  })

  it('does not open submissions that are off for everyone', async () => {
    await PublishSettings.save({ allowUserSubmissions: false })
    adminSets({ templatePublishing: true })
    expect(await PublishService.ownPublishMode({ userId: OWNER, isAdmin: false })).toBe(null)
  })

  it('stores the ZIP as an unsubmitted template and leaves no project behind', async () => {
    const template = await upload()
    expect(template).toMatchObject({
      state: 'uploaded',
      title: 'Lab report',
      source: 'upload',
      project: null,
      deletable: true,
      version: 1,
    })
    expect(template.size).toBeGreaterThan(0)
    expect(await TemplateStorage.getUsedBytes(new ObjectId(OWNER))).toBe(template.size)
    expect(ProjectDeleter.promises.deleteProject).toHaveBeenCalledWith(TEMPORARY_PROJECT)
    expect(ProjectDeleter.promises.expireDeletedProject).toHaveBeenCalledWith(TEMPORARY_PROJECT)
    // Nothing for the admins to review yet
    expect((await PublishService.listForAdmin({ filter: 'review' })).total).toBe(0)
    expect(await failure(PublishService.approve(template.token, ADMIN, 1))).toMatchObject({
      code: 'invalid_state',
    })
  })

  it('refuses an upload over the storage limit, before and after the compile', async () => {
    limitBytes = 2
    expect(await failure(upload())).toMatchObject({ code: 'template_storage_full', status: 409 })
    expect(ProjectUploadManager.promises.createProjectFromZipArchive).not.toHaveBeenCalled()

    limitBytes = 10
    expect(await failure(upload())).toMatchObject({ code: 'template_storage_full' })
    expect(ProjectDeleter.promises.deleteProject).toHaveBeenCalledTimes(1)
    expect(TemplateFiles.upload).not.toHaveBeenCalled()
    expect(uploads.docs).toHaveLength(0)
  })

  it('refuses uploads while submissions are off, except from admins', async () => {
    await PublishSettings.save({ allowUserSubmissions: false })
    expect(await failure(upload())).toMatchObject({ code: 'submissions_disabled' })
    expect(await upload({ userId: ADMIN, isAdmin: true })).toMatchObject({ state: 'uploaded' })
  })

  it('reports a broken ZIP and a project that does not compile, and removes the project', async () => {
    CompileManager.promises.compile.mockResolvedValueOnce({ status: 'failure' })
    expect(await failure(upload())).toMatchObject({ code: 'upload_compile_failed', status: 422 })
    ProjectRootDocManager.promises.ensureRootDocumentIsValid.mockResolvedValueOnce(null)
    expect(await failure(upload())).toMatchObject({
      code: 'upload_compile_failed',
      messageKey: 'no_main_document_found',
    })
    expect(ProjectDeleter.promises.deleteProject).toHaveBeenCalledTimes(2)

    ProjectUploadManager.promises.createProjectFromZipArchive.mockRejectedValueOnce(
      new InvalidZipFileError()
    )
    expect(await failure(upload())).toMatchObject({
      code: 'invalid_zip',
      messageKey: 'invalid_zip_file',
    })
    expect(uploads.docs).toHaveLength(0)
  })

  it('goes through review again after its owner unpublished it', async () => {
    const template = await upload()
    const { token } = template
    const first = await publish(template)
    expect(first).toMatchObject({ mode: 'review', template: { state: 'pending', title: 'Report' } })
    expect(await failure(publish(first.template))).toMatchObject({ code: 'invalid_state' })
    await PublishService.approve(token, ADMIN, 1)

    const own = { token, userId: OWNER, expectedVersion: 1 }
    const { template: withdrawn } = await PublishService.withdrawOwn(own)
    expect(withdrawn).toMatchObject({ state: 'unpublished', review: { state: 'withdrawn' } })

    // The new submission has its own version: approving the old one is refused
    const second = await publish(withdrawn)
    expect(second.template).toMatchObject({ state: 'pending', version: 2 })
    expect(TemplateFiles.removeVersion).toHaveBeenLastCalledWith(expect.anything(), 1)
    expect(await failure(PublishService.approve(token, ADMIN, 1))).toMatchObject({ status: 409 })
    await PublishService.approve(token, ADMIN, 2)
    expect(uploads.docs[0].state).toBe('published')
  })

  it('publishes directly for an admin', async () => {
    const template = await upload({ userId: ADMIN, isAdmin: true })
    const result = await publish(template, { userId: ADMIN, isAdmin: true })
    expect(result).toMatchObject({ mode: 'direct', template: { state: 'published' } })
  })

  it('lets only its owner publish, unpublish, read or delete it', async () => {
    const template = await upload()
    const other = { token: template.token, userId: OTHER, expectedVersion: 1 }
    const notFound = { code: 'template_not_found', status: 404 }
    expect(await failure(publish(template, { userId: OTHER }))).toMatchObject(notFound)
    expect(await failure(PublishService.withdrawOwn(other))).toMatchObject(notFound)
    expect(await failure(PublishService.removeOwn(other))).toMatchObject(notFound)
    expect(
      await failure(PublishService.ownFile({ ...other, version: 1, format: 'pdf' }))
    ).toMatchObject(notFound)
    expect(await PublishService.listOwn(OTHER)).toEqual([])

    await PublishService.removeOwn({ ...other, userId: OWNER })
    expect(uploads.docs).toHaveLength(0)
    expect(await TemplateStorage.getUsedBytes(new ObjectId(OWNER))).toBe(0)
  })

  it('removes the unlisted uploads of a deleted account', async () => {
    const listed = await upload()
    await publish(listed)
    await PublishService.approve(listed.token, ADMIN, 1)
    await upload()
    await PublishService.removeUnlistedUploads(OWNER)
    expect(uploads.docs.map(doc => doc.token)).toEqual([listed.token])
  })

  it('marks the temporary project so that the user does not see it', async () => {
    await upload()
    expect(ProjectUploadManager.promises.createProjectFromZipArchive).toHaveBeenCalledWith(
      OWNER,
      'report',
      zip,
      { temporaryTemplateImport: true }
    )
  })

  it('removes the uploaded row before its files when a step after the insert fails', async () => {
    const rowsWhenFilesRemoved = []
    TemplateFiles.removeVersion.mockImplementation(async () => {
      rowsWhenFilesRemoved.push(uploads.docs.length)
    })
    vi.spyOn(TemplateStorage, 'getUsedBytes')
      .mockResolvedValueOnce(0)
      .mockRejectedValueOnce(new Error('recount failed'))
    expect(await failure(upload())).toMatchObject({ message: 'recount failed' })
    expect(uploads.docs).toHaveLength(0)
    expect(rowsWhenFilesRemoved).toEqual([0])
  })

  it('removes the leftover temporary projects older than an hour and keeps going after a failure', async () => {
    const stale = ObjectId.createFromTime(Math.floor((Date.now() - 2 * 3600_000) / 1000))
    const other = ObjectId.createFromTime(Math.floor((Date.now() - 3 * 3600_000) / 1000))
    const find = vi
      .spyOn(db.projects, 'find')
      .mockReturnValue({ toArray: async () => [{ _id: stale }, { _id: other }] })
    ProjectDeleter.promises.deleteProject.mockRejectedValueOnce(new Error('busy'))
    await TemplateUploads.removeLeftoverImports()
    const [filter] = find.mock.calls[0]
    expect(filter.temporaryTemplateImport).toBe(true)
    expect(filter._id.$lt.getTimestamp().getTime()).toBeLessThanOrEqual(Date.now() - 3600_000)
    expect(ProjectDeleter.promises.deleteProject).toHaveBeenCalledWith(stale)
    expect(ProjectDeleter.promises.deleteProject).toHaveBeenCalledWith(other)
  })

  it('copies no files when the tags of an update cannot be read', async () => {
    const template = await upload()
    await publish(template)
    await PublishService.approve(template.token, ADMIN, 1)
    const { template: withdrawn } = await PublishService.withdrawOwn({
      token: template.token,
      userId: OWNER,
      expectedVersion: 1,
    })
    setCollectionOverrideForTests({
      templateGalleryUploads: uploads,
      templateGalleryItems: new FakeCollection(),
      templateGalleryConfig: new FakeCollection(),
      templateGalleryTags: {
        findOne: async () => {
          throw new Error('tags unavailable')
        },
      },
    })
    TemplateFiles.upload.mockClear()
    expect(
      await failure(publish(withdrawn, { fields: { ...FIELDS, category: 'thesis' } }))
    ).toMatchObject({ message: 'tags unavailable' })
    expect(TemplateFiles.upload).not.toHaveBeenCalled()
    expect(uploads.docs[0].lastVersion).toBe(1)
  })

  it('copies no files when the recent order cannot be read', async () => {
    const template = await upload()
    await publish(template)
    await PublishService.approve(template.token, ADMIN, 1)
    const { template: withdrawn } = await PublishService.withdrawOwn({
      token: template.token,
      userId: OWNER,
      expectedVersion: 1,
    })
    const findOne = uploads.findOne.bind(uploads)
    vi.spyOn(uploads, 'findOne').mockImplementation(async (filter, opts) => {
      if (filter.recentOrder) throw new Error('order unavailable')
      return findOne(filter, opts)
    })
    TemplateFiles.upload.mockClear()
    expect(await failure(publish(withdrawn))).toMatchObject({ message: 'order unavailable' })
    expect(TemplateFiles.upload).not.toHaveBeenCalled()
    expect(uploads.docs[0].lastVersion).toBe(1)
  })
})
