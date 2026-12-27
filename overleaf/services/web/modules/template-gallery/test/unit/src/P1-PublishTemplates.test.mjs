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

import Settings from '@overleaf/settings'
import { db, ObjectId } from '../../../../../app/src/infrastructure/mongodb.mjs'
import { setCollectionOverrideForTests } from '../../../app/src/persistence/Collections.mjs'
import PublishService from '../../../app/src/publish/PublishService.mjs'
import PublishSettings from '../../../app/src/publish/PublishSettings.mjs'
import TemplateFiles from '../../../app/src/publish/TemplateFiles.mjs'
import GalleryReadService from '../../../app/src/services/GalleryReadService.mjs'
import ProjectGetter from '../../../../../app/src/Features/Project/ProjectGetter.mjs'
import CompileManager from '../../../../../app/src/Features/Compile/CompileManager.mjs'
import HistoryManager from '../../../../../app/src/Features/History/HistoryManager.mjs'
import UserGetter from '../../../../../app/src/Features/User/UserGetter.mjs'
import ZipInspector from '../../../app/src/zip/ZipInspector.mjs'
import ClsiManager from '../../../../../app/src/Features/Compile/ClsiManager.mjs'
import { FakeCollection } from './support/FakeCollection.mjs'

const OWNER = '5f0000000000000000000001'
const OTHER = '5f0000000000000000000002'
const ADMIN = '5f0000000000000000000003'
const PROJECT = '5f00000000000000000000aa'
const BUILD = '18f1c8d3e2a-1b2c3d4e5f6a7b8c'

const FIELDS = {
  title: '  My   Thesis  ',
  author: 'Ada',
  description: 'A thesis template.',
  license: 'cc_by_4.0',
  category: 'thesis',
}

let uploads
let items
let projects

// The error a promise rejects with (chai's rejects matcher is not used here)
function failure(promise) {
  return promise.then(
    () => {
      throw new Error('expected a rejection')
    },
    err => err
  )
}
let config
let pdfBody

function publish({ userId = OWNER, isAdmin = false, fields = FIELDS } = {}) {
  return PublishService.publishFromProject({
    projectId: PROJECT,
    userId,
    isAdmin,
    fields,
    expectedVersion: uploads.docs[0]?.draft?.version ?? uploads.docs[0]?.version ?? 0,
  })
}

