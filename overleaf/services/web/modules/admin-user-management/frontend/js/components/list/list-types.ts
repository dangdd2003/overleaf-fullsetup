export interface AuthMethod {
  type: 'local' | 'saml' | 'ldap' | 'pending' | 'oidc'
  providerId?: string
  name?: string
}

export interface ActiveUser {
  _id: string
  email: string
  first_name?: string
  last_name?: string
  isAdmin?: boolean
  suspended?: boolean
  holdingAccount?: boolean
  signUpDate?: string
  lastActive?: string
  lastLoggedIn?: string
  role?: string
  institution?: string
  authMethods?: AuthMethod[]
  // secondary emails that the active search matched
  matchedEmails?: { email: string; confirmed: boolean }[]
  status?: UserStatus
}

// One per account, in the order admins act on them
export type UserStatus = 'suspended' | 'pending' | 'inactive' | 'active'

export interface EnabledLogins {
  ldap: boolean
  saml: boolean
}

export interface DeletedUserRecord {
  _id: string
  deleterData?: {
    deletedAt?: string
    deletedUserId?: string
  }
  user?: {
    _id?: string
    email?: string
    first_name?: string
    last_name?: string
    isAdmin?: boolean
    signUpDate?: string
    authMethods?: AuthMethod[]
  }
}

export interface ProviderOption {
  id: string
  name: string
  // the OIDC provider set up in the settings
  configured?: boolean
}

export interface UserListCounts {
  status: Record<string, number>
  auth: Record<string, number>
  role: Record<string, number>
}

export type StatusFilter =
  | 'all'
  | 'active'
  | 'suspended'
  | 'never_logged_in'
  | 'inactive'
  | 'deleted'

export type SortBy =
  | 'signUpDate'
  | 'lastLoggedIn'
  | 'lastActive'
  | 'name'
  | 'email'
  | 'deletedAt'
export type SortOrder = 'asc' | 'desc'

export const PAGE_SIZES = [10, 20, 50, 100, 200]
