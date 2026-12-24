import { expect } from 'chai'
import sinon from 'sinon'
import { registerReviewingTools } from '../../../../src/tools/reviewing.js'
import { CODES, OverleafApiError } from '../../../../src/errors.js'

const TOKEN = 'olp_0123456789abcdef'
const CTX = { http: { authInfo: { token: TOKEN } } }

const PLACE = { threadId: 't1', path: '/main.tex', startLine: 3, endLine: 4, text: 'Alpha\n  beta' }

describe('reviewing tools', function () {
  let client, tools

  const call = (name, args) => tools.get(name).handler({ projectId: 'p1', ...args }, CTX)

  /** The call's result, checked against the tool's own output schema. */
  async function callValid(name, args) {
    const result = await call(name, args)
    const validated = await tools
      .get(name)
      .config.outputSchema['~standard'].validate(result.structuredContent)
    expect(validated.issues, JSON.stringify(validated.issues)).to.be.undefined
    return result
  }

  beforeEach(function () {
    client = { get: sinon.stub(), post: sinon.stub() }
    tools = new Map()
    registerReviewingTools(
      { registerTool: (name, config, handler) => tools.set(name, { config, handler }) },
      { client, staticToken: '' }
    )
  })

  it('registers the six tools, and calls no write destructive', function () {
    expect([...tools.keys()]).to.deep.equal([
      'list_comments',
      'add_comment',
      'reply_comment',
      'resolve_comment',
      'list_reviews',
      'add_review',
    ])
    for (const [name, { config }] of tools) {
      expect(config.annotations.readOnlyHint, name).to.equal(name.startsWith('list_'))
      expect(config.annotations.destructiveHint, name).to.equal(false)
    }
  })

  it('list_comments shows each thread with its id, lines, quote and messages', async function () {
    const thread = {
      ...PLACE,
      messages: [{ author: 'Ann', content: 'one\ntwo', time: '2026-01-02T03:04:05.000Z' }],
    }
    client.get.resolves({ comments: [thread] })
    const result = await callValid('list_comments', { path: 'main.tex' })
    expect(client.get.firstCall.args.slice(1)).to.deep.equal([
      '/projects/p1/comments',
      { path: '/main.tex' },
    ])
    expect(result.content[0].text).to.equal(
      [
        '1 open comment(s)',
        't1  /main.tex:3-4  "Alpha beta"',
        '  Ann, 2026-01-02 03:04: one',
        '  two',
      ].join('\n')
    )
    expect(result.structuredContent.data.comments).to.deep.equal([thread])
  })

  it('the lists say so when nothing is there', async function () {
    client.get.resolves({ comments: [], reviews: [] })
    const comments = await callValid('list_comments', {})
    expect(comments.structuredContent.summary).to.equal(
      'No open comments. Resolved threads were not included: use includeResolved to list them.'
    )
    const reviews = await callValid('list_reviews', { path: '/a.tex' })
    expect(reviews.structuredContent.summary).to.equal('No tracked changes waiting in /a.tex')
  })

  it('list_comments with includeResolved also lists resolved threads, marked', async function () {
    const resolved = { ...PLACE, resolved: true, messages: [] }
    client.get.resolves({ comments: [resolved] })
    const result = await callValid('list_comments', { includeResolved: true })
    expect(client.get.firstCall.args.slice(1)).to.deep.equal([
      '/projects/p1/comments',
      { path: undefined, includeResolved: 'true' },
    ])
    expect(result.content[0].text).to.equal('1 comment(s)\nt1  /main.tex:3-4  "Alpha beta"  (resolved)')
    client.get.resolves({ comments: [] })
    const none = await callValid('list_comments', { includeResolved: true })
    expect(none.content[0].text).to.equal('No comments.')
  })

  it('add_comment sends the quoted text and names the new thread', async function () {
    client.post.resolves(PLACE)
    const args = { startLine: 3, endLine: 4, oldString: 'Alpha\n  beta', comment: 'Why?' }
    const result = await callValid('add_comment', { path: 'main.tex', ...args })
    expect(client.post.firstCall.args.slice(1)).to.deep.equal([
      '/projects/p1/comments',
      { path: '/main.tex', ...args },
    ])
    expect(result.structuredContent.summary).to.equal('Commented on /main.tex:3-4, thread t1')
  })

  it('reply_comment and resolve_comment post to the thread', async function () {
    client.post.onFirstCall().resolves(PLACE)
    client.post.onSecondCall().resolves({ ...PLACE, resolved: true })
    client.post.onThirdCall().resolves({ ...PLACE, resolved: false })
    await callValid('reply_comment', { threadId: 'a/b', comment: 'Done' })
    const resolved = await callValid('resolve_comment', { threadId: 't1' })
    const reopened = await callValid('resolve_comment', { threadId: 't1', reopen: true })
    expect(client.post.args.map(args => args.slice(1))).to.deep.equal([
      ['/projects/p1/comments/a%2Fb/reply', { comment: 'Done' }],
      ['/projects/p1/comments/t1/resolve', { reopen: false }],
      ['/projects/p1/comments/t1/resolve', { reopen: true }],
    ])
    expect(resolved.structuredContent.summary).to.include('Resolved the comment')
    expect(reopened.structuredContent.summary).to.include('Reopened the comment')
  })

  it('list_reviews shows what was added or deleted, by whom', async function () {
    const change = { path: '/main.tex', startLine: 2, endLine: 2, author: 'Bo', time: null }
    client.get.resolves({
      reviews: [
        { ...change, type: 'added', text: 'new' },
        { ...change, type: 'deleted', text: 'old' },
      ],
    })
    const result = await callValid('list_reviews', {})
    const [, added, deleted] = result.content[0].text.split('\n')
    expect(added).to.match(/^\/main\.tex:2 .*Bo.*\+ new$/)
    expect(deleted).to.match(/- old$/)
  })

  describe('add_review', function () {
    const CONTENT = 'one\nsame\nthree\nsame\nfive'

    beforeEach(function () {
      client.get.resolves({ content: CONTENT })
      client.post.resolves({})
    })

    const posted = () => client.post.lastCall.args[2]

    it('posts the edited text to the reviews route, with the hash it read', async function () {
      const result = await callValid('add_review', {
        path: 'main.tex',
        oldString: 'three',
        newString: 'THREE',
      })
      expect(client.post.firstCall.args[1]).to.equal('/projects/p1/reviews')
      expect(posted().path).to.equal('/main.tex')
      expect(posted().content).to.equal('one\nsame\nTHREE\nsame\nfive')
      expect(posted().expectedHash).to.match(/^[0-9a-f]{64}$/)
      expect(result.structuredContent.summary).to.include('Saved a tracked change')
    })

    it('uses the lines to pick one of several matches', async function () {
      const result = await callValid('add_review', {
        path: '/main.tex',
        oldString: 'same',
        newString: 'other',
        startLine: 4,
        endLine: 5,
      })
      expect(posted().content).to.equal('one\nsame\nthree\nother\nfive')
      expect(result.structuredContent.data.changes[0].startLine).to.equal(4)
      expect(result.structuredContent.data.changes[0].endLine).to.equal(4)
    })

    it('refuses a text that matches more than once, or lines that are not there', async function () {
      const twice = await call('add_review', {
        path: '/main.tex',
        oldString: 'same',
        newString: 'x',
      })
      expect(twice.isError).to.equal(true)
      const outside = await call('add_review', {
        path: '/main.tex',
        oldString: 'same',
        newString: 'x',
        startLine: 4,
        endLine: 9,
      })
      expect(outside.structuredContent.error.code).to.equal(CODES.VALIDATION_ERROR)
      expect(client.post.called).to.equal(false)
    })

    it('reads again and retries once when the document changed meanwhile', async function () {
      client.post
        .onFirstCall()
        .rejects(new OverleafApiError(CODES.CONFLICT, 'document changed', 409))
      client.get.onSecondCall().resolves({ content: `zero\n${CONTENT}` })
      await callValid('add_review', {
        path: '/main.tex',
        oldString: 'three',
        newString: 'THREE',
      })
      expect(posted().content).to.equal('zero\none\nsame\nTHREE\nsame\nfive')
    })
  })

  it('a refusal comes through with its hint', async function () {
    client.post.rejects(
      new OverleafApiError(CODES.FORBIDDEN, 'turned off', 403, { hint: 'Do not retry.' })
    )
    const result = await call('reply_comment', { threadId: 't1', comment: 'x' })
    expect(result.isError).to.equal(true)
    expect(result.structuredContent.error).to.include({
      code: CODES.FORBIDDEN,
      hint: 'Do not retry.',
    })
  })
})
