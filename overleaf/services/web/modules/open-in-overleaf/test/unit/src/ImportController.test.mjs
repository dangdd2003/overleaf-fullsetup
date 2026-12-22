import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Settings from '@overleaf/settings'
import Controller from '../../../app/src/OpenInOverleafController.mjs'
import Manager from '../../../app/src/OpenInOverleafManager.mjs'
import Csrf from '../../../../../app/src/infrastructure/Csrf.mjs'

const { values, createProject, audit } = vi.hoisted(() => ({
  values: new Map(),
  createProject: vi.fn(),
  audit: vi.fn(),
}))
vi.mock('../../../../../app/src/infrastructure/RedisWrapper.mjs', () => ({
  default: {
    client: () => ({
      setex: (key, ttl, value) => values.set(key, value),
      multi: () => ({
        get: key => ({
          del: () => ({ exec: () => [values.get(key), values.delete(key)] }),
        }),
      }),
    }),
  },
}))
vi.mock('../../../../../app/src/Features/User/UserAuditLogHandler.mjs', () => ({
  default: { addEntryInBackground: audit },
}))
vi.mock('../../../app/src/OpenInOverleafManager.mjs', async original => {
  const mod = await original()
  return { default: { ...mod.default, createProject } }
})
function request(body, user = 'owner') {
  return {
    session: { user: { _id: user } },
    headers: {},
    method: 'POST',
    query: {},
    body,
    i18n: { translate: key => key },
    ip: '127.0.0.1',
  }
}
function response() {
  return {
    redirect: vi.fn(),
    render: vi.fn(),
    status: vi.fn().mockReturnThis(),
    set: vi.fn().mockReturnThis(),
  }
}
const next = err => {
  if (err) throw err
}

describe('Import consent', () => {
  beforeEach(() => {
    values.clear()
    createProject.mockResolvedValue({ project: { _id: 'abc' }, bytes: 10 })
  })
  afterEach(() => vi.restoreAllMocks())

  it('rejects mixed content, empty or mismatched entries, invalid engines and repeated scalar parameters', () => {
    for (const input of [
      { snip: 'x', zip_uri: 'data:,abc' },
      { snip: 'x', encoded_snip: 'y' },
      { snip_uri: ['a', ''], snip_name: ['x', 'y'] },
      { snip_uri: ['a', 'b'], snip_name: 'one.tex' },
      { snip: ['a', 'b'] },
      { snip: 'x', engine: 'unknown' },
      { snip_uri: ['a', 'b'], snip_name: ['a.tex', 'a.tex'] },
    ]) {
      expect(() => Controller.parseParams(request(input))).to.throw()
    }
  })

  it('uses validated input under request lockdown, including Unicode and escaped plus signs', () => {
    const req = {
      [Symbol.for('overleaf.lockdown.installed')]: true,
      [Symbol.for('overleaf.lockdown.rawBody')]: {
        encoded_snip: 'a%2Bb+%CE%B1',
      },
      [Symbol.for('overleaf.lockdown.rawQuery')]: {},
      [Symbol.for('overleaf.lockdown.rawParams')]: {},
      get body() {
        throw new Error('locked body')
      },
      get query() {
        throw new Error('locked query')
      },
    }
    expect(Controller.parseParams(req).snippet).toBe('a+b α')
  })

  it('previews links without fetching, confirms once and never audits URL queries', async () => {
    const req = {
      ...request({}),
      method: 'GET',
      query: { snip_uri: 'https://example.com/main.tex?private=1' },
    }
    const res = response()
    await Controller.openProject(req, res, next)
    expect(createProject).not.toHaveBeenCalled()
    const preview = res.render.mock.calls[0][1]
    expect(JSON.stringify(preview)).not.toContain('private=1')
    const confirm = request({ token: preview.token, action: 'import' })
    await Controller.confirmProject(
      request(confirm.body, 'another'),
      response(),
      next
    )
    expect(createProject).not.toHaveBeenCalled()
    await Promise.all([
      Controller.confirmProject(confirm, res, next),
      Controller.confirmProject(confirm, response(), next),
    ])
    expect(createProject).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(audit.mock.calls)).not.toContain('private=1')
    expect(audit.mock.calls[0][4]).toMatchObject({
      importHosts: ['example.com'],
      importFiles: 1,
      importBytes: 10,
    })
  })

  it('preserves a signed-out form without placing the source in the URL and cancels permanently', async () => {
    const res = response()
    await Controller.stashForLogin(
      request({ snip: 'secret-value' }, null),
      res,
      next
    )
    const url = new URL(
      res.redirect.mock.calls[0].at(-1),
      'https://example.com'
    )
    expect(url.href).not.toContain('secret-value')
    await Controller.openProject(
      {
        ...request({}),
        method: 'GET',
        query: { resume: url.searchParams.get('resume') },
      },
      res,
      next
    )
    const { token } = res.render.mock.calls[0][1]
    await Controller.confirmProject(
      request({ token, action: 'cancel' }),
      res,
      next
    )
    await Controller.confirmProject(
      request({ token, action: 'import' }),
      res,
      next
    )
    expect(values.size).toBe(0)
    expect(createProject).not.toHaveBeenCalled()
    expect(res.status).toHaveBeenCalledWith(422)
  })

  it('only skips confirmation for same-origin CSRF-validated posts', async () => {
    const req = request({ snip: 'x', _csrf: 'test' })
    req.headers.origin = new URL(Settings.siteUrl).origin
    const validate = vi
      .spyOn(Csrf.promises, 'validateToken')
      .mockResolvedValue(undefined)
    await Controller.openProject(req, response(), next)
    expect(validate).toHaveBeenCalledWith('test', req.session)
    expect(Manager.createProject).toHaveBeenCalledTimes(1)
    req.headers.origin = 'https://external.invalid'
    await Controller.openProject(req, response(), next)
    expect(Manager.createProject).toHaveBeenCalledTimes(1)
  })
})
