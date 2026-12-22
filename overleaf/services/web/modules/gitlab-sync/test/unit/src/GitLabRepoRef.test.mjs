import { describe, it, expect } from 'vitest'
import {
  validateRepoRef,
  encodedProjectPath,
} from '../../../app/src/GitLabRepoRef.mjs'

describe('GitLab repository references', function () {
  it('accepts a flat and a nested namespace', function () {
    expect(() => validateRepoRef({ owner: 'alice', name: 'paper', branch: 'main' })).not.toThrow()
    expect(() =>
      validateRepoRef({ owner: 'org/team/sub', name: 'thesis.v2', branch: 'feature/intro' })
    ).not.toThrow()
  })

  it('refuses traversal and malformed segments in the owner', function () {
    for (const owner of ['..', 'a/../b', 'a/./b', 'a//b', '/a', 'a/', 'a/x.git', 'a b', 'a?b', 'a#b', '']) {
      expect(() => validateRepoRef({ owner, name: 'p' })).toThrow()
    }
  })

  it('refuses bad names and branches', function () {
    expect(() => validateRepoRef({ owner: 'a', name: '..' })).toThrow()
    expect(() => validateRepoRef({ owner: 'a', name: 'x.git' })).toThrow()
    expect(() => validateRepoRef({ owner: 'a', name: 'p', branch: 'a..b' })).toThrow()
    expect(() => validateRepoRef({ owner: 'a', name: 'p', branch: '-x' })).toThrow()
  })

  it('encodes the slashes between namespaces', function () {
    expect(encodedProjectPath({ owner: 'org/team', name: 'paper' })).toBe('org%2Fteam%2Fpaper')
  })
})
