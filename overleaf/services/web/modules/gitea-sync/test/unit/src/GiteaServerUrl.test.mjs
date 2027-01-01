import { describe, it, expect } from 'vitest'
import { normalizeServerUrl, apiBaseFor } from '../../../app/src/GiteaServerUrl.mjs'

describe('Gitea server address', function () {
  it('accepts an https origin and keeps a subpath', function () {
    expect(normalizeServerUrl('https://git.example.org/')).toBe('https://git.example.org')
    expect(normalizeServerUrl('https://example.org/gitea/')).toBe('https://example.org/gitea')
    expect(apiBaseFor('https://example.org/gitea')).toBe('https://example.org/gitea/api/v1')
  })

  it('refuses http, credentials, queries and traversal', function () {
    for (const url of [
      'http://git.example.org',
      'https://user:pw@git.example.org',
      'https://git.example.org/?x=1',
      'https://git.example.org/a/../b',
      'not a url',
      '',
    ]) {
      expect(() => normalizeServerUrl(url)).toThrow(
        expect.objectContaining({ code: 'invalid_server_address', status: 400 })
      )
    }
  })

  it('accepts port 443 only', function () {
    expect(normalizeServerUrl('https://git.example.org:443/')).toBe('https://git.example.org')
    for (const url of ['https://git.example.org:8443', 'https://git.example.org:3000/gitea']) {
      expect(() => normalizeServerUrl(url)).toThrow(
        expect.objectContaining({ code: 'invalid_server_address', status: 400 })
      )
    }
  })
})
