import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Settings from '@overleaf/settings'
import logger from '@overleaf/logger'
import { fetchJson, fetchNothing } from '@overleaf/fetch-utils'
import { getAdminFeatureOverride } from '../../../app/src/AgentProjectGateway.mjs'
import { labelBeforeChange } from '../../../app/src/AiAssistVersionLabels.mjs'

vi.mock('@overleaf/fetch-utils', () => ({
  fetchJson: vi.fn(),
  fetchNothing: vi.fn(),
}))
vi.mock('../../../app/src/AgentProjectGateway.mjs', () => ({
  getAdminFeatureOverride: vi.fn(),
}))

describe('AiAssistVersionLabels', () => {
  const change = { projectId: 'p1', userId: 'u1', kind: 'ai-edit' }
  let projectUrl

  beforeEach(() => {
    vi.resetAllMocks()
    vi.spyOn(logger, 'warn').mockImplementation(() => {})
    projectUrl = `${Settings.apis.project_history.url}/project/p1`
    getAdminFeatureOverride.mockResolvedValue(undefined)
    fetchJson.mockResolvedValue({ version: 42 })
    fetchNothing.mockResolvedValue()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('does nothing when an admin switched it off for the user', async () => {
    getAdminFeatureOverride.mockResolvedValue(false)
    await labelBeforeChange(change)
    expect(getAdminFeatureOverride).toHaveBeenCalledWith(
      'u1',
      'autoVersionLabels'
    )
    expect(fetchJson).not.toHaveBeenCalled()
    expect(fetchNothing).not.toHaveBeenCalled()
  })

  it.each([
    ['ai-edit', 'Before AI edits'],
    ['ai-rewind', 'Before AI rewind'],
  ])('reads the version, then posts the %s label', async (kind, comment) => {
    let answer
    fetchJson.mockReturnValue(new Promise(resolve => (answer = resolve)))
    const labelling = labelBeforeChange({ ...change, kind })
    await vi.waitFor(() => expect(fetchJson).toHaveBeenCalled())
    expect(fetchJson.mock.calls[0][0]).toBe(`${projectUrl}/version`)
    expect(fetchNothing).not.toHaveBeenCalled()

    answer({ version: 42 })
    await labelling
    expect(fetchNothing).toHaveBeenCalledWith(`${projectUrl}/labels`, {
      method: 'POST',
      json: {
        version: 42,
        user_id: 'u1',
        comment,
        automatic: kind,
        validate_exists: false,
      },
      signal: expect.any(AbortSignal),
    })
  })

  it('does not wait for the label to be saved', async () => {
    fetchNothing.mockReturnValue(new Promise(() => {}))
    await labelBeforeChange(change)
    expect(fetchNothing).toHaveBeenCalledTimes(1)
  })

  it('makes no label when the version takes longer than 5 seconds', async () => {
    const timeout = new AbortController()
    const timeoutSpy = vi
      .spyOn(AbortSignal, 'timeout')
      .mockReturnValue(timeout.signal)
    fetchJson.mockImplementation(
      (_url, { signal }) =>
        new Promise((_resolve, reject) =>
          signal.addEventListener('abort', () => reject(signal.reason))
        )
    )
    const labelling = labelBeforeChange({
      ...change,
      signal: new AbortController().signal,
    })
    await vi.waitFor(() => expect(fetchJson).toHaveBeenCalled())
    expect(timeoutSpy).toHaveBeenCalledWith(5000)
    timeout.abort()
    await labelling
    expect(fetchNothing).not.toHaveBeenCalled()
    expect(logger.warn).toHaveBeenCalled()
  })

  it('stops waiting when the caller is stopped', async () => {
    const caller = new AbortController()
    await labelBeforeChange({ ...change, signal: caller.signal })
    const { signal } = fetchJson.mock.calls[0][1]
    expect(signal.aborted).toBe(false)
    caller.abort()
    expect(signal.aborted).toBe(true)
  })

  it('never throws', async () => {
    getAdminFeatureOverride.mockRejectedValueOnce(new Error('mongo down'))
    await labelBeforeChange(change)
    fetchJson.mockRejectedValueOnce(new Error('history down'))
    await labelBeforeChange(change)
    expect(fetchNothing).not.toHaveBeenCalled()

    fetchNothing.mockRejectedValueOnce(new Error('label refused'))
    await labelBeforeChange(change)
    await vi.waitFor(() => expect(logger.warn).toHaveBeenCalledTimes(3))
  })
})
