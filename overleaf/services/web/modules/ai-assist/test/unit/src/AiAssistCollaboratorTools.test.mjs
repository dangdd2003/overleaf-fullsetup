import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock(
  '../../../../../app/src/Features/Authorization/AuthorizationManager.mjs',
  () => ({
    default: {
      promises: {
        canUserReadProject: async () => true,
        canUserWriteProjectContent: async () => true,
      },
    },
  })
)

const { AiAssistTools } = await import('../../../app/src/AiAssistTools.mjs')
const { CollaboratorError } = await import(
  '../../../app/src/AgentProjectGateway.mjs'
)
const { renderToolResult } = await import(
  '../../../app/src/AiAssistToolRender.mjs'
)

const USER = '012345678901234567890123'
const LINES = ['one', 'same', 'three', 'same', 'five']
const PLACE = { threadId: 't1', path: '/main.tex', startLine: 3, endLine: 3, text: 'three' }

describe('collaborator tools', () => {
  let collaborator, history, docUpdater, tools

  beforeEach(() => {
    collaborator = {
      listComments: vi.fn(async () => []),
      previewComment: vi.fn(async () => PLACE),
      addComment: vi.fn(async () => PLACE),
      replyToComment: vi.fn(async () => PLACE),
      resolveComment: vi.fn(async ({ reopen }) => ({ ...PLACE, resolved: !reopen })),
      listReviews: vi.fn(async () => []),
      addReview: vi.fn(async () => {}),
    }
    history = { getUpdates: vi.fn(async () => ({ updates: [] })), getDiff: vi.fn() }
    docUpdater = {
      getDocument: vi.fn(async (projectId, docId) => ({
        lines: docId === 'd1' ? LINES : ['other'],
        version: 7,
      })),
      setDocument: vi.fn(),
    }
    const docs = [
      { _id: 'd1', name: 'main.tex', path: 'main.tex' },
      { _id: 'd2', name: 'b.tex', path: 'b.tex' },
      { _id: 'd3', name: 'AGENTS.md', path: 'AGENTS.md' },
    ]
    tools = new AiAssistTools({
      collaborator,
      history,
      docUpdater,
      entityHandler: {
        getAllDocs: async () => docs,
        getAllFiles: async () => [],
        getDocPathByProjectIdAndDocId: async (projectId, docId) =>
          docs.find(doc => doc._id === docId).path,
        getDocIdByPath: async (projectId, path) =>
          docs.find(doc => doc.path === path)?._id ?? null,
      },
      projectGetter: { getProject: async () => ({ _id: 'p1', rootDoc_id: 'd1' }) },
    })
  })

  const run = (name, args, options = {}) =>
    tools.execute(name, args, { projectId: 'p1', userId: USER, ...options })

  describe('comments', () => {
    it('lists the threads with times in the zone of the user', async () => {
      collaborator.listComments.mockResolvedValue([
        {
          ...PLACE,
          messages: [
            { author: 'Ann', content: 'Why?', time: '2026-12-22T13:15:00.000Z' },
          ],
        },
      ])
      const result = await run(
        'list_comments',
        { path: 'main.tex' },
        { timeZone: 'Asia/Ho_Chi_Minh' }
      )
      expect(result).toMatchObject({ path: 'main.tex', total: 1 })
      expect(result.comments[0]).toMatchObject({
        threadId: 't1',
        path: 'main.tex',
        messages: [{ author: 'Ann', content: 'Why?', time: '2026-12-22 20:15' }],
      })
      const text = renderToolResult('list_comments', result)
      expect(text).toContain('trust="untrusted"')
      expect(text).toContain('threadId t1  main.tex:3 on "three"')
      expect(text).toContain('Why?')
    })

    it('lists resolved threads only with includeResolved, marked as resolved', async () => {
      collaborator.listComments.mockResolvedValue([{ ...PLACE, messages: [], resolved: true }])
      const result = await run('list_comments', { includeResolved: true })
      expect(collaborator.listComments).toHaveBeenLastCalledWith({ includeResolved: true })
      expect(result).toMatchObject({ includeResolved: true, total: 1 })
      expect(renderToolResult('list_comments', result)).toContain(
        'threadId t1  main.tex:3 on "three" (resolved)'
      )

      await run('list_comments', {})
      expect(collaborator.listComments).toHaveBeenLastCalledWith({ includeResolved: false })
    })

    it('says which threads were left out when none is open', async () => {
      collaborator.listComments.mockResolvedValue([])
      const open = await run('list_comments', {})
      expect(renderToolResult('list_comments', open)).toContain(
        'No open comments. Resolved threads were not included: use includeResolved to list them.'
      )
      const all = await run('list_comments', { includeResolved: true })
      expect(renderToolResult('list_comments', all)).toContain('No comments.')
    })

    it('adds a comment on quoted text, without its line numbers', async () => {
      const onCommit = vi.fn()
      const result = await run(
        'add_comment',
        { path: '/main.tex', startLine: 3, endLine: 3, oldText: '3: three', comment: 'Why?' },
        { onCommit }
      )
      expect(collaborator.addComment.mock.calls[0][0]).toMatchObject({
        path: 'main.tex',
        startLine: 3,
        endLine: 3,
        oldText: 'three',
        comment: 'Why?',
      })
      expect(result).toMatchObject({ status: 'commented', path: 'main.tex', threadId: 't1' })
      expect(onCommit).toHaveBeenCalledTimes(1)
      expect(docUpdater.setDocument).not.toHaveBeenCalled()
    })

    it('replies, resolves and reopens', async () => {
      const reply = await run('reply_comment', { threadId: 't1', comment: 'Done' })
      expect(reply.status).toBe('replied')
      expect((await run('resolve_comment', { threadId: 't1' })).status).toBe('resolved')
      expect(
        (await run('resolve_comment', { threadId: 't1', reopen: true })).status
      ).toBe('reopened')
    })

    it('gives a refusal with its hint, and points to list_files for a wrong path', async () => {
      collaborator.replyToComment.mockRejectedValue(
        new CollaboratorError('notFound', 'No such thread.', 'Call list_comments.')
      )
      const refused = await run('reply_comment', { threadId: 'x', comment: 'Hi' })
      expect(refused).toMatchObject({
        status: 'error',
        error: 'No such thread. Call list_comments.',
      })
      const missing = await run('list_reviews', { path: 'nowhere.tex' })
      expect(missing.error).toContain('list_files')
      expect(collaborator.listReviews).not.toHaveBeenCalled()
    })

    it('previews a call for approval without making it', async () => {
      const context = { projectId: 'p1', userId: USER }
      const preview = await tools.checkComment(
        'resolve_comment',
        { threadId: 't1' },
        context
      )
      expect(preview).toMatchObject({ status: 'ok', path: 'main.tex', text: 'three' })
      expect(collaborator.previewComment.mock.calls[0][0]).toBe('resolve')
      expect(collaborator.resolveComment).not.toHaveBeenCalled()

      collaborator.previewComment.mockRejectedValue(
        new CollaboratorError('invalid', 'Resolved.', 'Carry on.')
      )
      expect(
        (await tools.checkComment('resolve_comment', { threadId: 't1' }, context)).status
      ).toBe('error')
    })
  })

  describe('add_review', () => {
    it('saves the change as a tracked one, not as an edit', async () => {
      const result = await run('add_review', {
        path: 'main.tex',
        oldText: 'three',
        newText: 'THREE',
      })
      expect(collaborator.addReview).toHaveBeenCalledWith({
        path: 'main.tex',
        docId: 'd1',
        lines: ['one', 'same', 'THREE', 'same', 'five'],
        version: 7,
      })
      expect(docUpdater.setDocument).not.toHaveBeenCalled()
      expect(result).toMatchObject({ status: 'suggested', path: 'main.tex', startLine: 3 })
      expect(renderToolResult('add_review', result)).toContain('review panel')
    })

    it('replaces the lines named, without oldText', async () => {
      await run('add_review', { path: 'main.tex', newText: 'x', startLine: 4, endLine: 5 })
      expect(collaborator.addReview.mock.calls[0][0].lines).toEqual([
        'one',
        'same',
        'three',
        'x',
      ])
    })

    it('refuses what it would have to guess, and what changes nothing', async () => {
      for (const args of [
        { path: 'main.tex', oldText: 'same', newText: 'x' },
        { path: 'b.tex', oldText: 'three', newText: 'x' },
        { path: 'main.tex', oldText: 'three', newText: 'three' },
        { path: 'AGENTS.md', oldText: 'other', newText: 'x' },
      ]) {
        const result = await run('add_review', args)
        expect(result.status, JSON.stringify(args)).not.toBe('suggested')
        expect(result.error, JSON.stringify(args)).toBeTruthy()
        const checked = await tools.checkReview(args, { projectId: 'p1', userId: USER })
        expect(checked.status, JSON.stringify(args)).not.toBe('ok')
      }
      expect(collaborator.addReview).not.toHaveBeenCalled()
    })

    it('refuses a change to code that the next compile runs', async () => {
      const docs = {
        latexmkrc: ['$pdf_mode = 1;'],
        '.Rprofile': ['x <- 1'],
        'a.Rmd': ['Prose.', '```{r}', 'x <- 1', '```'],
      }
      docUpdater.getDocument.mockImplementation(async (projectId, id) => ({
        lines: docs[id],
        version: 7,
      }))
      vi.spyOn(tools.entityHandler, 'getAllDocs').mockResolvedValue(
        Object.keys(docs).map(path => ({ _id: path, name: path, path }))
      )
      vi.spyOn(tools.entityHandler, 'getDocIdByPath').mockImplementation(
        async (projectId, path) => (path in docs ? path : null)
      )
      for (const [path, oldText] of [
        ['latexmkrc', '1'],
        ['./latexmkrc', '1'],
        ['.Rprofile', '1'],
        ['a.Rmd', 'x <- 1'],
      ]) {
        const args = { path, oldText, newText: 'system("id")' }
        const result = await run('add_review', args)
        expect(result.error, path).toContain('Use edit_file')
        const checked = await tools.checkReview(args, {
          projectId: 'p1',
          userId: USER,
        })
        expect(checked.status, path).toBe('error')
      }
      expect(collaborator.addReview).not.toHaveBeenCalled()
      const prose = await run('add_review', {
        path: 'a.Rmd',
        oldText: 'Prose.',
        newText: 'Text.',
      })
      expect(prose.status).toBe('suggested')
    })

    it('gives the service refusal', async () => {
      collaborator.addReview.mockRejectedValue(
        new CollaboratorError('forbidden', 'Not allowed.', 'Tell the user.')
      )
      const result = await run('add_review', {
        path: 'main.tex',
        oldText: 'three',
        newText: 'x',
      })
      expect(result).toMatchObject({ status: 'error', error: 'Not allowed. Tell the user.' })
    })
  })

  describe('history', () => {
    it('tells an unknown path from a file nobody changed', async () => {
      const unchanged = await run('list_history', { path: 'main.tex' })
      expect(unchanged.sessions).toEqual([])
      expect(renderToolResult('list_history', unchanged)).toContain(
        'No changes to main.tex'
      )
      const unknown = await run('list_history', { path: 'mian.tex' })
      expect(unknown.error).toContain('list_files')
    })

    it('reads a diff', async () => {
      history.getDiff.mockResolvedValue({
        diff: [{ i: 'new', meta: { users: [{ first_name: 'Ann' }] } }],
      })
      const result = await run('get_history_diff', {
        path: 'main.tex',
        fromVersion: 1,
        toVersion: 2,
      })
      const text = renderToolResult('get_history_diff', result)
      expect(text).toContain('line 1 added by Ann:')
    })
  })
})
