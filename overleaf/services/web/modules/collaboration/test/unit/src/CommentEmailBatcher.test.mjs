import { vi, describe, it, expect, beforeEach } from 'vitest'

const mocks = vi.hoisted(() => {
  const client = { eval: vi.fn() }
  return {
    client,
    queue: {
      client,
      add: vi.fn(),
      on: vi.fn(),
      process: vi.fn(),
      close: vi.fn(),
    },
    settings: {
      enableCollaboration: true,
      redis: { web: { host: 'redis' } },
      siteUrl: 'https://example.com',
    },
    sendEmail: vi.fn(),
    getUser: vi.fn(),
    getProjectMembers: vi.fn(),
    getThread: vi.fn(),
    recipients: vi.fn(),
    cleanup: vi.fn(),
    Queue: vi.fn(),
  }
})
vi.mock('bull', () => ({
  default: class {
    constructor(...args) {
      mocks.Queue(...args)
      return mocks.queue
    }
  },
}))
vi.mock('@overleaf/settings', () => ({ default: mocks.settings }))
vi.mock('@overleaf/logger', () => ({ default: { error: vi.fn() } }))
vi.mock('../../../../../app/src/Features/Email/EmailHandler.mjs', () => ({
  default: { promises: { sendEmail: mocks.sendEmail } },
}))
vi.mock('../../../../../app/src/Features/User/UserGetter.mjs', () => ({
  default: { promises: { getUser: mocks.getUser } },
}))
vi.mock('../../../../../app/src/Features/Chat/ChatApiHandler.mjs', () => ({
  default: { promises: { getThread: mocks.getThread } },
}))
vi.mock('../../../../../app/src/infrastructure/GracefulShutdown.mjs', () => ({
  addRequiredCleanupHandlerBeforeDrainingConnections: mocks.cleanup,
}))
vi.mock('../../../app/src/CommentNotificationHandler.mjs', () => ({
  resolveRecipients: mocks.recipients,
  getProjectMembers: mocks.getProjectMembers,
}))

const comment = {
  authorId: 'author',
  threadId: 'thread',
  messageId: 'm1',
  content: 'hello',
  isMention: false,
}
const recipient = {
  _id: 'recipient',
  email: 'new@example.com',
  first_name: 'Jane',
}
const project = { _id: 'project', name: 'Project' }
const thread = {
  messages: [
    { id: 'm1', user_id: 'author', content: 'hello' },
    { id: 'm2', user_id: 'author', content: 'follow-up' },
  ],
}
let batcher
beforeEach(async () => {
  vi.resetAllMocks()
  vi.resetModules()
  mocks.settings.enableCollaboration = true
  mocks.getUser.mockImplementation(async (id) =>
    id === 'recipient' ? recipient : { _id: 'author', first_name: 'Alice' }
  )
  mocks.getProjectMembers.mockResolvedValue(project)
  mocks.getThread.mockResolvedValue(thread)
  mocks.recipients.mockResolvedValue([{ user: recipient }])
  mocks.client.eval.mockResolvedValue(['ready', JSON.stringify(comment)])
  batcher = (await import('../../../app/src/CommentEmailBatcher.mjs')).default
})

