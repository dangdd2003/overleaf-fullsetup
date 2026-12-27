import { describe, it, beforeEach } from 'vitest'
import { expect } from 'chai'
import sinon from 'sinon'
import {
  createProviderClient,
  isOfficialOpenAiUrl,
} from '../../../app/src/AiAssistProviders.mjs'
import {
  clearExactCountCache,
  countRequestTokens,
  isCountUnsupported,
} from '../../../app/src/AiAssistContextUsage.mjs'

const tool = {
  name: 'read_file',
  description: 'Reads a file.',
  parameters: {
    type: 'object',
    properties: { path: { type: 'string' } },
    required: ['path'],
  },
}

const json = (status, body) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })

const errorReply = (status, message) =>
  json(status, { error: { message } })

/** The error a promise rejects with; fails the test if it resolves. */
async function rejects(promise) {
  try {
    await promise
  } catch (err) {
    return err
  }
  throw new Error('expected a rejection')
}

const OPENAI_COMPAT = 'https://llm.example.com/v1'

function compatClient(fetchFn, overrides = {}) {
  return createProviderClient({
    type: 'openai',
    apiKey: 'k',
    model: 'local-model',
    baseUrl: OPENAI_COMPAT,
    fetchFn,
    ...overrides,
  })
}

describe('token counts', function () {
  beforeEach(function () {
    clearExactCountCache()
  })

  describe('OpenAI on its own API', function () {
    it('asks the Responses route only, and never the Anthropic one, even on 404', async function () {
      const fetchFn = sinon.stub().callsFake(() => errorReply(404, 'Not Found'))
      const client = compatClient(fetchFn, {
        baseUrl: 'https://api.openai.com/v1',
      })

      await rejects(client.countTokens({}))
      expect(fetchFn.callCount).to.equal(1)
      expect(fetchFn.firstCall.args[0]).to.equal(
        'https://api.openai.com/v1/responses/input_tokens'
      )
    })
  })

  describe('OpenAI-compatible servers', function () {
    it('asks the Responses route first, then the Anthropic count route on 404', async function () {
      const fetchFn = sinon
        .stub()
        .onFirstCall()
        .callsFake(() => errorReply(404, 'Not Found'))
        .onSecondCall()
        .callsFake(() => json(200, { input_tokens: 17 }))
      const client = compatClient(fetchFn)

      expect(await client.countTokens({ system: 'Be brief.', tools: [tool] })).to.equal(17)
      expect(fetchFn.callCount).to.equal(2)
      const [url, init] = fetchFn.secondCall.args
      expect(url).to.equal('https://llm.example.com/v1/messages/count_tokens')
      expect(init.method).to.equal('POST')
      expect(init.headers.Authorization).to.equal('Bearer k')
      expect(init.headers['x-api-key']).to.equal('k')
      expect(init.headers['anthropic-version']).to.equal('2023-06-01')
      const body = JSON.parse(init.body)
      expect(body.model).to.equal('local-model')
      expect(body.system).to.equal('Be brief.')
      expect(body.messages).to.deep.equal([{ role: 'user', content: 'x' }])
      expect(body.tools).to.deep.equal([
        {
          name: 'read_file',
          description: 'Reads a file.',
          input_schema: body.tools[0].input_schema,
        },
      ])
    })

    it('remembers the Anthropic route for the base URL, so later counts make one request', async function () {
      const fetchFn = sinon
        .stub()
        .onFirstCall()
        .callsFake(() => errorReply(404, 'Not Found'))
        .onSecondCall()
        .callsFake(() => json(200, { input_tokens: 5 }))
        .onThirdCall()
        .callsFake(() => json(200, { input_tokens: 6 }))
      const client = compatClient(fetchFn)

      expect(await client.countTokens({})).to.equal(5)
      expect(await client.countTokens({})).to.equal(6)
      expect(fetchFn.callCount).to.equal(3)
      expect(fetchFn.thirdCall.args[0]).to.equal(
        'https://llm.example.com/v1/messages/count_tokens'
      )
    })

    it('uses the Responses route alone when it works (llama.cpp-like)', async function () {
      const fetchFn = sinon.stub().callsFake(() => json(200, { input_tokens: 9 }))
      const client = compatClient(fetchFn)

      expect(await client.countTokens({ messages: [{ role: 'user', content: 'hi' }] })).to.equal(9)
      expect(fetchFn.callCount).to.equal(1)
      const [url, init] = fetchFn.firstCall.args
      expect(url).to.equal('https://llm.example.com/v1/responses/input_tokens')
      expect(JSON.parse(init.body).input).to.be.an('array')
    })

    it('sends no key headers when there is no key', async function () {
      const fetchFn = sinon
        .stub()
        .onFirstCall()
        .callsFake(() => errorReply(404, 'Not Found'))
        .onSecondCall()
        .callsFake(() => json(200, { input_tokens: 3 }))
      const client = compatClient(fetchFn, { apiKey: '' })

      await client.countTokens({})
      const headers = fetchFn.secondCall.args[1].headers
      expect(headers['x-api-key']).to.equal(undefined)
      expect(headers.Authorization).to.equal(undefined)
      expect(headers['anthropic-version']).to.equal('2023-06-01')
    })

    it('gives null from countRequestTokens when both routes are missing, and asks no request on the next call', async function () {
      const fetchFn = sinon.stub().callsFake(() => errorReply(404, 'Not Found'))
      const client = compatClient(fetchFn)
      const request = { type: 'openai', messages: [{ role: 'user', content: 'a' }] }

      expect(await countRequestTokens(client, request)).to.equal(null)
      expect(fetchFn.callCount).to.equal(2)
      expect(await countRequestTokens(client, request)).to.equal(null)
      expect(fetchFn.callCount).to.equal(2)
    })

    it('forgets the remembered route when it reports missing, then asks both routes again', async function () {
      const fetchFn = sinon
        .stub()
        .onCall(0).callsFake(() => errorReply(404, 'Not Found'))
        .onCall(1).callsFake(() => json(200, { input_tokens: 4 }))
        .onCall(2).callsFake(() => errorReply(404, 'Not Found'))
        .onCall(3).callsFake(() => errorReply(404, 'Not Found'))
      const client = compatClient(fetchFn)

      expect(await client.countTokens({})).to.equal(4)
      await rejects(client.countTokens({}))
      expect(fetchFn.callCount).to.equal(3)
      await rejects(client.countTokens({}))
      expect(fetchFn.callCount).to.equal(5)
      expect(fetchFn.getCall(3).args[0]).to.equal(
        'https://llm.example.com/v1/responses/input_tokens'
      )
    })

    it('does not try the Anthropic route after a 401, 429 or 500 on the first route', async function () {
      for (const status of [401, 429, 500]) {
        clearExactCountCache()
        const fetchFn = sinon.stub().callsFake(() => errorReply(status, 'nope'))
        const client = compatClient(fetchFn)

        await rejects(client.countTokens({}))
        expect(fetchFn.callCount, `status ${status}`).to.equal(1)
      }
    })

    it('does not try the Anthropic route after a 400 about the request', async function () {
      const fetchFn = sinon
        .stub()
        .callsFake(() => errorReply(400, 'invalid tool schema'))
      const client = compatClient(fetchFn)

      await rejects(client.countTokens({}))
      expect(fetchFn.callCount).to.equal(1)
    })

    it('aborts both routes with the caller signal', async function () {
      const fetchFn = sinon.spy((url, init) => {
        return new Promise((resolve, reject) => {
          init.signal.addEventListener('abort', () =>
            reject(new DOMException('aborted', 'AbortError'))
          )
        })
      })
      const client = compatClient(fetchFn)
      const controller = new AbortController()
      const pending = client.countTokens({ signal: controller.signal })
      controller.abort()

      await rejects(pending)
      expect(fetchFn.callCount).to.equal(1)
      expect(fetchFn.firstCall.args[1].signal.aborted).to.equal(true)
    })
  })

  describe('a missing count', function () {
    const reply200 = body => json(200, body)

    it('is refused for OpenAI, Anthropic and Google alike', async function () {
      const cases = [
        {
          client: createProviderClient({
            type: 'openai',
            apiKey: 'k',
            model: 'm',
            baseUrl: 'https://api.openai.com/v1',
            fetchFn: sinon.stub().resolves(reply200({ input_tokens: null })),
          }),
        },
        {
          client: createProviderClient({
            type: 'anthropic',
            apiKey: 'k',
            model: 'm',
            baseUrl: 'https://api.anthropic.com',
            fetchFn: sinon.stub().resolves(reply200({ input_tokens: 0 })),
          }),
        },
        {
          client: createProviderClient({
            type: 'google',
            apiKey: 'k',
            model: 'm',
            baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
            fetchFn: sinon.stub().resolves(reply200({})),
          }),
        },
      ]
      const messages = [{ role: 'user', content: 'hi' }]

      for (const { client } of cases) {
        expect((await rejects(client.countTokens({ messages }))).message).to.include('gave no count')
      }
    })
  })

  describe('image 400s', function () {
    it('does not switch counting off for a 400 about images', function () {
      expect(
        isCountUnsupported({ status: 400, message: 'image input is not supported' })
      ).to.equal(false)
      expect(
        isCountUnsupported({ status: 400, message: 'vision is not supported by this model' })
      ).to.equal(false)
      expect(
        isCountUnsupported({ status: 400, message: 'document input not supported' })
      ).to.equal(false)
    })

    it('still treats a route or model that is not found as unsupported', function () {
      expect(
        isCountUnsupported({ status: 400, message: 'Unknown endpoint /v1/responses/input_tokens: not found' })
      ).to.equal(true)
      expect(
        isCountUnsupported({ status: 400, message: 'method not supported' })
      ).to.equal(true)
      expect(
        isCountUnsupported({ status: 400, message: 'model not found' })
      ).to.equal(true)
    })

    it('keeps counting on after an image 400, without a day-long hold', async function () {
      const fetchFn = sinon
        .stub()
        .callsFake(() => errorReply(400, 'image input is not supported'))
      const client = compatClient(fetchFn, { baseUrl: 'https://api.openai.com/v1' })
      const request = { type: 'openai', messages: [{ role: 'user', content: 'a' }] }

      expect(await countRequestTokens(client, request)).to.equal(null)
      expect(await countRequestTokens(client, request)).to.equal(null)
      expect(fetchFn.callCount).to.equal(2)
    })
  })

  describe('request conversion', function () {
    it('converts images, system and tools into the Anthropic wire shape on the second route', async function () {
      const fetchFn = sinon
        .stub()
        .onFirstCall()
        .callsFake(() => errorReply(404, 'Not Found'))
        .onSecondCall()
        .callsFake(() => json(200, { input_tokens: 21 }))
      const client = compatClient(fetchFn)
      const messages = [
        {
          role: 'user',
          content: 'look',
          images: [{ mediaType: 'image/png', data: 'iVBORw0KGgo=' }],
        },
      ]

      expect(await client.countTokens({ system: 'S', messages, tools: [tool] })).to.equal(21)
      const body = JSON.parse(fetchFn.secondCall.args[1].body)
      expect(body.system).to.equal('S')
      expect(body.tools[0].name).to.equal('read_file')
      expect(body.tools[0].input_schema).to.be.an('object')
      expect(body.messages[0].role).to.equal('user')
      const parts = body.messages[0].content
      expect(JSON.stringify(parts)).to.include('iVBORw0KGgo=')
      expect(parts.find(p => p.type === 'image')).to.be.an('object')
    })

    it('keeps the Responses body as before on the first route', async function () {
      const fetchFn = sinon.stub().callsFake(() => json(200, { input_tokens: 2 }))
      const client = compatClient(fetchFn)

      await client.countTokens({ system: 'S', tools: [tool] })
      const body = JSON.parse(fetchFn.firstCall.args[1].body)
      expect(body.instructions).to.equal('S')
      expect(body.tools[0].type).to.equal('function')
      expect(body.system).to.equal(undefined)
    })
  })

  it('treats only the api.openai.com host as official', function () {
    expect(isOfficialOpenAiUrl('https://api.openai.com/v1')).to.equal(true)
    expect(isOfficialOpenAiUrl(OPENAI_COMPAT)).to.equal(false)
  })
})
