import { describe, it, beforeEach, afterEach, vi } from 'vitest'

const adminSwitches = vi.hoisted(() => ({ value: {} }))
vi.mock('../../../../../app/src/Features/Subscription/AdminFeatureOverride.mjs', async importOriginal => ({
  ...await importOriginal(),
  getAdminFeatureOverrides: async () => adminSwitches.value,
  getAdminFeatureOverride: async (_userId, key) => adminSwitches.value[key],
}))
import { expect } from 'chai'
import sinon from 'sinon'
import Settings from '@overleaf/settings'
import routerModule from '../../../app/src/AiAssistRunRouter.mjs'
import control from '../../../app/src/AiAssistRunControl.mjs'

describe('AiAssistRunRouter', function () {
  let webRouter
  let origEnabled

  beforeEach(function () {
    origEnabled = Settings.aiAssist?.enabled
    Settings.aiAssist = { ...(Settings.aiAssist || {}), enabled: true }
    webRouter = {
      get: sinon.stub(),
      post: sinon.stub(),
      put: sinon.stub(),
      patch: sinon.stub(),
      delete: sinon.stub(),
    }
  })

  afterEach(function () {
    Settings.aiAssist.enabled = origEnabled
  })

  // The first apply imports the web app's controllers and middleware cold,
  // which alone takes most of the default 5 s under a full parallel run.
  it('registers project-scoped routes with authorization middleware', async function () {
    await routerModule.apply(webRouter)

    const postRoutes = webRouter.post.args.map((call) => call[0])
    const getRoutes = webRouter.get.args.map((call) => call[0])

    expect(postRoutes).to.include('/ai-assist/projects/:Project_id/runs')
    expect(getRoutes).to.include(
      '/ai-assist/projects/:Project_id/runs/:runId/stream',
    )
    expect(postRoutes).to.include(
      '/ai-assist/projects/:Project_id/runs/:runId/stop',
    )
    expect(postRoutes).to.include(
      '/ai-assist/projects/:Project_id/runs/:runId/approve',
    )
    expect(postRoutes).to.include(
      '/ai-assist/projects/:Project_id/runs/:runId/compile',
    )
  }, 20000)

  it('refuses connector changes to an account an admin switched them off for', async function () {
    await import('../../../app/src/ModuleSettings.mjs')
    Settings.aiAssist.enabled = true
    await routerModule.apply(webRouter)
    const gateOf = (method, path) =>
      webRouter[method].args.find(call => call[0] === path).slice(2)
    const gate = gateOf('post', '/ai-assist/connectors/probe')[0]
    for (const [method, path] of [
      ['get', '/ai-assist/connectors'],
      ['delete', '/ai-assist/connectors/:id'],
      ['post', '/ai-assist/connectors/:id/disconnect'],
    ]) {
      expect(gateOf(method, path), path).not.to.include(gate)
    }
    for (const [method, path] of [
      ['post', '/ai-assist/connectors'],
      ['post', '/ai-assist/connectors/import'],
      ['patch', '/ai-assist/connectors/:id'],
      ['post', '/ai-assist/connectors/:id/authorize'],
      ['post', '/ai-assist/connectors/:id/refresh'],
      ['get', '/ai-assist/connectors/:connectorId/icon'],
    ]) {
      expect(gateOf(method, path), path).to.include(gate)
    }
    const req = { user: { _id: '607f1f77bcf86cd799439099' } }
    const res = { status: sinon.stub().returnsThis(), json: sinon.stub() }
    const next = sinon.spy()
    await gate(req, res, next)
    expect(next.calledOnce).to.be.true
    adminSwitches.value = { connectorTools: false }
    await gate(req, res, next)
    adminSwitches.value = {}
    expect(next.calledOnce).to.be.true
    expect(res.status.calledWith(403)).to.be.true
  }, 20000)

  it('registers the fix run web tool routes only with web tools on', async function () {
    const origWeb = Settings.aiAssist.webToolsEnabled
    const origEnv = process.env.AI_ASSIST_WEB_TOOLS_ENABLED
    try {
      process.env.AI_ASSIST_WEB_TOOLS_ENABLED = 'false'
      Settings.aiAssist.webToolsEnabled = false
      await routerModule.apply(webRouter)
      let postRoutes = webRouter.post.args.map((call) => call[0])
      expect(postRoutes).not.to.include(
        '/ai-assist/projects/:Project_id/web-tools',
      )

      webRouter.post.resetHistory()
      // The first apply imported ModuleSettings.mjs, which rebuilds
      // Settings.aiAssist from the environment
      process.env.AI_ASSIST_WEB_TOOLS_ENABLED = 'true'
      Settings.aiAssist.enabled = true
      Settings.aiAssist.webToolsEnabled = true
      await routerModule.apply(webRouter)
      postRoutes = webRouter.post.args.map((call) => call[0])
      expect(postRoutes).to.include('/ai-assist/projects/:Project_id/web-tools')
      expect(postRoutes).to.include(
        '/ai-assist/projects/:Project_id/web-tools/:name',
      )
      // Project-scoped: login, then read access to the project
      const route = webRouter.post.args.find(
        (call) => call[0] === '/ai-assist/projects/:Project_id/web-tools/:name',
      )
      // path, login, AI preference, project access, rate limit, handler
      expect(route).to.have.length(6)
    } finally {
      Settings.aiAssist.webToolsEnabled = origWeb
      if (origEnv !== undefined) {
        process.env.AI_ASSIST_WEB_TOOLS_ENABLED = origEnv
      } else {
        delete process.env.AI_ASSIST_WEB_TOOLS_ENABLED
      }
    }
  })

  it('protects the site switch and returns to the editor controls', async function () {
    const { default: auth } = await import('../../../../../app/src/Features/Authorization/AuthorizationMiddleware.mjs')
    const setClosed = sinon.stub(control, 'setRequestsClosed').resolves()
    await routerModule.apply(webRouter)
    for (const closed of [true, false]) {
      const path = closed ? '/admin/close-ai' : '/admin/open-ai'
      const route = webRouter.post.args.find(call => call[0] === path)
      expect(route[1]).to.equal(auth.ensureUserIsSiteAdmin)
      const res = { redirect: sinon.spy() }
      await route.at(-1)({}, res)
      expect(setClosed.lastCall.args).to.deep.equal([closed])
      expect(res.redirect.calledOnceWith('/admin#open-close-editor')).to.be.true
    }
  })

  it('requires site admin access to read or stop live requests', async function () {
    const { default: helper } = await import('../../../../../app/src/Features/Helpers/AdminAuthorizationHelper.mjs')
    const { default: auth } = await import('../../../../../app/src/Features/Authorization/AuthorizationMiddleware.mjs')
    const { default: manager } = await import('../../../../../app/src/Features/Authorization/AuthorizationManager.mjs')
    const access = sinon.stub(helper, 'hasAdminAccess')
    const siteAdmin = sinon.stub(manager.promises, 'isUserSiteAdmin').resolves(true)
    try {
      await routerModule.apply(webRouter)
      for (const [method, suffix] of [['get', ''], ['post', '/:requestId/stop'], ['post', '/stop-all']]) {
        const route = webRouter[method].args.find(call => call[0] === `/admin/ai/api/requests${suffix}`)
        expect(route[2]).to.equal(auth.ensureUserIsSiteAdmin)
        const res = { status: sinon.stub().returnsThis(), json: sinon.stub() }
        const next = sinon.spy()
        const req = { session: { user: { _id: 'user' } } }
        await route[1]({}, res, next)
        expect(res.status.lastCall.args[0]).to.equal(401)
        access.returns(false)
        await route[1](req, res, next)
        expect(res.status.lastCall.args[0]).to.equal(403)
        expect(next.called).to.be.false
        access.returns(true)
        await route[1](req, res, next)
        expect(next.calledOnce).to.be.true
      }
    } finally { access.restore(); siteAdmin.restore() }
  })

  it('re-reads admin rights for the admin APIs', async function () {
    const { default: helper } = await import('../../../../../app/src/Features/Helpers/AdminAuthorizationHelper.mjs')
    const { default: manager } = await import('../../../../../app/src/Features/Authorization/AuthorizationManager.mjs')
    const access = sinon.stub(helper, 'hasAdminAccess').returns(true)
    const siteAdmin = sinon.stub(manager.promises, 'isUserSiteAdmin')
    try {
      await routerModule.apply(webRouter)
      for (const [method, path] of [
        ['get', '/admin/ai/api/config'],
        ['put', '/admin/ai/api/config'],
        ['put', '/admin/ai/api/web-tools'],
        ['get', '/admin/ai/api/credit-requests'],
        ['post', '/admin/ai/api/credit-requests/:requestId/approve'],
        ['post', '/admin/ai/api/credit-requests/:requestId/decline'],
        ['post', '/admin/ai/api/credits/:userId/adjust'],
      ]) {
        const gate = webRouter[method].args.find(call => call[0] === path)[1]
        const res = { status: sinon.stub().returnsThis(), json: sinon.stub() }
        const next = sinon.spy()
        const req = { session: { user: { _id: 'user', isAdmin: true } } }
        // A session that still says isAdmin after the account was demoted
        siteAdmin.resolves(false)
        await gate(req, res, next)
        expect(res.status.lastCall.args[0], path).to.equal(403)
        expect(next.called, path).to.be.false
        expect(siteAdmin.lastCall.args[0], path).to.equal('user')
        siteAdmin.resolves(true)
        await gate(req, res, next)
        expect(next.calledOnce, path).to.be.true
      }
    } finally { access.restore(); siteAdmin.restore() }
  }, 20000)

  it('rejects generation, search and admin probes before provider or run setup', async function () {
    const origWeb = Settings.aiAssist.webToolsEnabled
    Settings.aiAssist.webToolsEnabled = true
    try {
      await routerModule.apply(webRouter)
      sinon.stub(control, 'requestsClosed').resolves(true)
      for (const path of [
        'providers/models', 'providers/test', 'providers/test/primary',
        'providers/test/fast', 'providers/chat', 'providers/editor',
        'web-search/test', 'projects/:Project_id/runs',
        'projects/:Project_id/runs/:runId/message',
        'projects/:Project_id/runs/:runId/message/:messageId/now',
        'projects/:Project_id/runs/:runId/approve', 'runs/:runId/approve',
        'projects/:Project_id/web-tools', 'projects/:Project_id/web-tools/:name',
      ]) {
        const route = webRouter.post.args.find(call => call[0] === `/ai-assist/${path}`)
        const res = { status: sinon.stub().returnsThis(), json: sinon.spy() }
        await route.at(-1)({ i18n: { translate: () => 'Unavailable' } }, res)
        expect(res.status.calledWith(503), path).to.be.true
        expect(res.json.firstCall.args[0].code, path).to.equal('aiRequestsClosed')
      }
      for (const [path, expected] of [
        ['settings', { provider: null, fastProvider: null, editorProvider: null }],
        ['projects/:Project_id/web-tools/search-availability', { available: false }],
      ]) {
        const route = webRouter.get.args.find(call => call[0] === `/ai-assist/${path}`)
        const res = { set: sinon.spy(), json: sinon.spy() }
        await route.at(-1)({}, res)
        expect(res.json.firstCall.args[0]).to.deep.equal(expected)
      }
    } finally {
      Settings.aiAssist.webToolsEnabled = origWeb
    }
  })

  it('registers server-side provider routes', async function () {
    await routerModule.apply(webRouter)

    const postRoutes = webRouter.post.args.map((call) => call[0])

    expect(postRoutes).to.include('/ai-assist/providers/models')
    expect(postRoutes).to.include('/ai-assist/providers/test')
    expect(postRoutes).to.include('/ai-assist/providers/test/primary')
    expect(postRoutes).to.include('/ai-assist/providers/test/fast')
    expect(postRoutes).to.include('/ai-assist/providers/chat')
    expect(postRoutes).to.include('/ai-assist/providers/editor')
  })

  it('restricts admin provider endpoints and gates generation on account preference', async function () {
    const { default: AuthorizationMiddleware } =
      await import('../../../../../app/src/Features/Authorization/AuthorizationMiddleware.mjs')
    const { requireAiEnabled } =
      await import('../../../app/src/AiAssistPreference.mjs')
    await routerModule.apply(webRouter)
    for (const [method, path] of [
      ['post', '/ai-assist/providers/test'],
      ['post', '/ai-assist/providers/test/primary'],
      ['post', '/ai-assist/providers/test/fast'],
    ]) {
      const route = webRouter[method].args.find((call) => call[0] === path)
      expect(route).to.include(AuthorizationMiddleware.ensureUserIsSiteAdmin)
    }
    for (const path of [
      '/ai-assist/providers/chat',
      '/ai-assist/providers/editor',
      '/ai-assist/projects/:Project_id/runs',
    ]) {
      const route = webRouter.post.args.find((call) => call[0] === path)
      expect(route).to.include(requireAiEnabled)
    }
    const credits = webRouter.get.args.find((call) => call[0] === '/ai-assist/credits')
    expect(credits).not.to.include(requireAiEnabled)
  })

  it('requires login and a rate limit for credit requests', async function () {
    await routerModule.apply(webRouter)
    const route = webRouter.post.args.find((call) => call[0] === '/ai-assist/credits/requests')
    // path, login, AI enabled, rate limit, handler
    expect(route).to.have.length(5)
    const next = sinon.spy()
    const res = { setHeader: sinon.stub(), sendStatus: sinon.stub() }
    route[1]({ accepts: () => 'json', session: {} }, res, next)
    expect(next.called).to.be.false
    expect(res.sendStatus.calledWith(401)).to.be.true
    expect(route[3]).to.be.a('function')
  })

  it('lets Reviewers into chat runs, and leaves rewind to editors', async function () {
    const { default: AuthorizationMiddleware } = await import('../../../../../app/src/Features/Authorization/AuthorizationMiddleware.mjs')
    await routerModule.apply(webRouter)
    const posts = webRouter.post.args.filter(([path]) => path.startsWith('/ai-assist/projects/:Project_id/'))
    const runs = posts.filter(([path]) => path.includes('/runs'))
    expect(runs).not.to.be.empty
    for (const route of runs) {
      expect(route, route[0]).to.include(AuthorizationMiddleware.ensureUserCanWriteOrReviewProjectContent)
    }
    const rewind = posts.filter(([path]) => path.includes('rewind'))
    expect(rewind).not.to.be.empty
    for (const route of rewind) {
      expect(route, route[0]).to.include(AuthorizationMiddleware.ensureUserCanWriteProjectContent)
    }
  })

  it('protects global web settings and probe routes', async function () {
    const { default: AuthorizationMiddleware } = await import('../../../../../app/src/Features/Authorization/AuthorizationMiddleware.mjs')
    const { default: SessionManager } = await import('../../../../../app/src/Features/Authentication/SessionManager.mjs')
    const { default: AdminAuthorizationHelper } = await import('../../../../../app/src/Features/Helpers/AdminAuthorizationHelper.mjs')
    const originalWeb = Settings.aiAssist.webToolsEnabled
    Settings.aiAssist.webToolsEnabled = true
    try {
      await routerModule.apply(webRouter)
      const login = sinon.stub(SessionManager, 'isUserLoggedIn')
      const user = sinon.stub(SessionManager, 'getSessionUser').returns({})
      const admin = sinon.stub(AdminAuthorizationHelper, 'hasAdminAccess')
      const { default: manager } = await import('../../../../../app/src/Features/Authorization/AuthorizationManager.mjs')
      const siteAdmin = sinon.stub(manager.promises, 'isUserSiteAdmin').resolves(true)
      try {
        for (const method of ['get', 'put']) {
          const route = webRouter[method].args.find(call => call[0] === '/admin/ai/api/web-tools')
          const res = { status: sinon.stub().returnsThis(), json: sinon.stub() }
          const next = sinon.spy()
          login.returns(false)
          await route[1]({ session: {} }, res, next)
          expect(res.status.lastCall.args[0]).to.equal(401)
          login.returns(true)
          admin.returns(false)
          await route[1]({ session: {} }, res, next)
          expect(res.status.lastCall.args[0]).to.equal(403)
          admin.returns(true)
          await route[1]({ session: {} }, res, next)
          expect(next.calledOnce).to.equal(true)
        }
      } finally { login.restore(); user.restore(); admin.restore(); siteAdmin.restore() }
      const probe = webRouter.post.args.find(call => call[0] === '/ai-assist/web-search/test')
      expect(probe).to.include(AuthorizationMiddleware.ensureUserIsSiteAdmin)
    } finally { Settings.aiAssist.webToolsEnabled = originalWeb }
  })

  it('registers chat history routes', async function () {
    await routerModule.apply(webRouter)

    const getRoutes = webRouter.get.args.map((call) => call[0])
    expect(getRoutes).to.include('/ai-assist/projects/:Project_id/chats')
    expect(getRoutes).to.include(
      '/ai-assist/projects/:Project_id/chats/:chatId',
    )
    expect(webRouter.put.args.map((call) => call[0])).to.include(
      '/ai-assist/projects/:Project_id/chats/:chatId',
    )
    expect(webRouter.delete.args.map((call) => call[0])).to.include(
      '/ai-assist/projects/:Project_id/chats/:chatId',
    )
    const generateTitleRoute = webRouter.post.args.find(
      (call) =>
        call[0] ===
        '/ai-assist/projects/:Project_id/chats/:chatId/generate-title',
    )
    const providerModelsRoute = webRouter.post.args.find(
      (call) => call[0] === '/ai-assist/providers/models',
    )
    expect(generateTitleRoute).to.have.length(6)
    expect(generateTitleRoute[4]).to.equal(providerModelsRoute[3])
  })

  it('registers the routes for messages sent into a running run', async function () {
    await routerModule.apply(webRouter)

    expect(webRouter.post.args.map((call) => call[0])).to.include(
      '/ai-assist/projects/:Project_id/runs/:runId/message',
    )
    expect(webRouter.delete.args.map((call) => call[0])).to.include(
      '/ai-assist/projects/:Project_id/runs/:runId/message/:messageId',
    )
  })

  it('registers checkpoint and rewind routes with write authorization', async function () {
    await routerModule.apply(webRouter)

    const postRoutes = webRouter.post.args.map((call) => call[0])
    expect(postRoutes).to.include(
      '/ai-assist/projects/:Project_id/chats/:chatId/rewind/check',
    )
    expect(postRoutes).to.include(
      '/ai-assist/projects/:Project_id/chats/:chatId/rewind',
    )
    const checkRoute = webRouter.post.args.find(
      (call) =>
        call[0] ===
        '/ai-assist/projects/:Project_id/chats/:chatId/rewind/check',
    )
    expect(checkRoute).to.have.length(5)
    const rewindRoute = webRouter.post.args.find(
      (call) =>
        call[0] === '/ai-assist/projects/:Project_id/chats/:chatId/rewind',
    )
    expect(rewindRoute).to.have.length(5)
    const forkRoute = webRouter.post.args.find(
      (call) =>
        call[0] ===
        '/ai-assist/projects/:Project_id/chats/:chatId/checkpoints/fork',
    )
    expect(forkRoute).to.have.length(6)
  })
})

