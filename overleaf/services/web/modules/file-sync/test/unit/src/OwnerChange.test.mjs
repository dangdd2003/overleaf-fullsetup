import { describe, expect, it, vi } from 'vitest'
import logger from '@overleaf/logger'
import { createOwnerChangeHook } from '../../../app/src/OwnerChange.mjs'

describe('createOwnerChangeHook', () => {
  const hook = (isEnabled, unlink) =>
    createOwnerChangeHook({ source: 'test', isEnabled, unlink }).projectOwnershipTransferred

  it('unlinks the project of an enabled provider only', async () => {
    const unlink = vi.fn()
    await hook(() => false, unlink)('p', 'old', 'new')
    expect(unlink).not.toHaveBeenCalled()
    await hook(() => true, unlink)('p', 'old', 'new')
    expect(unlink.mock.calls).toEqual([['p']])
  })

  it('logs a failure instead of stopping the hooks of the other providers', async () => {
    const error = vi.spyOn(logger, 'error').mockReturnValue(undefined)
    await hook(() => true, vi.fn().mockRejectedValue(new Error('down')))('p', 'old', 'new')
    expect(error).toHaveBeenCalledTimes(1)
    error.mockRestore()
  })
})
