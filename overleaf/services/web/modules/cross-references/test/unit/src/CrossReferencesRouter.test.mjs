import express from 'express'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  addDoc,
  mockProject,
  PROJECT_ID,
  project,
  reset,
  spies,
} from './helpers.mjs'

const state = { override: undefined, userId: 'user-1' }
const features = '../../../../../app/src/Features'

mockProject()
vi.doMock(
  '../../../../admin-user-management/app/src/AdminUserFeatures.mjs',
  () => ({
    getAdminOverride: async () => ({ crossReferences: state.override }),
  })
)
vi.doMock(`${features}/Authentication/SessionManager.mjs`, () => ({
  default: { getLoggedInUserId: () => state.userId },
}))
vi.doMock(`${features}/Authentication/AuthenticationController.mjs`, () => ({
  default: {
    requireLogin: () => (req, res, next) =>
      state.userId ? next() : res.sendStatus(401),
  },
}))
const allow = roles => (req, res, next) =>
  roles.includes(project.privilege) ? next() : res.sendStatus(403)
vi.doMock(`${features}/Authorization/AuthorizationMiddleware.mjs`, () => ({
  default: {
    ensureUserCanReadProject: allow(['owner', 'review', 'readOnly']),
    ensureUserCanWriteOrReviewProjectContent: allow(['owner', 'review']),
  },
}))
vi.doMock(`${features}/Authorization/AuthorizationManager.mjs`, () => ({
  default: {
    promises: { getPrivilegeLevelForProject: async () => project.privilege },
  },
}))
vi.doMock(`${features}/Project/ProjectGetter.mjs`, () => ({
  default: {
    promises: {
      getProject: async () => ({ track_changes: project.trackChanges }),
    },
  },
}))
vi.doMock(`${features}/TokenAccess/TokenAccessHandler.mjs`, () => ({
  default: { getRequestToken: () => undefined },
}))
vi.doMock(`${features}/Security/RateLimiterMiddleware.mjs`, () => ({
  default: { rateLimit: () => (req, res, next) => next() },
}))
vi.doMock('../../../../../app/src/infrastructure/RateLimiter.mjs', () => ({
  RateLimiter: class {},
}))

const { default: Module } = await import('../../../index.mjs')
const { clearCache } = await import('../../../app/src/ProjectIndex.mjs')

async function request(path, body) {
  const app = express()
  app.use(express.json())
  app.use((req, res, next) => {
    res.locals.ExposedSettings = { siteUrl: 'x' }
    next()
  })
  Module.router.apply(app)
  app.get('/project/:id', (req, res) => res.json(res.locals.ExposedSettings))
  // Express tells an error handler by its four parameters
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => res.sendStatus(400))
  const server = app.listen(0, '127.0.0.1')
  await new Promise(resolve => server.once('listening', resolve))
  try {
    const res = await fetch(
      `http://127.0.0.1:${server.address().port}${path}`,
      body && {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }
    )
    const text = await res.text()
    return {
      status: res.status,
      body: text.startsWith('{') && JSON.parse(text),
    }
  } finally {
    server.close()
  }
}

const BASE = `/project/${PROJECT_ID}/cross-references`
const TARGET = `${BASE}/target?type=label&name=a`
const USAGES = `${BASE}/usages?type=macro&name=%5Ca`
const problemsPath = () => `${BASE}/doc/${project.docs[0].docId}/problems`
const RENAME = { type: 'label', from: 'a', to: 'b' }
const applyBody = () => ({
  ...RENAME,
  files: [{ docId: project.docs[0].docId, version: 1 }],
})

describe('CrossReferencesRouter', () => {
  beforeEach(() => {
    reset()
    clearCache()
    state.override = undefined
    state.userId = 'user-1'
    addDoc('/main.tex', '\\label{a}')
  })

  it('tells the editor page whether the account has the feature', async () => {
    const page = `/project/${PROJECT_ID}`
    expect((await request(page)).body.crossReferences).to.equal(true)
    state.override = false
    expect((await request(page)).body).to.deep.equal({
      siteUrl: 'x',
      crossReferences: false,
    })
  })

  it('answers the calls', async () => {
    expect((await request(TARGET)).body.target.kind).to.equal('other')
    const preview = await request(`${BASE}/rename/preview`, RENAME)
    expect(preview.body.total).to.equal(1)
    expect((await request(`${BASE}/rename`, applyBody())).body).to.deep.equal({
      renamed: [{ path: 'main.tex', count: 1 }],
      skipped: [],
    })
    expect((await request(USAGES)).body.total).to.equal(0)
    expect((await request(problemsPath())).body.problems).to.deep.equal([])
  })

  it('answers a rename error as JSON', async () => {
    const body = { ...RENAME, from: 'zz' }
    expect(await request(`${BASE}/rename/preview`, body)).to.deep.equal({
      status: 404,
      body: { error: 'not_found' },
    })
  })

  it('refuses a bad request', async () => {
    for (const query of ['type=x&name=a', 'type=label&name=a&doc_id=x']) {
      expect((await request(`${BASE}/target?${query}`)).status).to.equal(400)
    }
    expect((await request(`${BASE}/doc/x/problems`)).status).to.equal(400)
  })

  it('answers 403 when switched off for the account', async () => {
    state.override = false
    for (const [path, body] of [
      [TARGET],
      [USAGES],
      [problemsPath()],
      [`${BASE}/rename/preview`, RENAME],
      [`${BASE}/rename`, applyBody()],
    ]) {
      expect(await request(path, body)).to.deep.equal({
        status: 403,
        body: { error: 'feature_not_available' },
      })
    }
    expect(spies.flush).not.toHaveBeenCalled()
  })

  it('answers 401 without a login', async () => {
    state.userId = undefined
    expect((await request(TARGET)).status).to.equal(401)
    expect((await request(USAGES)).status).to.equal(401)
    expect((await request(problemsPath())).status).to.equal(401)
    const preview = await request(`${BASE}/rename/preview`, RENAME)
    expect(preview.status).to.equal(401)
    expect((await request(`${BASE}/rename`, applyBody())).status).to.equal(401)
  })

  it('lets a viewer see targets but not rename', async () => {
    project.privilege = 'readOnly'
    expect((await request(TARGET)).status).to.equal(200)
    expect((await request(USAGES)).status).to.equal(200)
    expect((await request(problemsPath())).status).to.equal(200)
    const preview = await request(`${BASE}/rename/preview`, RENAME)
    expect(preview.status).to.equal(403)
    expect((await request(`${BASE}/rename`, applyBody())).status).to.equal(403)
    expect(spies.setDocument).not.toHaveBeenCalled()
  })

  it.each([
    ['owner', false, false],
    ['owner', true, true],
    ['owner', { 'user-1': true }, true],
    ['review', false, true],
  ])('tracks changes for %s with %j: %s', async (role, setting, tracked) => {
    project.privilege = role
    project.trackChanges = setting
    await request(`${BASE}/rename`, applyBody())
    expect(spies.setDocument.mock.calls[0][5]).to.equal(tracked)
  })
})