describe('Publishing templates from projects', () => {
  beforeEach(() => {
    uploads = new FakeCollection()
    items = new FakeCollection([{ token: 'mirroredaaaa', recentOrder: 41, state: 'published' }])
    config = new FakeCollection()
    setCollectionOverrideForTests({
      templateGalleryUploads: uploads,
      templateGalleryItems: items,
      templateGalleryConfig: config,
      templateGalleryTags: new FakeCollection([
        { _id: 'thesis', canonicalTitle: 'Theses' },
      ]),
    })
    PublishSettings.resetForTests()
    pdfBody = '%PDF-1.5 test'

    vi.spyOn(db.users, 'findOne').mockResolvedValue(null)
    projects = [{ _id: PROJECT, name: 'Thesis project' }]
    vi.spyOn(db.projects, 'find').mockImplementation(() => ({
      toArray: async () => projects,
    }))
    vi.spyOn(ProjectGetter.promises, 'getProject').mockResolvedValue({
      _id: PROJECT,
      name: 'Thesis project',
      owner_ref: OWNER,
      rootDoc_id: 'rootdoc',
      compiler: 'xelatex',
      imageName: 'texlive/texlive:2025',
    })
    vi.spyOn(UserGetter.promises, 'getUsers').mockResolvedValue([])
    vi.spyOn(CompileManager.promises, 'compile').mockImplementation(async (id, user, options) => {
      options.onCompileSnapshot({
        docs: { '/main.tex': { lines: ['\\documentclass{article}', '\\begin{document}', '\\end{document}'] } },
        files: { '/figure.png': { hash: 'hash-at-compile' } },
        historyId: 'history',
        rootResourcePath: 'main.tex', compiler: 'xelatex', imageName: 'texlive/texlive:2025',
      })
      return { status: 'success', outputFiles: [{ path: 'output.pdf', build: BUILD }] }
    })
    vi.spyOn(HistoryManager.promises, 'requestBlob').mockImplementation(async () => ({
      stream: Readable.from([Buffer.from('figure')]),
    }))
    vi.spyOn(ClsiManager.promises, 'getOutputFileStream').mockImplementation(
      async () => Readable.from([Buffer.from(pdfBody)])
    )
    vi.spyOn(TemplateFiles, 'upload').mockResolvedValue()
    vi.spyOn(TemplateFiles, 'removeVersion').mockResolvedValue()
  })

  afterEach(() => {
    setCollectionOverrideForTests(null)
    vi.restoreAllMocks()
  })

  it('validates the publish form', () => {
    expect(PublishService.parseFields(FIELDS)).toEqual({
      title: 'My Thesis',
      author: 'Ada',
      description: 'A thesis template.',
      license: 'cc_by_4.0',
      category: 'thesis',
    })
    expect(() => PublishService.parseFields({ ...FIELDS, title: ' ' })).toThrow(
      expect.objectContaining({ code: 'invalid_title' })
    )
    expect(() => PublishService.parseFields({ ...FIELDS, license: 'gpl' })).toThrow(
      expect.objectContaining({ code: 'invalid_license' })
    )
    expect(() => PublishService.parseFields({ ...FIELDS, category: 'nope' })).toThrow(
      expect.objectContaining({ code: 'invalid_category' })
    )
    expect(PublishService.slugify('Thèse de Doctorat!')).toBe('these-de-doctorat')
    expect(PublishService.slugify('!!!')).toBe('template')
  })

  it('moves the template to the new owner when its project changes owner', async () => {
    Settings.enableTemplateGallery = true
    await publish({ isAdmin: true, userId: ADMIN })
    const [doc] = uploads.docs
    doc.state = 'unpublished'
    doc.sourceProjectId = new ObjectId(PROJECT)
    const seenBy = id => GalleryReadService.getItemByToken(doc.token, { viewerId: new ObjectId(id) })
    const { default: module } = await import('../../../index.mjs')
    await module.hooks.promises.projectOwnershipTransferred(PROJECT, OWNER, OTHER)
    expect(await seenBy(OTHER)).not.toBeNull()
    expect(await seenBy(OWNER)).toBeNull()
  })

  it('lets an admin publish directly, listed above the mirrored items', async () => {
    const { mode, template } = await publish({ userId: ADMIN, isAdmin: true })
    expect(mode).toBe('direct')
    expect(template.state).toBe('published')
    expect(template.href).toMatch(/^\/latex\/templates\/my-thesis\/[a-z]{12}$/)
    expect(TemplateFiles.upload).toHaveBeenCalledTimes(2)
    expect(TemplateFiles.upload.mock.calls.map(call => [call[1], call[2]])).toEqual([
      [1, 'zip'],
      [1, 'pdf'],
    ])

    const doc = uploads.peek(() => true)
    expect(doc).toMatchObject({
      origin: 'local',
      family: 'template',
      state: 'published',
      version: 1,
      recentOrder: 42,
      mainFile: 'main.tex',
      compiler: 'xelatex',
      tags: [{ name: 'thesis', title: 'Theses' }],
    })
    expect(doc.mainText).toContain('\\documentclass{article}')
  })

  it('refuses users while submissions are off, and anyone but the owner', async () => {
    expect(await failure(publish())).toMatchObject({ code: 'submissions_disabled' })
    await PublishSettings.save({ allowUserSubmissions: true })
    expect(await failure(publish({ userId: OTHER }))).toMatchObject({ code: 'forbidden' })
    expect(uploads.docs).toHaveLength(0)
    expect(TemplateFiles.upload).not.toHaveBeenCalled()
  })

  it('uses the server compile and its exact documents and file hashes, not a client build', async () => {
    let zip
    TemplateFiles.upload.mockImplementation(async (id, version, format, path) => {
      if (format === 'zip') zip = await ZipInspector.inspect(path)
    })
    await PublishService.publishFromProject({ projectId: PROJECT, userId: ADMIN, isAdmin: true,
      fields: FIELDS, build: 'bad-cafe', expectedVersion: 0 })
    expect(ClsiManager.promises.getOutputFileStream.mock.calls[0][3]).toBe(BUILD)
    expect(HistoryManager.promises.requestBlob).toHaveBeenCalledWith('history', 'hash-at-compile')
    expect(zip.manifest.map(e => e.path)).toEqual(['main.tex', 'figure.png'])
  })

  it('fails closed on a failed compile, invalid PDF, or missing binary', async () => {
    CompileManager.promises.compile.mockResolvedValueOnce({ status: 'failure' })
    const direct = () => publish({ userId: ADMIN, isAdmin: true })
    expect(await failure(direct())).toMatchObject({ code: 'recompile_required' })
    HistoryManager.promises.requestBlob.mockRejectedValueOnce(new Error('missing file'))
    expect((await failure(direct())).message).toContain('missing file')
    pdfBody = '<html>not a pdf'
    expect(await failure(direct())).toMatchObject({ code: 'recompile_required' })
    expect(uploads.docs).toHaveLength(0)
    expect(TemplateFiles.upload).not.toHaveBeenCalled()
  })

  it('does not reuse a failed upload version or overwrite a concurrent submission', async () => {
    await PublishSettings.save({ allowUserSubmissions: true })
    await publish()
    TemplateFiles.upload.mockRejectedValueOnce(new Error('storage unavailable'))
    await failure(publish())
    expect(TemplateFiles.removeVersion).toHaveBeenCalledWith(expect.anything(), 2)
    const results = await Promise.allSettled([publish(), publish()])
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1)
    expect(results.find(r => r.status === 'rejected').reason).toMatchObject({ status: 409 })
    const paths = TemplateFiles.upload.mock.calls.map(([, v, f]) => `${v}/${f}`)
    expect(new Set(paths).size).toBe(paths.length)
    expect(uploads.docs[0].version).toBeGreaterThan(2)
  })

  it('rejects stale reviews of pending submissions and drafts without removing their files', async () => {
    await PublishSettings.save({ allowUserSubmissions: true })
    const { template: { token } } = await publish()
    await publish()
    expect(await failure(PublishService.approve(token, ADMIN, 1))).toMatchObject({ status: 409 })
    expect(await failure(PublishService.approve(token, ADMIN))).toMatchObject({ status: 409 })
    await PublishService.approve(token, ADMIN, 2)
    await publish()
    await publish()
    TemplateFiles.removeVersion.mockClear()
    expect(await failure(PublishService.reject(token, ADMIN, 3, 'stale'))).toMatchObject({ status: 409 })
    expect(await failure(PublishService.approve(token, ADMIN, 3))).toMatchObject({ status: 409 })
    expect(uploads.docs[0].draft.version).toBe(4)
    expect(TemplateFiles.removeVersion).not.toHaveBeenCalled()
    await PublishService.unpublish(token, ADMIN, 4)
    expect(await PublishService.approve(token, ADMIN, 4)).toMatchObject({ state: 'published', version: 4, draft: null })
  })

  it('reviews user submissions: pending, approve, update as draft, reject', async () => {
    await PublishSettings.save({ allowUserSubmissions: true })

    const first = await publish()
    expect(first.mode).toBe('review')
    expect(first.template.state).toBe('pending')
    const token = first.template.token

    await PublishService.approve(token, ADMIN, 1)
    let doc = uploads.peek(d => d.token === token)
    expect(doc.state).toBe('published')
    expect(doc.recentOrder).toBe(42)

    // An update waits as a draft; the listed version stays as it was
    const second = await publish({ fields: { ...FIELDS, title: 'My Thesis v2' } })
    expect(second.template.state).toBe('published')
    expect(second.template.title).toBe('My Thesis')
    expect(second.template.draft).toMatchObject({ title: 'My Thesis v2', version: 2 })

    await PublishService.reject(token, ADMIN, 2, 'Missing bibliography')
    doc = uploads.peek(d => d.token === token)
    expect(doc.draft).toBeUndefined()
    expect(doc.title).toBe('My Thesis')
    expect(doc.review).toMatchObject({ state: 'rejected', reason: 'Missing bibliography' })
    expect(TemplateFiles.removeVersion.mock.lastCall[1]).toBe(2)

    // A new update is approved: it replaces the listed version and its files
    await publish({ fields: { ...FIELDS, title: 'My Thesis v3' } })
    await PublishService.approve(token, ADMIN, 3)
    doc = uploads.peek(d => d.token === token)
    expect(doc).toMatchObject({ title: 'My Thesis v3', version: 3, state: 'published' })
    expect(doc.draft).toBeUndefined()
    expect(TemplateFiles.removeVersion.mock.lastCall[1]).toBe(1)
  })

  it('lets the owner withdraw a submission and admins unpublish or delete', async () => {
    await PublishSettings.save({ allowUserSubmissions: true })
    const { template } = await publish()
    expect(await failure(PublishService.unpublish(template.token, ADMIN, 1))).toMatchObject({
      code: 'invalid_state',
    })

    const withdrawn = await PublishService.withdrawForProject({
      projectId: PROJECT,
      userId: OWNER,
      isAdmin: false,
      expectedVersion: 1,
    })
    expect(withdrawn.template).toMatchObject({
      state: 'unpublished',
      review: { state: 'withdrawn' },
    })

    const again = await publish({ userId: ADMIN, isAdmin: true })
    expect(again.template.token).toBe(template.token)
    await PublishService.unpublish(again.template.token, ADMIN, 2)
    expect(uploads.peek(() => true).state).toBe('unpublished')
  })

  it('needs a new approval to publish again after the owner unpublished', async () => {
    await PublishSettings.save({ allowUserSubmissions: true })
    const { template: { token } } = await publish()
    await PublishService.approve(token, ADMIN, 1)
    await PublishService.withdrawForProject({
      projectId: PROJECT, userId: OWNER, isAdmin: false, expectedVersion: 1,
    })
    // An admin cannot put back what its owner took out
    expect(await failure(PublishService.approve(token, ADMIN, 1))).toMatchObject({
      code: 'invalid_state',
    })
    expect((await PublishService.listForAdmin({ filter: 'all' })).items[0].approvable).toBe(false)

    const again = await publish()
    expect(again.template).toMatchObject({ token, state: 'pending', version: 2, review: null })
    await PublishService.approve(token, ADMIN, 2)
    expect(uploads.docs[0].state).toBe('published')
  })

  it('drops only the pending update of a listed template from the editor', async () => {
    await PublishSettings.save({ allowUserSubmissions: true })
    const { template: { token } } = await publish()
    await PublishService.approve(token, ADMIN, 1)
    await publish()
    const { template } = await PublishService.withdrawForProject({
      projectId: PROJECT, userId: OWNER, isAdmin: false, expectedVersion: 2,
    })
    expect(template).toMatchObject({ state: 'published', version: 1, draft: null })
  })

  it('does not delete the template of an existing project', async () => {
    const project = await ProjectGetter.promises.getProject()
    ProjectGetter.promises.getProject.mockResolvedValue({
      ...project,
      owner_ref: new ObjectId(OWNER),
    })
    const { template: { token } } = await publish({ userId: ADMIN, isAdmin: true })
    const own = { token, userId: OWNER, expectedVersion: 1 }
    expect(await failure(PublishService.removeOwn(own))).toMatchObject({ code: 'template_of_project' })
    expect(await failure(PublishService.removeByToken(token, 1))).toMatchObject({
      code: 'template_of_project',
    })
    expect((await PublishService.listOwn(OWNER))[0]).toMatchObject({
      source: 'project', project: { id: PROJECT, name: 'Thesis project' }, size: null, deletable: false,
    })

    projects = []
    expect((await PublishService.listOwn(OWNER))[0]).toMatchObject({ project: null, deletable: true })
    await PublishService.removeOwn(own)
    expect(uploads.docs).toHaveLength(0)
  })

  it('lists submissions waiting for review for admins', async () => {
    await PublishSettings.save({ allowUserSubmissions: true })
    await publish()
    const list = await PublishService.listForAdmin({ filter: 'review' })
    expect(list.total).toBe(1)
    expect(list.items[0]).toMatchObject({ state: 'pending', title: 'My Thesis' })
    expect((await PublishService.listForAdmin({ filter: 'published' })).total).toBe(0)
    expect(await PublishService.countsForAdmin()).toEqual({ review: 1, published: 0 })
  })
})

