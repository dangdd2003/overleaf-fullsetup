import { beforeEach, describe, it, vi } from 'vitest'
import sinon from 'sinon'
import http from 'node:http'
import { httpsAgent } from '@overleaf/fetch-utils'
import MockRequest from '../helpers/MockRequest.mjs'
import MockResponse from '../helpers/MockResponse.mjs'

const modulePath =
  '../../../../app/src/Features/ServerAdmin/AdminController.mjs'

describe('AdminController', function () {
  beforeEach(async function (ctx) {
    ctx.Settings = {}
    ctx.TpdsUpdateSender = { pollDropboxForUser: sinon.stub() }
    ctx.TpdsProjectFlusher = { flushProjectToTpds: sinon.stub() }
    ctx.EditorRealTimeController = { emitToAll: sinon.stub() }
    ctx.SystemMessageManager = {
      createMessage: sinon.stub(),
      clearMessages: sinon.stub(),
      promises: {
        getMessagesFromDB: sinon.stub().resolves([]),
      },
    }
    ctx.ProjectGetter = {
      promises: { findAllDebugProjects: sinon.stub().resolves([]) },
    }
    ctx.Modules = {
      promises: { hooks: { fire: sinon.stub().resolves([null]) } },
    }
    ctx.Features = { hasFeature: sinon.stub().returns(false) }

    vi.doMock('@overleaf/settings', () => ({ default: ctx.Settings }))
    ctx.policy = { revision: 2, pageCompile: { memoryMiB: 2048 }, typstPackages: { downloads: 4, cacheGB: 2 } }
    ctx.store = { getCompilerPolicy: sinon.stub().resolves(ctx.policy), saveCompilerPolicy: sinon.stub().resolves() }
    vi.doMock('../../../../app/src/Features/ServerAdmin/CompilerPolicyStore.mjs', () => ctx.store)
    vi.doMock(
      '../../../../app/src/Features/ThirdPartyDataStore/TpdsUpdateSender',
      () => ({ default: ctx.TpdsUpdateSender })
    )
    vi.doMock(
      '../../../../app/src/Features/ThirdPartyDataStore/TpdsProjectFlusher',
      () => ({ default: ctx.TpdsProjectFlusher })
    )
    vi.doMock(
      '../../../../app/src/Features/Editor/EditorRealTimeController',
      () => ({ default: ctx.EditorRealTimeController })
    )
    vi.doMock(
      '../../../../app/src/Features/SystemMessages/SystemMessageManager',
      () => ({ default: ctx.SystemMessageManager })
    )
    vi.doMock('../../../../app/src/Features/Project/ProjectGetter', () => ({
      default: ctx.ProjectGetter,
    }))
    vi.doMock('../../../../app/src/infrastructure/Modules', () => ({
      default: ctx.Modules,
    }))
    vi.doMock('../../../../app/src/infrastructure/Features', () => ({
      default: ctx.Features,
    }))

    ctx.fetchJson = sinon.stub().resolves({ bytes: 5, packages: 1 })
    vi.doMock('@overleaf/fetch-utils', async () => ({
      ...(await vi.importActual('@overleaf/fetch-utils')),
      fetchJson: ctx.fetchJson,
    }))

    ctx.controller = (await import(modulePath)).default
    ctx.req = new MockRequest(vi)
    ctx.res = new MockResponse(vi)
    ctx.res.redirect = sinon.stub()
    ctx.res.sendStatus = sinon.stub()
    ctx.res.render = sinon.stub()
    ctx.next = sinon.stub()
  })

  it('returns the same sanitized socket snapshot for the API and admin page', async function (ctx) {
    ctx.Settings.enableLiveSocketMonitor = true
    const httpKey = 'socket-test.example:8080:'
    const httpsKey = 'socket-test.example:443::::::::::::::::secret-tls-data'
    http.globalAgent.sockets[httpKey] = [
      { _httpMessage: { path: '/first?token=secret#fragment' } },
      { _httpMessage: { path: 'http://user:password@example.com/second?token=secret#fragment' } },
      { _httpMessage: { path: '//user:password@example.com/path' } },
      {},
    ]
    httpsAgent.sockets[httpsKey] = [{ _httpMessage: { path: '/secure#secret' } }]
    ctx.res.set = sinon.stub()
    ctx.res.json = sinon.stub()
    try {
      ctx.controller.openSockets(ctx.req, ctx.res)
      const snapshot = ctx.res.json.firstCall.args[0].openSockets
      snapshot['http://socket-test.example:8080'].should.deep.equal(['/first', '/second', '', ''])
      snapshot['https://socket-test.example:443'].should.deep.equal(['/secure'])
      ctx.res.set.calledOnceWithExactly('Cache-Control', 'private, no-store').should.equal(true)
      await ctx.controller.index(ctx.req, ctx.res, ctx.next)
      ctx.res.render.calledWithMatch('admin/index', { openSockets: snapshot }).should.equal(true)
    } finally {
      delete http.globalAgent.sockets[httpKey]
      delete httpsAgent.sockets[httpsKey]
    }
  })

  it('disables live inspection by default and preserves the static snapshot', async function (ctx) {
    const key = 'static-test.example:8080:'
    const customKey = 'custom-test.example:8080:'
    http.globalAgent.sockets[key] = [{ _httpMessage: { path: '/static?token=example' } }]
    httpsAgent.sockets[customKey] = [{ _httpMessage: { path: '/custom' } }]
    try {
      ctx.controller.openSockets(ctx.req, ctx.res)
      ctx.res.sendStatus.calledOnceWithExactly(404).should.equal(true)
      ctx.Settings.enableLiveSocketMonitor = 'true'
      await ctx.controller.index(ctx.req, ctx.res, ctx.next)
      const data = ctx.res.render.firstCall.args[1]
      data.liveSocketMonitor.should.equal(false)
      data.openSockets['http://static-test.example:8080:'].should.deep.equal(['/static?token=example'])
      ;('https://custom-test.example:8080' in data.openSockets).should.equal(false)
    } finally {
      delete http.globalAgent.sockets[key]
      delete httpsAgent.sockets[customKey]
    }
  })

  describe('index', function () {
    it('should render the admin page', async function (ctx) {
      await ctx.controller.index(ctx.req, ctx.res, ctx.next)
      ctx.res.render.calledWith('admin/index').should.equal(true)
    })

    it('shows the shared AI switch only for enabled installations', async function (ctx) {
      const requestsClosed = sinon.stub().resolves(true)
      vi.doMock('../../../../modules/ai-assist/app/src/AiAssistRunControl.mjs', () => ({
        default: { requestsClosed },
      }))
      ctx.Settings.moduleImportSequence = ['ai-assist']
      await ctx.controller.index(ctx.req, ctx.res, ctx.next)
      requestsClosed.called.should.equal(false)
      ctx.Features.hasFeature.withArgs('ai-assist').returns(true)
      await ctx.controller.index(ctx.req, ctx.res, ctx.next)
      ctx.res.render.calledWithMatch('admin/index', {
        aiRequestsAvailable: true,
        aiRequestsClosed: true,
      }).should.equal(true)
    })

    it('includes active fetch-utils HTTP and HTTPS paths without query strings', async function (ctx) {
      ctx.Settings.enableLiveSocketMonitor = true
      const { httpAgent, httpsAgent } = await import('@overleaf/fetch-utils')
      sinon.stub(httpAgent, 'sockets').value({
        'clsi:3013:': [{ _httpMessage: { path: '/compile?token=private' } }],
      })
      sinon.stub(httpsAgent, 'sockets').value({
        'example.org:443:': [{ _httpMessage: { path: '/file' } }],
      })

      await ctx.controller.index(ctx.req, ctx.res, ctx.next)

      const { openSockets } = ctx.res.render.firstCall.args[1]
      openSockets['http://clsi:3013'].should.deep.equal(['/compile'])
      openSockets['https://example.org:443'].should.deep.equal(['/file'])
    })

    it('should include debug projects when saas is enabled', async function (ctx) {
      ctx.Features.hasFeature.returns(true)
      await ctx.controller.index(ctx.req, ctx.res, ctx.next)
      ctx.ProjectGetter.promises.findAllDebugProjects.called.should.equal(true)
      ctx.res.render
        .calledWithMatch('admin/index', {
          debugProjects: [],
        })
        .should.equal(true)
    })
  })

  describe('disconnectAllUsers', function () {
    it('should use the default delay when none is given', function (ctx) {
      ctx.req.query = {}
      ctx.controller.disconnectAllUsers(ctx.req, ctx.res)
      ctx.EditorRealTimeController.emitToAll
        .calledWith('forceDisconnect', sinon.match.string, 10)
        .should.equal(true)
      ctx.res.redirect.calledWith('/admin#open-close-editor').should.equal(true)
    })

    it('should use the given delay', function (ctx) {
      ctx.req.query = { delay: '5000' }
      ctx.controller.disconnectAllUsers(ctx.req, ctx.res)
      ctx.EditorRealTimeController.emitToAll
        .calledWith('forceDisconnect', sinon.match.string, 5000)
        .should.equal(true)
    })
  })

  describe('openEditor', function () {
    it('should open the editor and redirect', function (ctx) {
      ctx.controller.openEditor(ctx.req, ctx.res)
      ctx.Settings.editorIsOpen.should.equal(true)
      ctx.res.redirect.calledWith('/admin#open-close-editor').should.equal(true)
    })
  })

  describe('closeEditor', function () {
    it('should close the editor and redirect', function (ctx) {
      ctx.req.body = {}
      ctx.controller.closeEditor(ctx.req, ctx.res)
      Boolean(ctx.Settings.editorIsOpen).should.equal(false)
      ctx.res.redirect.calledWith('/admin#open-close-editor').should.equal(true)
    })
  })

  describe('flushProjectToTpds', function () {
    beforeEach(function (ctx) {
      // project_id is validated as a Mongo ObjectId
      ctx.projectId = '507f191e810c19729de860ea'
      ctx.req.body = { project_id: ctx.projectId }
    })

    it('should flush the project and return 200', function (ctx) {
      ctx.TpdsProjectFlusher.flushProjectToTpds.callsFake((id, cb) => cb())
      ctx.controller.flushProjectToTpds(ctx.req, ctx.res, ctx.next)
      ctx.TpdsProjectFlusher.flushProjectToTpds
        .calledWith(ctx.projectId)
        .should.equal(true)
      ctx.res.sendStatus.calledWith(200).should.equal(true)
    })

    it('should call next with an error on failure', function (ctx) {
      const error = new Error('failed')
      ctx.TpdsProjectFlusher.flushProjectToTpds.callsFake((id, cb) => cb(error))
      ctx.controller.flushProjectToTpds(ctx.req, ctx.res, ctx.next)
      ctx.next.calledWith(error).should.equal(true)
    })
  })

  describe('pollDropboxForUser', function () {
    it('should poll dropbox for the user', function (ctx) {
      // user_id is validated as a Mongo ObjectId
      ctx.userId = '507f191e810c19729de860eb'
      ctx.req.body = { user_id: ctx.userId }
      ctx.TpdsUpdateSender.pollDropboxForUser.callsFake((id, cb) => cb())
      ctx.controller.pollDropboxForUser(ctx.req, ctx.res)
      ctx.TpdsUpdateSender.pollDropboxForUser
        .calledWith(ctx.userId)
        .should.equal(true)
      ctx.res.sendStatus.calledWith(200).should.equal(true)
    })
  })

  describe('createMessage', function () {
    it('should create the message and redirect', function (ctx) {
      ctx.req.body = { content: 'a system message' }
      ctx.SystemMessageManager.createMessage.callsFake((content, cb) => cb())
      ctx.controller.createMessage(ctx.req, ctx.res, ctx.next)
      ctx.SystemMessageManager.createMessage
        .calledWith('a system message')
        .should.equal(true)
      ctx.res.redirect.calledWith('/admin#system-messages').should.equal(true)
    })
  })

  describe('clearMessages', function () {
    it('should clear messages and redirect', function (ctx) {
      ctx.SystemMessageManager.clearMessages.callsFake(cb => cb())
      ctx.controller.clearMessages(ctx.req, ctx.res, ctx.next)
      ctx.res.redirect.calledWith('/admin#system-messages').should.equal(true)
    })
  })

  describe('compiler settings', function () {
    beforeEach(function (ctx) {
      ctx.res.status = sinon.stub().returns(ctx.res)
    })

    it('are given to clsi', async function (ctx) {
      ctx.res.json = sinon.stub()
      await ctx.controller.compilerPolicy(ctx.req, ctx.res, ctx.next)
      ctx.res.json.calledOnceWithExactly(ctx.policy).should.equal(true)
    })

    describe('memory of kept pages', function () {
      beforeEach(function (ctx) {
        ctx.Settings.enableCurrentPageCompile = true
        ctx.req.body = { action: 'save-memory', revision: '2', 'pageCompile.memoryMiB': '8192' }
      })

      it('is on the page with "Current page" compiles or PhiTeX, else the tab is hidden', async function (ctx) {
        const shown = async () => {
          await ctx.controller.index(ctx.req, ctx.res, ctx.next)
          const { compilerEnabled, pageCompileEnabled, compilerPolicy } = ctx.res.render.lastCall.args[1]
          return [compilerEnabled, pageCompileEnabled, compilerPolicy]
        }
        ;(await shown()).should.deep.equal([true, true, ctx.policy])
        ctx.Settings.enableCurrentPageCompile = false
        ctx.Settings.safeCompilers = ['pdflatex', 'phitex']
        ;(await shown()).should.deep.equal([true, true, ctx.policy])
        ctx.Settings.safeCompilers = ['pdflatex']
        ;(await shown()).should.deep.equal([false, false, undefined])
      })

      it('can be saved', async function (ctx) {
        await ctx.controller.updateCompilerPolicy(ctx.req, ctx.res, ctx.next)
        ctx.store.saveCompilerPolicy.calledOnceWithExactly(2, { pageCompile: { memoryMiB: 8192 } }).should.equal(true)
        ctx.res.redirect.calledWith('/admin?compilerSaved=1#site-compilers').should.equal(true)
      })

      for (const [name, value] of [['pageCompile.memoryMiB', '127'], ['pageCompile.memoryMiB', ''], ['pageCompile.memoryMiB', undefined], ['revision', '-1'], ['revision', 'x'], ['action', 'save']]) {
        it(`rejects ${JSON.stringify(value)} for ${name} and keeps the form`, async function (ctx) {
          ctx.req.body[name] = value
          await ctx.controller.updateCompilerPolicy(ctx.req, ctx.res, ctx.next)
          ctx.res.status.calledWith(400).should.equal(true)
          ctx.store.saveCompilerPolicy.called.should.equal(false)
          ctx.res.render.calledWithMatch('admin/index', { compilerForm: ctx.req.body }).should.equal(true)
        })
      }

      it('cannot be changed without the feature', async function (ctx) {
        ctx.Settings.enableCurrentPageCompile = false
        await ctx.controller.updateCompilerPolicy(ctx.req, ctx.res, ctx.next)
        ctx.res.status.calledWith(400).should.equal(true)
        ctx.store.saveCompilerPolicy.called.should.equal(false)
      })
    })

    describe('Typst packages', function () {
      beforeEach(function (ctx) {
        ctx.Settings.safeCompilers = ['pdflatex', 'typst']
        ctx.Settings.apis = { clsi: { url: 'http://clsi:3013' } }
        ctx.req.body = { action: 'save-typst-packages', revision: '2', 'typstPackages.downloads': '8', 'typstPackages.cacheGB': '10' }
        ctx.shown = async () => {
          await ctx.controller.index(ctx.req, ctx.res, ctx.next)
          const { typstPackagesEnabled, typstPackagesUsage } = ctx.res.render.lastCall.args[1]
          return [Boolean(typstPackagesEnabled), typstPackagesUsage]
        }
      })

      it('are on the page with their size', async function (ctx) {
        ;(await ctx.shown()).should.deep.equal([true, { bytes: 5, packages: 1 }])
        const [url, { method }] = ctx.fetchJson.firstCall.args
        url.href.should.equal('http://clsi:3013/internal/typst-packages')
        method.should.equal('GET')
      })

      it('are on the page when clsi does not answer', async function (ctx) {
        ctx.fetchJson.rejects(new Error('timed out'))
        ;(await ctx.shown()).should.deep.equal([true, undefined])
      })

      it('are not on the page without a shared cache, or without Typst', async function (ctx) {
        ctx.fetchJson.resolves(null)
        ;(await ctx.shown())[0].should.equal(false)
        ctx.fetchJson.resetHistory()
        ctx.Settings.safeCompilers = ['pdflatex']
        ;(await ctx.shown())[0].should.equal(false)
        ctx.fetchJson.called.should.equal(false)
      })

      it('have settings, saved with the expected revision', async function (ctx) {
        await ctx.controller.updateCompilerPolicy(ctx.req, ctx.res, ctx.next)
        ctx.store.saveCompilerPolicy.calledOnceWithExactly(2, { typstPackages: { downloads: 8, cacheGB: 10 } }).should.equal(true)
        ctx.res.redirect.calledWith('/admin?compilerSaved=1#site-compilers').should.equal(true)
      })

      for (const [key, value] of [['downloads', '0'], ['downloads', '17'], ['downloads', ''], ['cacheGB', '51'], ['cacheGB', '1.5'], ['cacheGB', undefined]]) {
        it(`reject ${JSON.stringify(value)} for ${key}`, async function (ctx) {
          ctx.req.body[`typstPackages.${key}`] = value
          await ctx.controller.updateCompilerPolicy(ctx.req, ctx.res, ctx.next)
          ctx.res.status.calledWith(400).should.equal(true)
          ctx.store.saveCompilerPolicy.called.should.equal(false)
        })
      }

      it('report a conflict and show the latest values', async function (ctx) {
        ctx.store.saveCompilerPolicy.rejects(Object.assign(new Error('conflict'), { statusCode: 409 }))
        await ctx.controller.updateCompilerPolicy(ctx.req, ctx.res, ctx.next)
        ctx.res.status.calledWith(409).should.equal(true)
        ctx.res.render.calledWithMatch('admin/index', { compilerPolicy: ctx.policy, compilerForm: null }).should.equal(true)
      })

      it('can be cleared', async function (ctx) {
        ctx.req.body = { action: 'clear-typst-packages' }
        await ctx.controller.updateCompilerPolicy(ctx.req, ctx.res, ctx.next)
        ctx.fetchJson.firstCall.args[1].method.should.equal('DELETE')
        ctx.res.redirect.calledWith('/admin?typstCacheCleared=1#site-compilers').should.equal(true)
        ctx.fetchJson.rejects(new Error('timed out'))
        await ctx.controller.updateCompilerPolicy(ctx.req, ctx.res, ctx.next)
        ctx.res.redirect.calledWith('/admin?typstCacheCleared=0#site-compilers').should.equal(true)
        ctx.store.saveCompilerPolicy.called.should.equal(false)
      })

      it('cannot be changed or cleared without Typst', async function (ctx) {
        ctx.Settings.safeCompilers = ['pdflatex']
        await ctx.controller.updateCompilerPolicy(ctx.req, ctx.res, ctx.next)
        ctx.req.body = { action: 'clear-typst-packages' }
        await ctx.controller.updateCompilerPolicy(ctx.req, ctx.res, ctx.next)
        ctx.res.status.alwaysCalledWith(400).should.equal(true)
        ctx.res.status.calledTwice.should.equal(true)
        ctx.fetchJson.called.should.equal(false)
        ctx.store.saveCompilerPolicy.called.should.equal(false)
      })
    })
  })
})
