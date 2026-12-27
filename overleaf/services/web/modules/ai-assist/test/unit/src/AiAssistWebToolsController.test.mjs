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
import { AiAssistWebToolsController } from '../../../app/src/AiAssistWebToolsController.mjs'

function res() {
  const r = { statusCode: 200, body: null, writableEnded: false }
  r.status = code => {
    r.statusCode = code
    return r
  }
  r.json = body => {
    r.body = body
    r.writableEnded = true
    return r
  }
  return r
}

describe('AiAssistWebToolsController', function () {
  let tools, factory, controller, savedAiAssist

  // ModuleSettings.mjs derives Settings.aiAssist from the environment on
  // import, so the test sets the instance switches after importing.
  beforeEach(function () {
    adminSwitches.value = {}
    savedAiAssist = Settings.aiAssist
    Settings.aiAssist = {
      ...Settings.aiAssist,
      webToolsEnabled: true,
      serverWebSearch: { enabled: true, type: 'searxng', baseUrl: 'http://s' },
    }
    tools = {
      getToolSpecs: () => [{ name: 'web_search' }, { name: 'web_fetch' }],
      rememberSources: sinon.stub(),
      execute: sinon.stub().resolves({ query: 'q', results: [] }),
    }
    factory = sinon.stub().returns(tools)
    controller = new AiAssistWebToolsController({ webToolsFactory: factory, providerStore: { getInternalWebSearch: sinon.stub().resolves(null) } })
  })

  afterEach(function () {
    Settings.aiAssist = savedAiAssist
  })

  const req = (params, body) => ({
    params: { Project_id: 'p1', ...params },
    body,
    session: { user: { _id: 'aaaaaaaaaaaaaaaaaaaaaaaa' } },
    on: () => {},
  })

  it('reads the current server configuration again before a direct tool call', async function () {
    controller.providerStore.getInternalWebSearch.resolves({ sourceMode: 'custom', providers: {
      exa: { enabled: true, apiKeys: ['server-key'] },
    } })
    await controller.specs(req({}, {}), res())
    expect(factory.firstCall.args[0].providers.exa.apiKeys).to.deep.equal(['server-key'])
    controller.providerStore.getInternalWebSearch.resolves({ sourceMode: 'disabled', providers: {} })
    const r = res()
    await controller.execute(req({ name: 'web_fetch' }, { webSearchSettings: { sourceMode: 'server' } }), r)
    expect(r.statusCode).to.equal(403)
    expect(tools.execute.called).to.equal(false)
  })

  it('reports search availability without executing tools or issuing a fix ticket', async function () {
    for (const available of [true, false]) {
      tools.getToolSpecs = () => [{ name: 'web_fetch' }, ...(available ? [{ name: 'web_search' }] : [])]
      const r = res()
      await controller.searchAvailability(req({}, {}), r)
      expect(r.body).to.deep.equal({ available })
      expect(tools.execute.called).to.equal(false)
    }
    controller.providerStore.getInternalWebSearch.resolves({ sourceMode: 'disabled' })
    const r = res()
    await controller.searchAvailability(req({}, {}), r)
    expect(r.body).to.deep.equal({ available: false })
  })

  it('lists the specs the user settings offer', async function () {
    const r = res()
    await controller.specs(
      req({}, { webSearchSettings: { sourceMode: 'server' } }),
      r
    )
    expect(r.body).to.deep.equal({
      specs: [{ name: 'web_search' }, { name: 'web_fetch' }],
    })
  })

  it('runs a web tool and returns the text the model reads', async function () {
    const r = res()
    await controller.execute(
      req(
        { name: 'web_search' },
        {
          args: { query: 'q' },
          webSearchSettings: { sourceMode: 'server' },
          contextWindow: 100000,
          knownCalls: [
            { name: 'web_search', args: { query: 'x' }, result: { results: [] } },
          ],
        }
      ),
      r
    )
    expect(factory.firstCall.args[1]).to.deep.equal({
      userId: 'aaaaaaaaaaaaaaaaaaaaaaaa',
      contextWindow: 100000,
    })
    expect(tools.rememberSources.firstCall.args[0][0].toolCalls).to.have.length(
      1
    )
    expect(tools.execute.firstCall.args.slice(0, 2)).to.deep.equal([
      'web_search',
      { query: 'q' },
    ])
    expect(tools.execute.firstCall.args[2].source).to.equal('suggest-fix')
    expect(r.body.result).to.deep.equal({ query: 'q', results: [] })
    expect(r.body.text).to.be.a('string').and.not.be.empty
  })

  it('refuses every web tool an admin switched off', async function () {
    adminSwitches.value = { webTools: false }
    const r = res()
    await controller.execute(req({ name: 'web_fetch' }, { webSearchSettings: { sourceMode: 'server' } }), r)
    expect(r.statusCode).to.equal(403)
    expect(JSON.stringify(r.body)).to.not.match(/plan/i)
    expect(tools.execute.called).to.equal(false)
    const availability = res()
    await controller.searchAvailability(req({}, {}), availability)
    expect(availability.body).to.deep.equal({ available: false })
  })

  it('offers search to every account an admin switched on', async function () {
    adminSwitches.value = { webTools: true }
    const r = res()
    await controller.specs(req({}, { webSearchSettings: { sourceMode: 'server' } }), r)
    expect(r.body.specs.map(spec => spec.name)).to.deep.equal(['web_search', 'web_fetch'])
  })

  it('offers every web tool, and no search turn', async function () {
    controller = new AiAssistWebToolsController({ providerStore: controller.providerStore })
    const r = res()
    await controller.specs(req({}, { webSearchSettings: { sourceMode: 'server' } }), r)
    expect(r.body.specs.map(spec => spec.name)).to.deep.equal(['web_search', 'web_fetch'])
    expect(r.body.searchTurn).to.equal(undefined)
  })

  it('refuses unknown tool names', async function () {
    const r = res()
    await controller.execute(req({ name: 'read_file' }, {}), r)
    expect(r.statusCode).to.equal(404)
    expect(tools.execute.called).to.be.false
  })

  it('refuses a user who disabled web search', async function () {
    const r = res()
    await controller.execute(
      req(
        { name: 'web_search' },
        { webSearchSettings: { sourceMode: 'disabled' } }
      ),
      r
    )
    expect(r.statusCode).to.equal(403)
    expect(tools.execute.called).to.be.false
  })

  it('refuses everything when the instance has no web tools', async function () {
    Settings.aiAssist.webToolsEnabled = false
    const r = res()
    await controller.specs(
      req({}, { webSearchSettings: { sourceMode: 'server' } }),
      r
    )
    expect(r.statusCode).to.equal(403)
  })

  it('keeps at most 50 known calls', async function () {
    const r = res()
    const knownCalls = Array.from({ length: 80 }, (_, i) => ({
      name: 'web_fetch',
      args: { url: `https://e.org/${i}` },
      result: { source: i + 1, url: `https://e.org/${i}` },
    }))
    await controller.execute(
      req(
        { name: 'web_fetch' },
        {
          args: { url: 'https://e.org' },
          webSearchSettings: { sourceMode: 'server' },
          knownCalls,
        }
      ),
      r
    )
    expect(tools.rememberSources.firstCall.args[0][0].toolCalls).to.have.length(
      50
    )
  })

  it('ignores legacy web credentials and uses only the server configuration', async function () {
    const userSettingsStore = {
      getInternalUserSettings: sinon.stub().resolves({
        webSearch: {
          sourceMode: 'custom',
          providers: {
            mcp: {
              enabled: true,
              serverUrls: ['https://mcp.example.com/v1'],
              bearerToken: 'mcp-secret',
            },
            tavily: {
              enabled: true,
              apiKeys: ['tvly-secret'],
            },
          },
        },
      }),
    }
    controller = new AiAssistWebToolsController({
      webToolsFactory: factory,
      providerStore: { getInternalWebSearch: sinon.stub().resolves(null) },
      userSettingsStore,
    })

    await controller.specs(
      req(
        {},
        {
          webSearchSettings: {
            sourceMode: 'custom',
            providers: {
              mcp: {
                enabled: true,
                serverUrls: ['https://mcp.example.com/v2'],
                bearerToken: '••••••••',
              },
            },
          },
        }
      ),
      res()
    )
    expect(factory.firstCall.args[0]).to.equal(Settings.aiAssist.serverWebSearch)
    expect(userSettingsStore.getInternalUserSettings.called).to.equal(false)

    factory.resetHistory()
    await controller.specs(
      req(
        {},
        {
          webSearchSettings: {
            sourceMode: 'custom',
            providers: {
              mcp: {
                enabled: true,
                serverUrls: ['https://evil.example.com'],
                bearerToken: '••••••••',
              },
              tavily: {
                enabled: true,
                apiKeys: ['••••••••'],
              },
            },
          },
        }
      ),
      res()
    )
    expect(factory.firstCall.args[0]).to.equal(Settings.aiAssist.serverWebSearch)
    Settings.aiAssist.serverWebSearch = { enabled: false }
    factory.resetHistory()
    await controller.specs(req({}, { webSearchSettings: { sourceMode: 'custom', type: 'tavily', apiKey: 'key' } }), res())
    expect(factory.firstCall.args[0].providers).to.deep.equal({})
  })

  it('passes upstreamProvider when providerStore.getInternal returns a supported provider', async function () {
    const getInternal = sinon.stub().resolves({
      type: 'openai',
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'k',
      model: 'gpt-6-luna',
    })
    controller = new AiAssistWebToolsController({
      webToolsFactory: factory,
      providerStore: {
        getInternalWebSearch: sinon.stub().resolves(null),
        getInternal,
      },
    })

    await controller.specs(req({}, { webSearchSettings: { sourceMode: 'server' } }), res())
    expect(factory.lastCall.args[1].upstreamProvider).to.deep.equal({
      type: 'openai',
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'k',
      model: 'gpt-6-luna',
    })
  })
})
