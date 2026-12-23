import { beforeEach, describe, expect, it, vi } from 'vitest'

const getAdminFeatureOverride = vi.hoisted(() => vi.fn())
vi.mock(
  '../../../../../app/src/Features/Subscription/AdminFeatureOverride.mjs',
  () => ({ getAdminFeatureOverride })
)
const { requireToolGroup } = await import('../../../app/src/McpToolGroup.mjs')

function response() {
  const res = { statusCode: 200, body: null }
  res.status = code => {
    res.statusCode = code
    return res
  }
  res.json = body => {
    res.body = body
    return res
  }
  return res
}

describe('requireToolGroup', () => {
  beforeEach(() => getAdminFeatureOverride.mockReset())

  it.each([undefined, null, true])('lets the call through when the switch is %s', async value => {
    getAdminFeatureOverride.mockResolvedValue(value)
    const res = response()
    const next = vi.fn()
    await requireToolGroup('collaboratorTools')({ mcpUserId: 'u1' }, res, next)
    expect(getAdminFeatureOverride).toHaveBeenCalledWith('u1', 'collaboratorTools')
    expect(next).toHaveBeenCalledWith()
    expect(res.body).toBeNull()
  })

  it('refuses the call when the switch is off', async () => {
    getAdminFeatureOverride.mockResolvedValue(false)
    const res = response()
    const next = vi.fn()
    await requireToolGroup('pdfTools')({ mcpUserId: 'u1' }, res, next)
    expect(next).not.toHaveBeenCalled()
    expect(res.statusCode).toBe(403)
    expect(res.body.code).toBe('forbidden')
    expect(JSON.stringify(res.body)).toContain('turned this tool off')
  })

  it('does not let the call through when the switch cannot be read', async () => {
    const err = new Error('mongo down')
    getAdminFeatureOverride.mockRejectedValue(err)
    const next = vi.fn()
    await requireToolGroup('pdfTools')({ mcpUserId: 'u1' }, response(), next)
    expect(next).toHaveBeenCalledWith(err)
  })
})
