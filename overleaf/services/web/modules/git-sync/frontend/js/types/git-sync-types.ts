import type { ComponentType } from 'react'

export type GitProviderId = 'github' | 'gitlab' | 'gitea'

// Everything a provider-specific wrapper supplies to the shared Git sync UI.
export type GitProviderUi = {
  id: GitProviderId
  label: string
  // Starts OAuth linking. Undefined for providers where the user enters a server and token.
  linkUrl?: string
  // The user can link their own server with an address and a token instead of OAuth
  ownServer?: boolean
  // The provider's own cloud address, shown and prefilled in the server form
  cloudUrl?: string
  // Permissions an access token needs
  tokenScopes?: string[]
  // What the provider calls a merge request
  mergeRequestName?: 'merge' | 'pull'
  // Feature flag read from the page meta tags. Off by default.
  enabled: () => boolean
  Logo: ComponentType<{ size?: number }>
}

export type GitRepoRef = { owner: string; name: string }

export type GitProjectStatus = {
  linked: boolean
  repo?: GitRepoRef
  branch?: string
  syncState?: 'idle' | 'syncing' | 'conflict' | 'error'
  outgoing?: boolean
  incoming?: number
  conflictBranch?: string | null
  mergeRequestUrl?: string
  lastError?: { code: string; message?: string; retryAt?: string } | null
  reconnectRequired?: boolean
  // The account is now linked to another server than the project
  serverChanged?: boolean
  canSync?: boolean
}

// A path the sync left out, and why
export type GitSyncWarning = { path: string; code: string }

// What sync and continue-merge answer
export type GitSyncResult = {
  code: 'ok' | 'upToDate' | 'conflict' | 'notMerged'
  branchName?: string
  warnings?: GitSyncWarning[]
  // The remote branch was force-pushed since the last sync
  historyRewritten?: boolean
  // Still holds the project's side of a conflict that was merged without it
  keptBranch?: string
}

export type GitAccountStatus = {
  linked: boolean
  username?: string | null
  // An admin switched this integration off for the account
  turnedOff?: boolean
  reconnectRequired?: boolean
  // Set when the account is linked with a server address and a token
  serverUrl?: string
  // No OAuth app is set up, so only a server and a token can link
  oauthUnavailable?: boolean
}

export type GitRepo = {
  name: string
  owner: { login: string }
  private: boolean
  default_branch: string
  empty: boolean
}
