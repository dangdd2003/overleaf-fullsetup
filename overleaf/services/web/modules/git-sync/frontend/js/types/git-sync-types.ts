import type { ComponentType } from 'react'

export type GitProviderId = 'github' | 'gitlab' | 'gitea'

// Everything a provider-specific wrapper supplies to the shared Git sync UI.
export type GitProviderUi = {
  id: GitProviderId
  label: string
  // Starts OAuth linking. Undefined for providers where the user enters a server and token.
  linkUrl?: string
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
  lastError?: { code: string; message: string } | null
  reconnectRequired?: boolean
  // The account is now linked to another server than the project
  serverChanged?: boolean
  canSync?: boolean
}

export type GitAccountStatus = {
  linked: boolean
  username?: string | null
  // An admin switched this integration off for the account
  turnedOff?: boolean
  reconnectRequired?: boolean
  serverUrl?: string
}

export type GitRepo = {
  name: string
  owner: { login: string }
  private: boolean
  default_branch: string
  empty: boolean
}
