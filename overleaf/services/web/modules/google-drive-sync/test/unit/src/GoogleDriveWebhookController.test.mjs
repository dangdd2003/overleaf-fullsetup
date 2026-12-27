import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

const db = { googleDriveUserCredentials: { findOne: vi.fn() } }
const projects = { pollUser: vi.fn(async () => {}) }

vi.mock('@overleaf/logger', () => ({
  default: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))
vi.mock('../../../../../app/src/infrastructure/mongodb.mjs', () => ({ db }))
vi.mock('../../../app/src/GoogleDriveProjects.mjs', () => ({ projects }))

const userId = '60d5ecb8b392d40015b6d5a1'
const token = 'channel-token-123'

function response() {
  return { sendStatus: vi.fn() }
}

describe('GoogleDriveWebhookController', function () {
  let controller

  beforeEach(async function () {
    vi.useFakeTimers()
    vi.clearAllMocks()
    db.googleDriveUserCredentials.findOne.mockResolvedValue({
      user_id: { toString: () => userId },
      watchChannelToken: token,
    })
    controller = (await import('../../../app/src/GoogleDriveWebhookController.mjs')).default
  })

  afterEach(function () {
    vi.useRealTimers()
  })

  it('answers 200 and checks nothing without channel headers', async function () {
    const res = response()
    await controller.handleWebhook({ headers: {} }, res)
    await vi.runAllTimersAsync()
    expect(res.sendStatus).toHaveBeenCalledWith(200)
    expect(projects.pollUser).not.toHaveBeenCalled()
  })

  it('checks nothing for a wrong channel token', async function () {
    const res = response()
    await controller.handleWebhook(
      { headers: { 'x-goog-channel-id': 'c1', 'x-goog-channel-token': 'nope' } },
      res
    )
    await vi.runAllTimersAsync()
    expect(projects.pollUser).not.toHaveBeenCalled()
  })

  it('debounces a burst of notifications into one check', async function () {
    const headers = {
      'x-goog-channel-id': 'c1',
      'x-goog-channel-token': token,
      'x-goog-resource-state': 'change',
    }
    await controller.handleWebhook({ headers }, response())
    await controller.handleWebhook({ headers }, response())
    await vi.runAllTimersAsync()
    expect(projects.pollUser).toHaveBeenCalledTimes(1)
    expect(projects.pollUser).toHaveBeenCalledWith(userId)
  })

  it('does not check on the handshake ping', async function () {
    await controller.handleWebhook(
      {
        headers: {
          'x-goog-channel-id': 'c1',
          'x-goog-channel-token': token,
          'x-goog-resource-state': 'sync',
        },
      },
      response()
    )
    await vi.runAllTimersAsync()
    expect(projects.pollUser).not.toHaveBeenCalled()
  })
})
