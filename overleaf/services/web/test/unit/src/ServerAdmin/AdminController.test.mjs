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
})
