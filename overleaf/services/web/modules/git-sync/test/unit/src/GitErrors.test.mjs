import { describe, it, expect } from 'vitest'
import { classifyGitError } from '../../../app/src/GitErrors.mjs'

const access = (reason, repo = 'alice/paper') => ({
  stderr: `fatal: unable to access 'https://git.example.org/${repo}.git/': ${reason}`,
})

describe('classifyGitError', function () {
  it.each([
    ['Could not resolve host: git.example.org', 'connection_failed'],
    ['Failed to connect to git.example.org port 443 after 0 ms: Could not connect to server', 'connection_failed'],
    ['Operation too slow. Less than 1 bytes/sec transferred the last 120 seconds', 'connection_failed'],
    ['The requested URL returned error: 503', 'connection_failed'],
    ['server certificate verification failed. CAfile: none CRLfile: none', 'tls_error'],
    ['SSL certificate problem: self-signed certificate', 'tls_error'],
    ['The requested URL returned error: 401', 'reconnect_required'],
    ['The requested URL returned error: 404', 'repo_not_found'],
  ])('maps %s', function (reason, code) {
    expect(classifyGitError(access(reason)).code).toBe(code)
  })

  it('does not read the repository name as the reason', function () {
    expect(classifyGitError(access('something else', 'alice/ssl-connect'))).toBe(null)
  })
})
