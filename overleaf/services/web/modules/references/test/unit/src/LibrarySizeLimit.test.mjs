import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

describe('REFERENCES_LIBRARY_SIZE_LIMIT_MB', () => {
  const originalEnv = { ...process.env }
  let settings

  beforeEach(() => {
    settings = {}
    vi.resetModules()
    vi.doMock('@overleaf/settings', () => ({ default: settings }))
  })

  afterEach(() => {
    process.env = { ...originalEnv }
  })

  it.each([
    [undefined, Infinity],
    ['', Infinity],
    ['0', Infinity],
    ['20', 20 * 1024 * 1024],
    ['0.5', 512 * 1024],
  ])('%s gives a limit of %s bytes', async (value, bytes) => {
    delete process.env.REFERENCES_LIBRARY_SIZE_LIMIT_MB
    if (value !== undefined) process.env.REFERENCES_LIBRARY_SIZE_LIMIT_MB = value
    await import('../../../app/src/ModuleSettings.mjs')
    expect(settings.references.librarySizeBytes).toBe(bytes)
  })
})
