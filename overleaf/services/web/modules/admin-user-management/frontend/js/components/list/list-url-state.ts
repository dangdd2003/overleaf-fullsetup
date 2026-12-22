import {
  PAGE_SIZES,
  type SortBy,
  type SortOrder,
  type StatusFilter,
} from './list-types'

export interface ListUrlState {
  page: number
  pageSize: number
  status: StatusFilter
  auth: string
  role: string
  search: string
  sortBy: SortBy
  sortOrder: SortOrder
}

export const LIST_URL_DEFAULTS: ListUrlState = {
  page: 1,
  pageSize: 20,
  status: 'all',
  auth: 'all',
  role: 'all',
  search: '',
  sortBy: 'signUpDate',
  sortOrder: 'desc',
}

const STATUSES: StatusFilter[] = [
  'all',
  'active',
  'suspended',
  'never_logged_in',
  'inactive',
  'deleted',
]
const ROLES = ['all', 'admin', 'user']
const SORTS: SortBy[] = [
  'signUpDate',
  'lastLoggedIn',
  'lastActive',
  'name',
  'email',
]

// The list state in the query string, with anything unknown set to its default
export function readListUrlState(search: string): ListUrlState {
  const params = new URLSearchParams(search)
  const page = parseInt(params.get('page') ?? '', 10)
  const pageSize = parseInt(params.get('pageSize') ?? '', 10)
  const status = params.get('status') as StatusFilter
  const role = params.get('role') ?? ''
  const sortBy = params.get('sortBy') as SortBy
  const deleted = status === 'deleted'
  const sortOrder = params.get('sortOrder') as SortOrder
  return {
    page: page > 0 ? page : LIST_URL_DEFAULTS.page,
    pageSize: PAGE_SIZES.includes(pageSize)
      ? pageSize
      : LIST_URL_DEFAULTS.pageSize,
    status: STATUSES.includes(status) ? status : LIST_URL_DEFAULTS.status,
    auth: params.get('auth') || LIST_URL_DEFAULTS.auth,
    role: ROLES.includes(role) ? role : LIST_URL_DEFAULTS.role,
    search: (params.get('search') ?? '').trim().slice(0, 100),
    sortBy: deleted && sortBy !== 'name' && sortBy !== 'email'
      ? 'deletedAt'
      : SORTS.includes(sortBy) ? sortBy : LIST_URL_DEFAULTS.sortBy,
    sortOrder:
      sortOrder === 'asc' || sortOrder === 'desc'
        ? sortOrder
        : LIST_URL_DEFAULTS.sortOrder,
  }
}

// Only the values that differ from the defaults, so a plain list has a clean URL
export function listUrlSearch(state: ListUrlState): string {
  const params = new URLSearchParams()
  for (const key of Object.keys(LIST_URL_DEFAULTS) as (keyof ListUrlState)[]) {
    const value = state[key]
    if (value !== LIST_URL_DEFAULTS[key] && value !== '') {
      params.set(key, String(value))
    }
  }
  const query = params.toString()
  return query ? `?${query}` : ''
}
