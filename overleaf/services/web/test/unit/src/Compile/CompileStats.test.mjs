import { beforeEach, describe, expect, it, vi } from 'vitest'
import OError from '@overleaf/o-error'
import Errors from '../../../../app/src/Features/Errors/Errors.js'
import Features from '../../../../app/src/infrastructure/Features.mjs'
import { db } from '../../../../app/src/infrastructure/mongodb.mjs'
import {
  getRunningCompiles,
  trackCompile,
} from '../../../../app/src/Features/Compile/CompileStats.mjs'

vi.mock('@overleaf/logger', () => ({ default: { warn: vi.fn() } }))
vi.mock('../../../../app/src/infrastructure/Features.mjs', () => ({
  default: { hasFeature: vi.fn() },
}))
vi.mock('../../../../app/src/infrastructure/mongodb.mjs', () => ({
  db: { compileStats: { updateOne: vi.fn() } },
}))

const USER_ID = 'a'.repeat(24)
const { updateOne } = db.compileStats

const compile = (result, options = {}, userId = USER_ID) =>
  trackCompile(userId, options, async () => result)

describe('CompileStats', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    Features.hasFeature.mockReturnValue(true)
    updateOne.mockResolvedValue({})
  })

  it('counts a compile in the document of the day', async () => {
    const result = { status: 'success', timings: { compileE2E: 1234.6 } }
    expect(await compile(result)).toBe(result)
    expect(updateOne).toHaveBeenCalledTimes(1)
    const [filter, update, options] = updateOne.mock.calls[0]
    expect(filter).toEqual({ _id: new Date().toISOString().slice(0, 10) })
    expect(update).toEqual({
      $inc: { success: 1, ms: 1235, timed: 1, [`users.${USER_ID}`]: 1 },
    })
    expect(options.upsert).toBe(true)
  })

  it.each([
    ['failure', 'failure'],
    ['stopped-on-first-error', 'failure'],
    ['resource-limit', 'failure'],
    ['timedout', 'timedout'],
    ['terminated', 'stopped'],
  ])('counts the status %s as %s', async (status, column) => {
    await compile({ status })
    expect(updateOne.mock.calls[0][1].$inc).toEqual({
      [column]: 1,
      [`users.${USER_ID}`]: 1,
    })
  })

  it.each(['conflict', 'unavailable', 'project-too-large', undefined])(
    'does not count the status %s: LaTeX never ran',
    async status => {
      await compile({ status })
      expect(updateOne).not.toHaveBeenCalled()
    }
  )

  it.each([null, undefined, 'anonymous-user', 'a.b', '$where'])(
    'counts no user for the id %s',
    async userId => {
      await trackCompile(userId, {}, async () => ({ status: 'success' }))
      expect(updateOne.mock.calls[0][1].$inc).toEqual({ success: 1 })
    }
  )

  it('counts and passes on an error', async () => {
    const err = new OError('CLSI returned non-success code', {
      clsiResponse: '',
    })
    const run = options =>
      trackCompile(USER_ID, options, async () => {
        throw err
      }).catch(caught => caught)
    expect(await run({})).toBe(err)
    expect(updateOne.mock.calls[0][1].$inc.failure).toBe(1)
    expect(await run({ clientSignal: { aborted: true } })).toBe(err)
    expect(updateOne.mock.calls[1][1].$inc.stopped).toBe(1)
  })

  it.each([
    ['the compiler refused', new Errors.InvalidError('bad request')],
    ['could not be built', new OError('Could not build request to CLSI', {})],
    ['did not arrive', new OError('failed to make request to CLSI', {})],
  ])('does not count a request that %s', async (reason, err) => {
    const caught = await trackCompile(USER_ID, {}, async () => {
      throw err
    }).catch(caught => caught)
    expect(caught).toBe(err)
    expect(updateOne).not.toHaveBeenCalled()
  })

  it('does not count health checks, or without user management', async () => {
    await compile({ status: 'success' }, { metricsPath: 'health-check' })
    Features.hasFeature.mockReturnValue(false)
    await compile({ status: 'success' })
    expect(updateOne).not.toHaveBeenCalled()
  })

  it('does not wait for the write', async () => {
    updateOne.mockReturnValue(new Promise(() => {}))
    expect(await compile({ status: 'success' })).toEqual({ status: 'success' })
  })

  it('does not fail when the write fails', async () => {
    updateOne.mockRejectedValue(new Error('mongo is down'))
    expect(await compile({ status: 'success' })).toEqual({ status: 'success' })
    updateOne.mockImplementation(() => {
      throw new Error('not connected')
    })
    expect(await compile({ status: 'success' })).toEqual({ status: 'success' })
  })

  it('writes again when two compiles create the day at once', async () => {
    updateOne.mockRejectedValueOnce(
      Object.assign(new Error('duplicate key'), { code: 11000 })
    )
    await compile({ status: 'success' })
    await vi.waitFor(() => expect(updateOne).toHaveBeenCalledTimes(2))
  })

  it('knows how many compiles run', async () => {
    let finish
    const done = trackCompile(
      USER_ID,
      {},
      () => new Promise(resolve => (finish = resolve))
    )
    expect(getRunningCompiles()).toBe(1)
    finish({ status: 'success' })
    await done
    expect(getRunningCompiles()).toBe(0)
  })
})