describe('AiAssistRunRouter async handlers', function () {
  it('passes a rejected controller promise to next instead of leaving the request hanging', async function () {
    const { default: AiAssistRunController } =
      await import('../../../app/src/AiAssistRunController.mjs')
    // Set after the import: ModuleSettings rebuilds aiAssist when it loads
    const origEnabled = Settings.aiAssist?.enabled
    Settings.aiAssist = { ...(Settings.aiAssist || {}), enabled: true }
    const stopRun = sinon
      .stub(AiAssistRunController, 'stopRun')
      .rejects(new Error('boom'))
    try {
      const webRouter = {
        get: sinon.stub(),
        post: sinon.stub(),
        put: sinon.stub(),
        patch: sinon.stub(),
        delete: sinon.stub(),
      }
      await routerModule.apply(webRouter)
      const route = webRouter.post.args.find(
        (call) =>
          call[0] === '/ai-assist/projects/:Project_id/runs/:runId/stop',
      )
      const handler = route.at(-1)
      const error = await new Promise((resolve) => {
        handler({ params: {}, session: {} }, {}, resolve)
      })
      expect(error.message).to.equal('boom')
      expect(stopRun.called).to.be.true
    } finally {
      stopRun.restore()
      Settings.aiAssist.enabled = origEnabled
    }
  }, 20000)
})
