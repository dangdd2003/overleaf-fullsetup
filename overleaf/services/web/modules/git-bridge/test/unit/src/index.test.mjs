import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import sinon from 'sinon'
import nock from 'nock'
import Settings from '@overleaf/settings'
import GitBridgeModule from '../../../index.mjs'
import GitBridgeRouter from '../../../app/src/GitBridgeRouter.mjs'

describe('git-bridge WebModule', () => {
  it('exposes name and router', () => {
    expect(GitBridgeModule.name).toBe('git-bridge')
    expect(typeof GitBridgeModule.router?.apply).toBe('function')
  })

  it('does nothing when GIT_BRIDGE_ENABLED is false', () => {
    const orig = Settings.enableGitBridge
    Settings.enableGitBridge = false
    try {
      const applySpy = sinon.spy(GitBridgeRouter, 'apply')
      try {
        GitBridgeModule.router.apply({}, {}, {})
        expect(applySpy.called).toBe(false)
      } finally {
        applySpy.restore()
      }
    } finally {
      Settings.enableGitBridge = orig
    }
  })

  it('delegates to GitBridgeRouter.apply when enabled', () => {
    const orig = Settings.enableGitBridge
    Settings.enableGitBridge = true
    try {
      const applySpy = sinon.spy(GitBridgeRouter, 'apply')
      try {
        const webRouter = { get: sinon.stub(), post: sinon.stub() }
        const privateApiRouter = { get: sinon.stub(), post: sinon.stub() }
        const publicApiRouter = { get: sinon.stub(), post: sinon.stub() }
        GitBridgeModule.router.apply(webRouter, privateApiRouter, publicApiRouter)
        expect(applySpy.calledOnceWith(webRouter, privateApiRouter, publicApiRouter)).toBe(true)
      } finally {
        applySpy.restore()
      }
    } finally {
      Settings.enableGitBridge = orig
    }
  })

  describe('when a project is purged', () => {
    const projectId = '60f1b4a9e1b2c3d4e5f6a7b8'
    let orig

    beforeEach(() => {
      orig = {
        enableGitBridge: Settings.enableGitBridge,
        gitBridgePublicBaseUrl: Settings.gitBridgePublicBaseUrl,
      }
      Settings.enableGitBridge = true
      Settings.gitBridgePublicBaseUrl = 'http://git-bridge'
    })

    afterEach(() => {
      Object.assign(Settings, orig)
      nock.cleanAll()
    })

    it('deletes its repository from git-bridge', async () => {
      const request = nock('http://git-bridge')
        .delete(`/api/projects/${projectId}`)
        .reply(200, {})
      await GitBridgeModule.hooks.promises.projectExpired(projectId)
      expect(request.isDone()).toBe(true)
    })

    it('does not stop the purge when git-bridge fails', async () => {
      const request = nock('http://git-bridge')
        .delete(`/api/projects/${projectId}`)
        .reply(500)
      await GitBridgeModule.hooks.promises.projectExpired(projectId)
      expect(request.isDone()).toBe(true)
    })

    it('sends nothing when the git bridge is off', async () => {
      Settings.enableGitBridge = false
      const request = nock('http://git-bridge')
        .delete(`/api/projects/${projectId}`)
        .reply(200, {})
      await GitBridgeModule.hooks.promises.projectExpired(projectId)
      expect(request.isDone()).toBe(false)
    })
  })
})
