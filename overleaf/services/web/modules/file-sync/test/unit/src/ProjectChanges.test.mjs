import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createChangeHooks,
  MAX_WAIT_MS,
  SETTLE_MS,
  UNLINKED_MS,
} from '../../../app/src/ProjectChanges.mjs'

vi.mock('@overleaf/logger', () => ({ default: { warn: vi.fn() } }))

describe('createChangeHooks', () => {
  let check, enabled, hooks
  beforeEach(() => {
    vi.useFakeTimers()
    enabled = true
    check = vi.fn(async () => {})
    hooks = createChangeHooks({ source: 'dropbox', isEnabled: () => enabled, check })
  })
  afterEach(() => vi.useRealTimers())

  it('checks a project once after its edits have settled', async () => {
    for (let i = 0; i < 3; i++) {
      await hooks.docModified('p1', 'doc1', {}, new Date())
      await vi.advanceTimersByTimeAsync(SETTLE_MS - 1000)
    }
    await hooks.docModified('p1', 'doc2')
    expect(check).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(SETTLE_MS)
    expect(check).toHaveBeenCalledTimes(1)
    expect(check).toHaveBeenCalledWith('p1', { docIds: ['doc1', 'doc2'], changedAt: null })
    await vi.advanceTimersByTimeAsync(10 * SETTLE_MS)
    expect(check).toHaveBeenCalledTimes(1)
  })

  it('does not wait forever while edits keep coming', async () => {
    for (let t = 0; t < MAX_WAIT_MS; t += 5000) {
      await hooks.docModified('p1', 'doc1')
      expect(check).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(5000)
    }
    expect(check).toHaveBeenCalledTimes(1)
  })

  it('checks projects separately and collects their documents', async () => {
    await hooks.docModified('p1', 'a')
    await hooks.docModified('p1', 'a')
    await hooks.docModified('p1', 'b')
    await hooks.docModified('p2', 'c')
    await vi.advanceTimersByTimeAsync(SETTLE_MS)
    expect(check.mock.calls).toEqual([
      ['p1', { docIds: ['a', 'b'], changedAt: null }],
      ['p2', { docIds: ['c'], changedAt: null }],
    ])
  })

  it('reports file changes by others and drops those of the own sync', async () => {
    await hooks.fileModified('own', 'f', '/a.png', 'dropbox')
    await hooks.entityDeleted('own', '/a.png', 'file', 'dropbox')
    await hooks.fileModified('p1', 'f', '/a.png', 'editor')
    await hooks.entityDeleted('p2', '/a.png', 'file', 'github')
    const at = new Date()
    await vi.advanceTimersByTimeAsync(SETTLE_MS)
    expect(check.mock.calls).toEqual([
      ['p1', { docIds: [], changedAt: at }],
      ['p2', { docIds: [], changedAt: at }],
    ])
  })

  it('looks up an unlinked project once per hold and keeps edits made meanwhile', async () => {
    check.mockResolvedValue('unlinked')
    await hooks.docModified('p1', 'a')
    await vi.advanceTimersByTimeAsync(SETTLE_MS)
    for (let i = 0; i < 5; i++) {
      await hooks.docModified('p1', 'b')
      await vi.advanceTimersByTimeAsync(5000)
    }
    expect(check).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(UNLINKED_MS)
    expect(check).toHaveBeenCalledTimes(2)
    expect(check).toHaveBeenLastCalledWith('p1', { docIds: ['b'], changedAt: null })
    // Nothing new: the project is forgotten
    await vi.advanceTimersByTimeAsync(5 * UNLINKED_MS)
    expect(check).toHaveBeenCalledTimes(2)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('repeats the check with all changes while a sync runs', async () => {
    check.mockResolvedValueOnce('busy')
    await hooks.docModified('p1', 'a')
    await hooks.fileModified('p1', 'f', '/a.png', 'editor')
    const at = new Date()
    await vi.advanceTimersByTimeAsync(SETTLE_MS)
    await hooks.docModified('p1', 'b')
    await vi.advanceTimersByTimeAsync(SETTLE_MS)
    expect(check).toHaveBeenCalledTimes(2)
    expect(check).toHaveBeenLastCalledWith('p1', { docIds: ['a', 'b'], changedAt: at })
  })

  it('repeats a check that failed with the same changes', async () => {
    check.mockRejectedValueOnce(new Error('mongo down'))
    await hooks.docModified('p1', 'a')
    await hooks.fileModified('p1', 'f', '/a.png', 'editor')
    const at = new Date()
    await vi.advanceTimersByTimeAsync(2 * SETTLE_MS)
    expect(check).toHaveBeenCalledTimes(2)
    expect(check).toHaveBeenLastCalledWith('p1', { docIds: ['a'], changedAt: at })
    await vi.advanceTimersByTimeAsync(10 * SETTLE_MS)
    expect(check).toHaveBeenCalledTimes(2)
  })

  it('does nothing when disabled and never fails the edit', async () => {
    enabled = false
    await hooks.docModified('p1', 'a')
    expect(vi.getTimerCount()).toBe(0)
    enabled = true
    check.mockRejectedValueOnce(new Error('mongo down'))
    await hooks.docModified('p1', 'a')
    await vi.advanceTimersByTimeAsync(SETTLE_MS)
    expect(check).toHaveBeenCalledTimes(1)
  })
})