describe('durable comment digest worker', () => {
  it('creates no queue or worker while disabled', async () => {
    mocks.settings.enableCollaboration = false
    batcher.start()
    await batcher.queueCommentNotification(
      recipient,
      project,
      { _id: 'author' },
      'thread',
      'hello',
      false
    )
    expect(mocks.Queue).not.toHaveBeenCalled()
    expect(mocks.client.eval).not.toHaveBeenCalled()
  })

  it('comes back later when the last retry fails', async () => {
    mocks.getThread.mockRejectedValue(new Error('chat offline'))
    batcher.start()
    const [run] = mocks.queue.process.mock.calls[0]
    const data = { userId: 'recipient', projectId: 'project' }
    const attempt = (attemptsMade) =>
      run({ data, attemptsMade, opts: { attempts: 11 } })
    await expect(attempt(9)).to.be.rejectedWith('chat offline')
    expect(mocks.queue.add).not.toHaveBeenCalled()
    await expect(attempt(10)).to.be.rejectedWith('chat offline')
    expect(mocks.queue.add).toHaveBeenCalledExactlyOnceWith(data, {
      delay: 60 * 60 * 1000,
    })
  })

  it('leaves out comments that could not be mailed for a day', async () => {
    const at = (hours) => Date.now() - hours * 60 * 60 * 1000
    mocks.client.eval.mockResolvedValue([
      'ready',
      JSON.stringify({ ...comment, threadId: 'broken', timestamp: at(25) }),
      JSON.stringify({ ...comment, timestamp: at(23) }),
    ])
    mocks.getThread.mockImplementation(async (_projectId, threadId) => {
      if (threadId === 'broken') throw new Error('chat error')
      return thread
    })
    await batcher.flushQueue('recipient', 'project')
    expect(mocks.sendEmail.mock.calls[0][1].comments).toHaveLength(1)
  })

  it('durably schedules a wake-up before accepting batch contents', async () => {
    await batcher.queueCommentNotification(
      recipient,
      project,
      { _id: 'author' },
      'thread',
      'hello',
      false
    )
    expect(mocks.queue.add).toHaveBeenCalledWith(
      { userId: 'recipient', projectId: 'project' },
      {
        delay: 300000,
        jobId: expect.stringMatching(/^recipient-project-\d+$/),
      }
    )
    expect(mocks.queue.add.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.client.eval.mock.invocationCallOrder[0]
    )
    expect(mocks.client.eval).toHaveBeenCalledWith(
      expect.stringContaining('HSETNX'),
      2,
      expect.stringContaining(':clock'),
      expect.stringContaining(':pending'),
      expect.stringContaining('hello')
    )
    expect(mocks.cleanup).toHaveBeenCalledOnce()
  })

  it('shares a wake-up between comments of the same minute only', async () => {
    const now = vi.spyOn(Date, 'now')
    const minute = 60 * 1000
    for (const at of [10 * minute, 11 * minute - 1, 11 * minute]) {
      now.mockReturnValue(at)
      await batcher.queueCommentNotification(
        recipient,
        project,
        { _id: 'author' },
        'thread',
        'hello',
        false
      )
    }
    now.mockRestore()
    const [first, second, third] = mocks.queue.add.mock.calls.map(
      ([, { jobId }]) => jobId
    )
    expect(second).toBe(first)
    expect(third).not.toBe(first)
  })

  it('does not accept batch contents if durable job creation fails', async () => {
    mocks.queue.add.mockRejectedValueOnce(new Error('redis offline'))
    await expect(
      batcher.queueCommentNotification(
        recipient,
        project,
        { _id: 'author' },
        'thread',
        'hello',
        false
      )
    ).to.be.rejectedWith('redis offline')
    expect(mocks.client.eval).not.toHaveBeenCalled()
  })

  it('uses the shared debounce deadline supplied by Redis', async () => {
    mocks.client.eval.mockResolvedValueOnce(['waiting', '12345'])
    await batcher.flushQueue('recipient', 'project')
    expect(mocks.queue.add).toHaveBeenCalledWith(
      { userId: 'recipient', projectId: 'project' },
      { delay: 12345 }
    )
    expect(mocks.sendEmail).not.toHaveBeenCalled()
  })

  it('recovers persisted batches in a new module instance and uses current address', async () => {
    batcher.start()
    vi.resetModules()
    const restarted = (await import('../../../app/src/CommentEmailBatcher.mjs'))
      .default
    await restarted.flushQueue('recipient', 'project')
    expect(mocks.sendEmail).toHaveBeenCalledWith(
      'commentDigest',
      expect.objectContaining({
        to: 'new@example.com',
        comments: [
          expect.objectContaining({ content: 'hello', authorName: 'Alice' }),
        ],
      })
    )
    expect(mocks.client.eval).toHaveBeenLastCalledWith(
      expect.any(String),
      3,
      expect.stringContaining(':lease'),
      expect.stringContaining(':sending'),
      expect.stringContaining(':pending'),
      expect.any(String),
      'complete'
    )
  })

  it('retains the frozen batch on SMTP failure for Bull retry', async () => {
    mocks.sendEmail.mockRejectedValueOnce(new Error('smtp offline'))
    await expect(batcher.flushQueue('recipient', 'project')).to.be.rejectedWith(
      'smtp offline'
    )
    expect(mocks.client.eval).toHaveBeenLastCalledWith(
      expect.any(String),
      3,
      expect.stringContaining(':lease'),
      expect.stringContaining(':sending'),
      expect.stringContaining(':pending'),
      expect.any(String),
      'retry'
    )
    await batcher.flushQueue('recipient', 'project')
    expect(mocks.sendEmail).toHaveBeenCalledTimes(2)
  })

  it('schedules pending comments after delivering a retained frozen batch', async () => {
    mocks.client.eval
      .mockResolvedValueOnce(['ready', JSON.stringify(comment)])
      .mockResolvedValueOnce(1)
    await batcher.flushQueue('recipient', 'project')
    expect(mocks.sendEmail).toHaveBeenCalledOnce()
    expect(mocks.queue.add).toHaveBeenCalledWith({
      userId: 'recipient', projectId: 'project',
    })
  })

  it('fails the wake-up for Bull retry if scheduling the pending batch fails', async () => {
    mocks.client.eval
      .mockResolvedValueOnce(['ready', JSON.stringify(comment)])
      .mockResolvedValueOnce(1)
    mocks.queue.add.mockRejectedValueOnce(new Error('queue unavailable'))
    await expect(batcher.flushQueue('recipient', 'project')).to.be.rejectedWith(
      'queue unavailable'
    )
  })

  it('does not schedule another job when no pending batch remains', async () => {
    mocks.client.eval
      .mockResolvedValueOnce(['ready', JSON.stringify(comment)])
      .mockResolvedValueOnce(0)
    await batcher.flushQueue('recipient', 'project')
    expect(mocks.queue.add).not.toHaveBeenCalled()
  })

  it.each(['removed', 'muted'])(
    'discards delivery for a currently %s recipient',
    async () => {
      mocks.recipients.mockResolvedValue([])
      await batcher.flushQueue('recipient', 'project')
      expect(mocks.sendEmail).not.toHaveBeenCalled()
    }
  )

  it('does not mail a comment whose thread or message was deleted', async () => {
    const { RequestFailedError } = await import('@overleaf/fetch-utils')
    mocks.getThread.mockRejectedValueOnce(
      new RequestFailedError('chat', {}, { status: 404 }, '')
    )
    await batcher.flushQueue('recipient', 'project')
    mocks.getThread.mockResolvedValueOnce({ messages: [thread.messages[1]] })
    await batcher.flushQueue('recipient', 'project')
    expect(mocks.sendEmail).not.toHaveBeenCalled()
  })

  it('mails the current text of an edited comment', async () => {
    mocks.getThread.mockResolvedValue({
      messages: [{ ...thread.messages[0], content: 'edited' }],
    })
    await batcher.flushQueue('recipient', 'project')
    expect(mocks.sendEmail.mock.calls[0][1].comments[0].content).toBe('edited')
  })

  it('keeps the batch for a retry while chat is unavailable', async () => {
    mocks.getThread.mockRejectedValueOnce(new Error('timeout'))
    await expect(batcher.flushQueue('recipient', 'project')).to.be.rejectedWith(
      'timeout'
    )
    expect(mocks.sendEmail).not.toHaveBeenCalled()
    expect(mocks.client.eval.mock.lastCall.at(-1)).toBe('retry')
  })

  it('discards delivery to a deleted or suspended account', async () => {
    mocks.getUser.mockResolvedValue(null)
    await batcher.flushQueue('recipient', 'project')
    expect(mocks.sendEmail).not.toHaveBeenCalled()
  })

  it('does not concurrently send a batch leased by another process', async () => {
    mocks.client.eval.mockResolvedValueOnce(['busy'])
    await expect(batcher.flushQueue('recipient', 'project')).to.be.rejectedWith(
      'leased'
    )
    expect(mocks.sendEmail).not.toHaveBeenCalled()
  })

  it('caches author lookups across multiple comments in the same batch', async () => {
    const secondComment = {
      ...comment,
      messageId: 'm2',
      content: 'follow-up',
    }
    mocks.client.eval.mockResolvedValueOnce([
      'ready',
      JSON.stringify(comment),
      JSON.stringify(secondComment),
    ])
    await batcher.flushQueue('recipient', 'project')
    expect(mocks.sendEmail).toHaveBeenCalledOnce()
    expect(
      mocks.getUser.mock.calls.filter(([id]) => id === 'author')
    ).toHaveLength(1)
    // membership is still checked for every comment
    expect(mocks.recipients).toHaveBeenCalledTimes(2)
    expect(mocks.recipients).toHaveBeenCalledWith(
      'project',
      'thread',
      'author',
      'follow-up',
      project,
      thread
    )
    expect(mocks.getProjectMembers).toHaveBeenCalledExactlyOnceWith('project')
    expect(mocks.getThread).toHaveBeenCalledExactlyOnceWith('project', 'thread')
    expect(mocks.getUser).toHaveBeenCalledWith('recipient', {
      email: 1,
      first_name: 1,
      suspended: 1,
    })
  })
})
