import { expect } from 'chai'
import sinon from 'sinon'
import { registerCommentTools } from '../../../../src/tools/comments.js'
import { CODES, OverleafApiError } from '../../../../src/errors.js'

const TOKEN = 'olp_0123456789abcdef'
const CTX = { http: { authInfo: { token: TOKEN } } }

function fakeServer() {
  const tools = new Map()
  return {
    tools,
    registerTool(name, config, handler) {
      tools.set(name, { config, handler })
    },
    call(name, args, ctx = CTX) {
      return tools.get(name).handler(args, ctx)
    },
  }
}

async function validOutput(server, name, result) {
  const { config } = server.tools.get(name)
  const validated = await config.outputSchema['~standard'].validate(
    result.structuredContent
  )
  expect(validated.issues, JSON.stringify(validated.issues)).to.be.undefined
}

const thread = {
  threadId: 't1',
  path: '/main.tex',
  startLine: 3,
  endLine: 4,
  text: 'Alpha\n  beta  gamma',
  messages: [{ author: 'Ann', content: 'line one\nline two' }],
}

describe('comment tools', function () {
  let client, server

  beforeEach(function () {
    client = {
      get: sinon.stub(),
      post: sinon.stub(),
    }
    server = fakeServer()
    registerCommentTools(server, { client, staticToken: '' })
  })

  it('registers the two comment tools', function () {
    expect([...server.tools.keys()]).to.deep.equal([
      'list_comments',
      'add_comment',
    ])
  })

  it('every tool states all four annotation hints, and add_comment is not destructive', function () {
    for (const [name, { config }] of server.tools) {
      for (const hint of [
        'readOnlyHint',
        'destructiveHint',
        'idempotentHint',
        'openWorldHint',
      ]) {
        expect(config.annotations[hint], `${name} ${hint}`).to.be.a('boolean')
      }
    }
    expect(server.tools.get('add_comment').config.annotations.destructiveHint).to.equal(false)
  })

  it('list_comments requests one document when a path is given', async function () {
    client.get.resolves({ comments: [] })
    await server.call('list_comments', { projectId: 'p1', path: 'main.tex' })
    expect(client.get.firstCall.args[1]).to.equal('/projects/p1/comments')
    expect(client.get.firstCall.args[2]).to.deep.equal({ path: '/main.tex' })
  })

  it('list_comments requests the whole project without a path', async function () {
    client.get.resolves({ comments: [] })
    await server.call('list_comments', { projectId: 'p1' })
    expect(client.get.firstCall.args[2]).to.deep.equal({ path: undefined })
  })

  it('list_comments renders each thread with its lines, a collapsed quote and indented messages', async function () {
    client.get.resolves({ comments: [thread] })
    const result = await server.call('list_comments', { projectId: 'p1' })
    expect(result.structuredContent.summary).to.equal('1 open comment(s)')
    expect(result.content[0].text).to.equal(
      [
        '1 open comment(s)',
        '/main.tex:3-4  "Alpha beta gamma"',
        '  Ann: line one',
        '  line two',
      ].join('\n')
    )
    expect(result.structuredContent.data.comments).to.deep.equal([thread])
    await validOutput(server, 'list_comments', result)
  })

  it('list_comments says when there are no open comments, naming the document', async function () {
    client.get.resolves({ comments: [] })
    const whole = await server.call('list_comments', { projectId: 'p1' })
    expect(whole.structuredContent.summary).to.equal('No open comments')
    expect(whole.content[0].text).to.equal('No open comments')
    await validOutput(server, 'list_comments', whole)

    const one = await server.call('list_comments', { projectId: 'p1', path: '/main.tex' })
    expect(one.structuredContent.summary).to.equal('No open comments in /main.tex')
  })

  it('add_comment posts the exact body and reports the commented lines', async function () {
    const added = {
      threadId: 't2',
      path: '/main.tex',
      startLine: 2,
      endLine: 3,
      text: 'two\nthree',
    }
    client.post.resolves(added)
    const result = await server.call('add_comment', {
      projectId: 'p1',
      path: 'main.tex',
      startLine: 2,
      endLine: 3,
      comment: 'Check this',
    })
    expect(client.post.firstCall.args[1]).to.equal('/projects/p1/comments')
    expect(client.post.firstCall.args[2]).to.deep.equal({
      path: '/main.tex',
      startLine: 2,
      endLine: 3,
      comment: 'Check this',
    })
    expect(result.structuredContent.summary).to.equal('Commented on /main.tex:2-3')
    expect(result.content[0].text).to.equal(
      'Commented on /main.tex:2-3\n"two three"'
    )
    expect(result.structuredContent.data).to.deep.equal(added)
    await validOutput(server, 'add_comment', result)
  })

  it('add_comment refuses an endLine before startLine without posting', async function () {
    const result = await server.call('add_comment', {
      projectId: 'p1',
      path: '/main.tex',
      startLine: 5,
      endLine: 4,
      comment: 'Backwards',
    })
    expect(client.post.called).to.equal(false)
    expect(result.isError).to.equal(true)
    expect(result.structuredContent.error.code).to.equal(CODES.VALIDATION_ERROR)
    expect(result.structuredContent.error.message).to.include('endLine 4 is before startLine 5')
    expect(result.structuredContent.error.hint).to.include('endLine')
  })

  it('a switched-off review comes through as forbidden with its hint', async function () {
    client.post.rejects(
      new OverleafApiError(CODES.FORBIDDEN, 'review tools are off', 403, {
        hint: 'The user has AI review functions switched off; do not retry.',
      })
    )
    const result = await server.call('add_comment', {
      projectId: 'p1',
      path: '/main.tex',
      startLine: 1,
      endLine: 1,
      comment: 'Note',
    })
    expect(result.isError).to.equal(true)
    expect(result.structuredContent.error.code).to.equal(CODES.FORBIDDEN)
    expect(result.structuredContent.error.hint).to.equal(
      'The user has AI review functions switched off; do not retry.'
    )
  })

  it('a conflict on list_comments comes through as conflict with its hint', async function () {
    client.get.rejects(
      new OverleafApiError(CODES.CONFLICT, 'document changed', 409, {
        hint: 'Re-read the current state, then retry.',
      })
    )
    const result = await server.call('list_comments', { projectId: 'p1', path: '/main.tex' })
    expect(result.isError).to.equal(true)
    expect(result.structuredContent.error.code).to.equal(CODES.CONFLICT)
    expect(result.structuredContent.error.hint).to.equal('Re-read the current state, then retry.')
  })
})
