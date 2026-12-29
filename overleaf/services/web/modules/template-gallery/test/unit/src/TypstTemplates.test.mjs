import fs from 'node:fs'
import os from 'node:os'
import Path from 'node:path'
import { Readable } from 'node:stream'
import yauzl from 'yauzl'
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
// The real check reads the database through a late import, which the reset of
// modules between tests would leave unmocked
vi.mock(
  '../../../../../app/src/Features/Compile/TypstAccess.mjs',
  async importOriginal => ({
    ...(await importOriginal()),
    canUseTypst: vi.fn(),
  })
)

import Settings from '@overleaf/settings'
import { db } from '../../../../../app/src/infrastructure/mongodb.mjs'
import { setCollectionOverrideForTests } from '../../../app/src/persistence/Collections.mjs'
import PublishService from '../../../app/src/publish/PublishService.mjs'
import PublishSettings from '../../../app/src/publish/PublishSettings.mjs'
import TemplateFiles from '../../../app/src/publish/TemplateFiles.mjs'
import TemplateUploads from '../../../app/src/publish/TemplateUploads.mjs'
import {
  STARTER_DIR,
  addStarterTemplates,
} from '../../../app/src/publish/StarterTemplates.mjs'
import OpenService from '../../../app/src/services/OpenService.mjs'
import { errorFor } from '../../../app/src/controllers/OpenController.mjs'
import { canUseTypst } from '../../../../../app/src/Features/Compile/TypstAccess.mjs'
import ProjectGetter from '../../../../../app/src/Features/Project/ProjectGetter.mjs'
import ProjectUploadManager from '../../../../../app/src/Features/Uploads/ProjectUploadManager.mjs'
import ProjectRootDocManager from '../../../../../app/src/Features/Project/ProjectRootDocManager.mjs'
import ProjectEntityHandler from '../../../../../app/src/Features/Project/ProjectEntityHandler.mjs'
import ProjectDeleter from '../../../../../app/src/Features/Project/ProjectDeleter.mjs'
import CompileManager from '../../../../../app/src/Features/Compile/CompileManager.mjs'
import ClsiManager from '../../../../../app/src/Features/Compile/ClsiManager.mjs'
import UserGetter from '../../../../../app/src/Features/User/UserGetter.mjs'
import { FakeCollection } from './support/FakeCollection.mjs'

const ADMIN = '5f0000000000000000000003'
const PROJECT = '5f00000000000000000000aa'
const STARTERS = ['article', 'cv', 'letter', 'report', 'slides']
const FIELDS = {
  title: 'Notes',
  author: 'Ada',
  description: '',
  license: 'cc_by_4.0',
  category: '',
}

let uploads
let typstOff

// The error a promise rejects with (chai's rejects matcher is not used here)
function failure(promise) {
  return promise.then(
    () => {
      throw new Error('expected a rejection')
    },
    err => err
  )
}

function entriesOf(path) {
  return new Promise((resolve, reject) => {
    yauzl.open(path, (err, zip) => {
      if (err) return reject(err)
      const names = []
      zip.on('entry', entry => names.push(entry.fileName))
      zip.on('end', () => resolve(names))
      zip.on('error', reject)
    })
  })
}

