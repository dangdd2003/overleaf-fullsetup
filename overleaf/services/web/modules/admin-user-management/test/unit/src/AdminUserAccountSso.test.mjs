import { describe, it, expect, vi, afterEach } from 'vitest'
import { authMethodsOf, lockedOnLogin } from '../../../app/src/AdminUserSso.mjs'

const { settings } = vi.hoisted(() => ({
  settings: { oauthProviders: {} },
}))

vi.mock('@overleaf/settings', () => ({ default: settings }))

describe('AdminUserSso', () => {
  afterEach(() => {
    settings.oauthProviders = {}
    delete settings.saml
    delete settings.ldap
  })

  describe('authMethodsOf', () => {
    it('lists local when a password hash is set', () => {
      expect(authMethodsOf({ hashedPassword: 'h' })).toEqual([{ type: 'local' }])
    })

    it('ignores an empty password hash', () => {
      expect(authMethodsOf({ hashedPassword: '', loginCount: 0 })).toEqual([
        { type: 'pending' },
      ])
    })

    it('lists saml and oidc with provider names', () => {
      settings.oauthProviders = { github: { name: 'GitHub' } }
      expect(
        authMethodsOf({
          samlIdentifiers: [{ providerId: 's' }],
          thirdPartyIdentifiers: [{ providerId: 'github' }, { providerId: 'okta' }],
        })
      ).toEqual([
        { type: 'saml' },
        { type: 'oidc', providerId: 'github', name: 'GitHub' },
        { type: 'oidc', providerId: 'okta', name: 'okta' },
      ])
    })

    it('does not treat inherited keys as provider names', () => {
      expect(
        authMethodsOf({ thirdPartyIdentifiers: [{ providerId: 'constructor' }] })
      ).toEqual([{ type: 'oidc', providerId: 'constructor', name: 'constructor' }])
    })

    it('falls back to ldap for a logged-in account with no other method', () => {
      expect(authMethodsOf({ loginCount: 3 })).toEqual([{ type: 'ldap' }])
    })
  })

  describe('lockedOnLogin', () => {
    it('locks details when every external method updates details on login', () => {
      settings.ldap = { updateUserDetailsOnLogin: true }
      expect(lockedOnLogin([{ type: 'ldap' }])).toEqual({ details: true, isAdmin: false })
    })

    it('locks the admin flag only when the provider sets it on login', () => {
      settings.saml = { attAdmin: true, valAdmin: true }
      expect(lockedOnLogin([{ type: 'saml' }])).toEqual({ details: false, isAdmin: true })
      settings.saml = { attAdmin: true, valAdmin: false }
      expect(lockedOnLogin([{ type: 'saml' }])).toEqual({ details: false, isAdmin: false })
    })

    it('never locks an account with a local password', () => {
      settings.saml = { updateUserDetailsOnLogin: true, attAdmin: true, valAdmin: true }
      expect(
        lockedOnLogin([{ type: 'local' }, { type: 'saml' }])
      ).toEqual({ details: false, isAdmin: false })
    })

    it('ignores pending and never locks with no methods', () => {
      expect(lockedOnLogin([{ type: 'pending' }])).toEqual({ details: false, isAdmin: false })
    })
  })
})
