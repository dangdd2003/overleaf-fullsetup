import Settings from '@overleaf/settings'

export function hasPassword(user) {
  return typeof user?.hashedPassword === 'string' && user.hashedPassword !== ''
}

// The login methods an account can sign in with, as the admin pages show them
export function authMethodsOf(user) {
  const authMethods = []
  if (hasPassword(user)) authMethods.push({ type: 'local' })
  if (user.samlIdentifiers?.length) authMethods.push({ type: 'saml' })
  for (const { providerId } of user.thirdPartyIdentifiers ?? []) {
    const providers = Settings.oauthProviders ?? {}
    authMethods.push({
      type: 'oidc',
      providerId,
      name: Object.hasOwn(providers, providerId)
        ? (providers[providerId]?.name ?? providerId)
        : providerId,
    })
  }
  if (authMethods.length === 0) {
    authMethods.push({ type: user.loginCount > 0 ? 'ldap' : 'pending' })
  }
  return authMethods
}

// The external ids an account is linked with, for the account page
export function externalIdentifiersOf(user) {
  const providers = Settings.oauthProviders ?? {}
  return [
    ...(user?.samlIdentifiers ?? []).map(id => ({
      type: 'saml',
      externalUserId: id.externalUserId,
    })),
    ...(user?.thirdPartyIdentifiers ?? []).map(id => ({
      type: 'oidc',
      providerId: id.providerId,
      name: Object.hasOwn(providers, id.providerId)
        ? (providers[id.providerId]?.name ?? id.providerId)
        : id.providerId,
      externalUserId: id.externalUserId,
    })),
  ]
}

// Which account fields the external login provider sets on every sign-in.
// Local password accounts are never locked.
export function lockedOnLogin(authMethods) {
  const methods = authMethods.map(m => m.type).filter(t => t !== 'pending')
  const all = test => methods.length > 0 && methods.every(test)
  return {
    details: all(
      m => m !== 'local' && Boolean(Settings[m]?.updateUserDetailsOnLogin)
    ),
    isAdmin: all(
      m =>
        m !== 'local' &&
        Boolean(Settings[m]?.attAdmin) &&
        Boolean(Settings[m]?.valAdmin)
    ),
  }
}
