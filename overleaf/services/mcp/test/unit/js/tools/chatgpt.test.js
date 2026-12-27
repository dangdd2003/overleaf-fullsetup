import { expect } from 'chai'
import sinon from 'sinon'
import { registerChatGptTools } from '../../../../src/tools/chatgpt.js'
import { CODES, OverleafApiError } from '../../../../src/errors.js'

const CTX = { http: { authInfo: { token: 'olp_0123456789abcdef' } } }

describe('search', function () {
  let client, search

  beforeEach(function () {
    client = { get: sinon.stub() }
    client.get
      .withArgs(sinon.match.any, '/projects')
      .resolves({ projects: [{ id: 'p1', name: 'One' }, { id: 'p2', name: 'Two' }] })
    registerChatGptTools(
      {
        registerTool(name, config, handler) {
          if (name === 'search') search = () => handler({ query: 'fox' }, CTX)
        },
      },
      { client, siteUrl: 'https://overleaf.example.com' }
    )
  })

  const limited = new OverleafApiError(CODES.RATE_LIMITED, 'slow down', 429)

  it('reports an error instead of an empty result when projects cannot be searched', async function () {
    client.get.withArgs(sinon.match.any, sinon.match(/search$/)).rejects(limited)
    const result = await search()
    expect(result.isError).to.be.true
    expect(JSON.stringify(result)).to.include('slow down')
  })

  it('keeps the matches of the other projects when one fails', async function () {
    client.get.withArgs(sinon.match.any, '/projects/p1/search').rejects(limited)
    client.get
      .withArgs(sinon.match.any, '/projects/p2/search')
      .resolves({ matches: [{ path: '/main.tex' }] })
    const result = await search()
    expect(result.structuredContent.results).to.have.length(1)
  })
})