describe('Published templates on the gallery pages', () => {
  const published = {
    _id: 'u1',
    token: 'localaaaaaaa',
    origin: 'local',
    family: 'template',
    slug: 'mine',
    title: 'Mine',
    state: 'published',
    owner: OWNER,
    version: 1,
    recentOrder: 50,
  }
  const pending = { ...published, _id: 'u2', token: 'localbbbbbbb', state: 'pending' }

  afterEach(() => {
    setCollectionOverrideForTests(null)
    vi.restoreAllMocks()
  })

  it('finds a published template by token; a pending one only for its owner or admins', async () => {
    setCollectionOverrideForTests({
      templateGalleryItems: new FakeCollection(),
      templateGalleryUploads: new FakeCollection([published, pending]),
    })
    expect((await GalleryReadService.getItemByToken('localaaaaaaa')).title).toBe('Mine')
    expect(await GalleryReadService.getItemByToken('localbbbbbbb')).toBeNull()
    expect(
      await GalleryReadService.getItemByToken('localbbbbbbb', { viewerId: OTHER })
    ).toBeNull()
    expect(
      (await GalleryReadService.getItemByToken('localbbbbbbb', { viewerId: OWNER })).token
    ).toBe('localbbbbbbb')
    expect(
      (await GalleryReadService.getMediaItem('localbbbbbbb', { includeUnpublished: true }))
        .version
    ).toBe(1)
  })

  it('lists mirrored items and published templates together', async () => {
    const aggregate = vi.fn(() => ({ toArray: async () => [{ token: 'localaaaaaaa' }] }))
    const mirrored = new FakeCollection([
      {
        token: 'mirroredaaaa',
        family: 'template',
        state: 'published',
        recentOrder: 1,
        mirror: { detailAt: new Date() },
      },
      // listed by a sync that stopped before its details
      { token: 'mirroredbbbb', family: 'template', state: 'published', mirror: {} },
    ])
    mirrored.aggregate = aggregate
    setCollectionOverrideForTests({
      templateGalleryItems: mirrored,
      templateGalleryUploads: new FakeCollection([published, pending]),
    })
    const page = await GalleryReadService.listPage({ scope: 'templates' })
    expect(page.total).toBe(2)
    expect(page.items).toEqual([{ token: 'localaaaaaaa' }])
    const pipeline = aggregate.mock.calls[0][0]
    expect(pipeline[0].$match['mirror.detailAt']).toEqual({ $ne: null })
    const union = pipeline.find(stage => stage.$unionWith).$unionWith
    expect(union.pipeline[0].$match).not.toHaveProperty('mirror.detailAt')
    expect(pipeline).toContainEqual(
      expect.objectContaining({
        $unionWith: expect.objectContaining({ coll: 'templateGalleryUploads' }),
      })
    )
  })
})
