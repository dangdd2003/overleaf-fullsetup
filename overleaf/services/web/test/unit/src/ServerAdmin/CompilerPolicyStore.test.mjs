import { beforeEach, describe, expect, it, vi } from 'vitest'
import assert from 'node:assert/strict'
import policy from '@overleaf/settings/compilerPolicy.cjs'

const { collection } = vi.hoisted(() => ({
  collection: { findOne: vi.fn(), updateOne: vi.fn() },
}))
vi.mock('../../../../app/src/infrastructure/mongodb.mjs', () => ({
  db: { compilerPolicies: collection },
}))

import {
  getCompilerPolicy,
  saveCompilerPolicy,
} from '../../../../app/src/Features/ServerAdmin/CompilerPolicyStore.mjs'

const { validatePageCompilePolicy, validateTypstPackagesPolicy } = policy

describe('CompilerPolicyStore', function () {
  beforeEach(function () {
    vi.resetAllMocks()
  })

  it('has defaults for what was never saved', async function () {
    collection.findOne.mockResolvedValueOnce(null)
    expect(await getCompilerPolicy()).toEqual({
      revision: 0,
      pageCompile: { memoryMiB: 2048 },
      typstPackages: { downloads: 4, cacheGB: 2 },
    })
    collection.findOne.mockResolvedValueOnce({
      revision: 3,
      typstPackages: { cacheGB: 50 },
    })
    expect(await getCompilerPolicy()).toEqual({
      revision: 3,
      pageCompile: { memoryMiB: 2048 },
      typstPackages: { downloads: 4, cacheGB: 50 },
    })
  })

  it('saves only the given settings, and creates the document once', async function () {
    collection.updateOne.mockResolvedValueOnce({
      matchedCount: 0,
      upsertedCount: 1,
    })
    await saveCompilerPolicy(0, {
      typstPackages: { downloads: 16, cacheGB: 1 },
    })
    collection.updateOne.mockResolvedValueOnce({ matchedCount: 1 })
    await saveCompilerPolicy(1, { pageCompile: { memoryMiB: 8192 } })
    expect(collection.updateOne.mock.calls).toEqual([
      [
        { _id: 'site', revision: 0 },
        {
          $set: {
            revision: 1,
            'typstPackages.downloads': 16,
            'typstPackages.cacheGB': 1,
          },
        },
        { upsert: true },
      ],
      [
        { _id: 'site', revision: 1 },
        { $set: { revision: 2, 'pageCompile.memoryMiB': 8192 } },
        { upsert: false },
      ],
    ])
  })

  it('rejects unsafe settings', async function () {
    for (const values of [null, [], { extra: 1 }, { memoryMiB: 127 }, { memoryMiB: 1048577 }, { memoryMiB: NaN }]) {
      expect(() => validatePageCompilePolicy(values)).toThrow(TypeError)
    }
    for (const values of [null, [], { extra: 1 }, { downloads: 0 }, { downloads: 17 }, { downloads: 1.5 }, { cacheGB: 0 }, { cacheGB: 51 }, { cacheGB: NaN }]) {
      expect(() => validateTypstPackagesPolicy(values)).toThrow(TypeError)
    }
    await assert.rejects(saveCompilerPolicy(0, { typstPackages: { downloads: 0 } }), TypeError)
    expect(collection.updateOne).not.toHaveBeenCalled()
  })

  it('reports conflicts but propagates other database failures', async function () {
    const values = { pageCompile: { memoryMiB: 4096 } }
    collection.updateOne.mockResolvedValueOnce({ matchedCount: 0 })
    await assert.rejects(saveCompilerPolicy(1, values), { statusCode: 409 })
    // Someone else saved first
    collection.updateOne.mockRejectedValueOnce(Object.assign(new Error('duplicate key'), { code: 11000 }))
    await assert.rejects(saveCompilerPolicy(0, values), { statusCode: 409 })
    collection.updateOne.mockRejectedValueOnce(new Error('offline'))
    await assert.rejects(saveCompilerPolicy(1, values), /offline/)
  })
})
