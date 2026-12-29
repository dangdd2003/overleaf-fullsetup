import { beforeEach, describe, expect, it, vi } from 'vitest'
import sinon from 'sinon'
import mongodb from 'mongodb-legacy'

const { ObjectId } = mongodb

const MODULE_PATH =
  '../../../../app/src/Features/Project/ProjectCreationHandler.mjs'

describe('ProjectCreationHandler', function () {
  beforeEach(async function (ctx) {
    vi.resetModules()
    ctx.ownerId = new ObjectId().toString()
    ctx.user = {
      first_name: 'Ada',
      last_name: 'Lovelace',
      ace: { spellCheckLanguage: 'en' },
    }
    ctx.projects = []
    ctx.docs = []

    class Project {
      constructor(attributes) {
        Object.assign(this, attributes)
        this._id = new ObjectId()
        this.overleaf = { history: {} }
        this.rootFolder = []
        this.save = sinon.stub().resolves()
        ctx.projects.push(this)
      }
    }
    ctx.ProjectEntityUpdateHandler = {
      promises: {
        addDoc: sinon.spy(async (projectId, folderId, name, docLines) => {
          ctx.docs.push({ name, text: docLines.join('\n') })
          return { doc: { _id: new ObjectId() } }
        }),
        addFile: sinon.stub().resolves({
          fileRef: { name: 'frog.jpg', hash: 'abc' },
        }),
        setRootDoc: sinon.stub().resolves(),
      },
    }
    ctx.ClsiCacheManager = {
      prepareClsiCache: sinon.stub().resolves(false),
      createTemplateClsiCache: sinon.stub().resolves(),
    }
    ctx.logger = { error: sinon.stub(), warn: sinon.stub() }

    const mocks = {
      '@overleaf/metrics': {
        inc() {},
        Timer: class {
          done() {}
        },
      },
      '@overleaf/logger': ctx.logger,
      '@overleaf/settings': { typstVersions: ['0.15.1', '0.8.0'] },
      '../../../../app/src/infrastructure/Features.mjs': {
        hasFeature: () => false,
      },
      '../../../../app/src/infrastructure/Modules.mjs': {
        promises: { hooks: { fire: sinon.stub().resolves([]) } },
      },
      '../../../../app/src/models/Project.mjs': { Project },
      '../../../../app/src/models/Folder.mjs': {
        Folder: class {
          _id = new ObjectId()
        },
      },
      '../../../../app/src/models/User.mjs': {
        User: { findById: sinon.stub().resolves(ctx.user) },
      },
      '../../../../app/src/Features/Project/ProjectEntityUpdateHandler.mjs':
        ctx.ProjectEntityUpdateHandler,
      '../../../../app/src/Features/Project/ProjectDetailsHandler.mjs': {
        promises: { validateProjectName: sinon.stub().resolves() },
      },
      '../../../../app/src/Features/History/HistoryManager.mjs': {
        promises: { initializeProject: sinon.stub().resolves(1) },
      },
      '../../../../app/src/Features/Analytics/AnalyticsManager.mjs': {
        recordEventForUserInBackground() {},
      },
      '../../../../app/src/Features/ThirdPartyDataStore/TpdsUpdateSender.mjs': {
        promises: { createProject: sinon.stub().resolves() },
      },
      '../../../../app/src/Features/SplitTests/SplitTestHandler.mjs': {
        promises: {
          getAssignmentForMongoUser: sinon.stub().resolves({}),
        },
      },
      '../../../../app/src/Features/SplitTests/SplitTestUserGetter.mjs': {
        getProjection: () => ({}),
      },
      '../../../../app/src/Features/Compile/ClsiCacheManager.mjs':
        ctx.ClsiCacheManager,
    }
    for (const [path, mock] of Object.entries(mocks)) {
      vi.doMock(path, () => ({
        default: mock,
        Project: mock.Project,
        Folder: mock.Folder,
        User: mock.User,
      }))
    }
    vi.doMock('../../../../app/src/Features/Compile/TypstAccess.mjs', () => ({
      getTypstVersion: () => '0.15.1',
    }))
    ctx.handler = (await import(MODULE_PATH)).default.promises
  })

  for (const method of [
    'createBasicTypstProject',
    'createExampleTypstProject',
  ]) {
    it(`${method} makes a Typst project with main.typ`, async function (ctx) {
      const project = await ctx.handler[method](ctx.ownerId, 'Paper')

      expect(project.compiler).to.equal('typst')
      expect(project.typstVersion).to.equal('0.15.1')
      expect(ctx.docs[0].name).to.equal('main.typ')
      expect(ctx.ProjectEntityUpdateHandler.promises.setRootDoc).to.have.been
        .calledOnce
      expect(project.rootDoc_id).to.exist
    })
  }

  it('leaves the compiler of a LaTeX project alone', async function (ctx) {
    const project = await ctx.handler.createBasicProject(ctx.ownerId, 'Paper')

    expect(project.compiler).to.be.undefined
    expect(ctx.docs[0].name).to.equal('main.tex')
  })

  it('puts names into the blank Typst project as strings', async function (ctx) {
    const name = 'a #b *c* _d_ @e $f$ <g> [h] \\ "i" ${j} <%= k %>'
    ctx.user.first_name = '#panic("x")'
    ctx.user.last_name = '"] \\'

    await ctx.handler.createBasicTypstProject(ctx.ownerId, name)

    const literal = variable =>
      ctx.docs[0].text.match(new RegExp(`#let ${variable} = (".*")\n`))[1]
    // for quotes and backslashes, JSON and Typst read a string the same way
    expect(JSON.parse(literal('doc-title'))).to.equal(name)
    expect(JSON.parse(literal('doc-author'))).to.equal('#panic("x") "] \\')
    expect(ctx.docs[0].text).to.include('= Introduction')
  })

  it('adds the bibliography and the figure to the Typst example', async function (ctx) {
    await ctx.handler.createExampleTypstProject(ctx.ownerId, 'Paper')

    expect(ctx.docs.map(doc => doc.name)).to.deep.equal([
      'main.typ',
      'sample.bib',
    ])
    expect(ctx.ProjectEntityUpdateHandler.promises.addFile.args[0][2]).to.equal(
      'frog.jpg'
    )
  })

  it('keeps one clsi-cache content hash for each example', async function (ctx) {
    await ctx.handler.createExampleProject(ctx.ownerId, 'One')
    await ctx.handler.createExampleTypstProject(ctx.ownerId, 'Two')
    await ctx.handler.createExampleProject(ctx.ownerId, 'Three')
    await ctx.handler.createExampleTypstProject(ctx.ownerId, 'Four')

    expect(ctx.logger.error).not.to.have.been.called
    const ids = ctx.ClsiCacheManager.prepareClsiCache.args.map(
      args => args[2].templateVersionId
    )
    expect(ids).to.have.length(4)
    expect(new Set(ids).size).to.equal(2)
    expect(ids[2]).to.equal(ids[0])
    expect(ids[3]).to.equal(ids[1])
  })
})