describe('Typst templates', () => {
  beforeEach(() => {
    uploads = new FakeCollection()
    setCollectionOverrideForTests({
      templateGalleryUploads: uploads,
      templateGalleryItems: new FakeCollection(),
      templateGalleryConfig: new FakeCollection(),
      templateGalleryTags: new FakeCollection([
        { _id: 'thesis', canonicalTitle: 'Theses' },
      ]),
    })
    PublishSettings.resetForTests()
    Settings.enableTemplateGallery = true
    Settings.safeCompilers = ['pdflatex', 'xelatex', 'typst']
    Settings.typstVersions = ['0.15.1', '0.13.1']
    typstOff = false

    vi.mocked(canUseTypst).mockImplementation(
      async () => !typstOff && Settings.safeCompilers.includes('typst')
    )
    vi.spyOn(db.users, 'findOne').mockResolvedValue(null)
    vi.spyOn(db.projects, 'find').mockImplementation(() => ({
      toArray: async () => [],
    }))
    vi.spyOn(ProjectGetter.promises, 'getProject').mockResolvedValue({
      _id: PROJECT,
      owner_ref: ADMIN,
      typstVersion: '0.13.1',
    })
    vi.spyOn(CompileManager.promises, 'compile').mockImplementation(
      async (id, user, options) => {
        options.onCompileSnapshot({
          docs: { '/main.typ': { lines: ['= Notes'] } },
          files: {},
          historyId: 'history',
          rootResourcePath: 'main.typ',
          compiler: 'typst',
          imageName: null,
        })
        return {
          status: 'success',
          outputFiles: [{ path: 'output.pdf', build: 'build' }],
        }
      }
    )
    vi.spyOn(ClsiManager.promises, 'getOutputFileStream').mockImplementation(
      async () => Readable.from([Buffer.from('%PDF-1.7 test')])
    )
    vi.spyOn(TemplateFiles, 'upload').mockResolvedValue()
    vi.spyOn(TemplateFiles, 'downloadTo').mockResolvedValue()
    vi.spyOn(TemplateFiles, 'removeVersion').mockResolvedValue()
  })

  afterEach(() => {
    setCollectionOverrideForTests(null)
    vi.restoreAllMocks()
  })

  const publishProject = fields =>
    PublishService.publishFromProject({
      projectId: PROJECT,
      userId: ADMIN,
      isAdmin: true,
      fields,
      expectedVersion: uploads.docs[0]?.version ?? 0,
    })

  it('tags a Typst template and keeps its version and main file', async () => {
    const { template } = await publishProject({
      ...FIELDS,
      category: 'thesis',
    })

    expect(uploads.docs[0]).toMatchObject({
      compiler: 'typst',
      typstVersion: '0.13.1',
      mainFile: 'main.typ',
      mainText: '= Notes',
      tags: [
        { name: 'thesis', title: 'Theses' },
        { name: 'typst', title: 'Typst' },
      ],
    })
    expect(template.category).toBe('thesis')
  })

  it('does not report the Typst tag as the category of a template', async () => {
    const { template } = await publishProject(FIELDS)

    expect(template.category).toBe('')
    // so publishing again sends a category that is accepted
    await publishProject({ ...FIELDS, category: template.category })
    expect(uploads.docs[0].tags).toEqual([{ name: 'typst', title: 'Typst' }])
  })

  describe('open as template', () => {
    let create

    beforeEach(async () => {
      await publishProject(FIELDS)
      create = vi
        .spyOn(
          ProjectUploadManager.promises,
          'createProjectFromZipArchiveWithName'
        )
        .mockResolvedValue({ project: { _id: 'new-project' } })
      vi.spyOn(
        ProjectRootDocManager.promises,
        'setRootDocFromName'
      ).mockResolvedValue()
    })

    const open = () => OpenService.openTemplate(uploads.docs[0].token, ADMIN)

    it('makes a Typst project on the version of the template', async () => {
      await open()

      expect(create.mock.calls[0][3]).toMatchObject({
        compiler: 'typst',
        typstVersion: '0.13.1',
      })
      expect(
        ProjectRootDocManager.promises.setRootDocFromName
      ).toHaveBeenCalledWith('new-project', 'main.typ')
    })

    it('takes the newest version when that one is gone', async () => {
      Settings.typstVersions = ['0.16.0']
      await open()

      expect(create.mock.calls[0][3].typstVersion).toBe('0.16.0')
    })

    it.each([
      ['for this user', () => (typstOff = true)],
      ['for the site', () => (Settings.safeCompilers = ['pdflatex'])],
    ])('makes no project when Typst is off %s', async (label, turnOff) => {
      turnOff()

      expect(await failure(open())).toMatchObject({
        code: 'typst_unavailable',
      })
      expect(create).not.toHaveBeenCalled()
      expect(errorFor('typst_unavailable')).toMatchObject({
        status: 409,
        messageKey: 'template_typst_unavailable_message',
      })
    })
  })

  describe('uploaded ZIP', () => {
    let dir
    let upload

    beforeEach(() => {
      dir = fs.mkdtempSync(Path.join(os.tmpdir(), 'tg-typst-test-'))
      const path = Path.join(dir, 'notes.zip')
      fs.writeFileSync(path, 'zip')
      upload = () =>
        TemplateUploads.createFromZip({
          userId: ADMIN,
          isAdmin: true,
          name: 'notes',
          path,
        })
      vi.spyOn(
        ProjectUploadManager.promises,
        'createProjectFromZipArchive'
      ).mockResolvedValue({
        _id: PROJECT,
        compiler: 'typst',
      })
      vi.spyOn(
        ProjectRootDocManager.promises,
        'ensureRootDocumentIsValid'
      ).mockResolvedValue({
        rootResourcePath: '/main.typ',
      })
      vi.spyOn(ProjectEntityHandler.promises, 'getAllDocs').mockResolvedValue({
        '/main.typ': { lines: ['= Notes'] },
      })
      vi.spyOn(ProjectDeleter.promises, 'deleteProject').mockResolvedValue()
      vi.spyOn(
        ProjectDeleter.promises,
        'expireDeletedProject'
      ).mockResolvedValue()
    })

    afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

    it('is tagged, also after it is published', async () => {
      const template = await upload()
      expect(uploads.docs[0].tags).toEqual([{ name: 'typst', title: 'Typst' }])

      await PublishService.publishUpload({
        token: template.token,
        userId: ADMIN,
        isAdmin: true,
        fields: { ...FIELDS, category: 'thesis' },
        expectedVersion: 1,
      })
      expect(uploads.docs[0].tags.map(tag => tag.name)).toEqual([
        'thesis',
        'typst',
      ])
    })

    it('says that Typst is off instead of failing the compile', async () => {
      typstOff = true

      expect(await failure(upload())).toMatchObject({
        code: 'upload_compile_failed',
        messageKey: 'template_typst_unavailable_message',
      })
      expect(CompileManager.promises.compile).not.toHaveBeenCalled()
      expect(ProjectDeleter.promises.deleteProject).toHaveBeenCalled()
    })
  })

  describe('starter templates', () => {
    let zips

    beforeEach(() => {
      zips = {}
      vi.spyOn(UserGetter.promises, 'getUserByAnyEmail').mockResolvedValue({
        _id: ADMIN,
        isAdmin: true,
      })
      vi.spyOn(TemplateUploads, 'createFromZip').mockImplementation(
        async ({ name, path }) => {
          zips[Path.basename(path, '.zip')] = (await entriesOf(path)).sort()
          const token = `token-${Path.basename(path, '.zip')}`
          await uploads.insertOne({
            token,
            owner: ADMIN,
            state: 'uploaded',
            version: 1,
          })
          return { token }
        }
      )
      vi.spyOn(PublishService, 'publishUpload').mockImplementation(
        async ({ token }) => {
          await uploads.updateOne({ token }, { $set: { state: 'published' } })
        }
      )
    })

    const run = () => addStarterTemplates({ email: 'admin@example.com' })
    const statuses = async () => (await run()).map(result => result.status)

    it('has a main file and fields the publish form accepts for each', () => {
      expect(fs.readdirSync(STARTER_DIR).sort()).toEqual(STARTERS)
      for (const name of STARTERS) {
        const dir = Path.join(STARTER_DIR, name)
        expect(fs.existsSync(Path.join(dir, 'main.typ'))).toBe(true)
        const fields = JSON.parse(
          fs.readFileSync(Path.join(dir, 'template.json'))
        )
        expect(PublishService.parseFields(fields)).toMatchObject(fields)
        expect(fields.description).not.toBe('')
        expect(fields.category).not.toBe('')
      }
    })

    it('adds each one once', async () => {
      expect(await statuses()).toEqual(STARTERS.map(() => 'added'))
      expect(await statuses()).toEqual(STARTERS.map(() => 'skipped'))

      expect(TemplateUploads.createFromZip).toHaveBeenCalledTimes(
        STARTERS.length
      )
      expect(uploads.docs.map(doc => doc.starter).sort()).toEqual(STARTERS)
      expect(zips.report).toEqual([
        'chapters/conclusion.typ',
        'chapters/introduction.typ',
        'chapters/method.typ',
        'main.typ',
        'refs.bib',
      ])
      expect(PublishService.publishUpload).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: ADMIN,
          isAdmin: true,
          expectedVersion: 1,
          fields: expect.objectContaining({
            category: 'cv',
            author: Settings.appName,
          }),
        })
      )
    })

    it('leaves one that an admin took out of the gallery', async () => {
      await run()
      await uploads.updateOne(
        { starter: 'cv' },
        { $set: { state: 'unpublished' } }
      )

      expect(await statuses()).toEqual(STARTERS.map(() => 'skipped'))
    })

    it('goes on after a failure, and finishes it on the next run', async () => {
      PublishService.publishUpload.mockRejectedValueOnce(
        new Error('filestore down')
      )

      expect(await statuses()).toEqual([
        'failed',
        'added',
        'added',
        'added',
        'added',
      ])
      expect(await statuses()).toEqual([
        'added',
        'skipped',
        'skipped',
        'skipped',
        'skipped',
      ])
      // the upload that was left over is published, not made again
      expect(TemplateUploads.createFromZip).toHaveBeenCalledTimes(
        STARTERS.length
      )
    })

    it('needs an admin user and Typst', async () => {
      typstOff = true
      expect((await failure(run())).message).toContain('Typst is off')

      UserGetter.promises.getUserByAnyEmail.mockResolvedValue({ _id: ADMIN })
      expect((await failure(run())).message).toContain('No admin user')
      expect(TemplateUploads.createFromZip).not.toHaveBeenCalled()
    })
  })
})
