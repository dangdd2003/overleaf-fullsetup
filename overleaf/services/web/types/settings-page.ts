export type AccessToken = {
  _id: string
  name: string
  tokenPrefix: string
  createdAt: string
  lastUsedAt?: string
  expiresAt?: string
  scopes?: string[]
}

export type SAMLError = {
  translatedMessage?: string
  message?: string
  tryAgain?: boolean
  name?: string
}

export type InstitutionLink = {
  universityName: string
  hasEntitlement?: boolean
}
