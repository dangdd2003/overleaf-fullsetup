import { describe, it, expect } from 'vitest'
import crypto from 'node:crypto'
import { createPkcePair, createState, verifyState } from '../../../app/src/GitOAuth.mjs'

describe('Git OAuth helpers', function () {
  it('builds an S256 challenge from the verifier', function () {
    const { verifier, challenge } = createPkcePair()
    expect(challenge).toBe(crypto.createHash('sha256').update(verifier).digest('base64url'))
    expect(verifier).toMatch(/^[A-Za-z0-9_-]{43}$/)
  })

  it('creates unique states', function () {
    expect(createState()).not.toBe(createState())
  })

  it('accepts only the exact state', function () {
    expect(verifyState('abc', 'abc')).toBe(true)
    expect(verifyState('abc', 'abd')).toBe(false)
    expect(verifyState('abc', 'abcd')).toBe(false)
    expect(verifyState(undefined, 'abc')).toBe(false)
  })
})
