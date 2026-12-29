import getMeta from '@/utils/meta'
import type { GitProviderUi } from '../types/git-sync-types'

export class GitSyncRequestError extends Error {
  code: string
  status: number
  retryAt?: string

  constructor(
    message: string,
    code: string,
    status: number,
    retryAt?: string
  ) {
    super(message || code || `Request failed with status ${status}`)
    this.code = code
    this.status = status
    this.retryAt = retryAt
  }
}

// JSON request with the CSRF header. Errors carry the server code, so the UI can
// pick reconnect, rate-limit or busy copy.
export async function gitSyncRequest<T = any>(
  url: string,
  options: { method?: 'GET' | 'POST'; body?: unknown } = {}
): Promise<T> {
  const method = options.method ?? 'GET'
  const res = await fetch(url, {
    method,
    credentials: 'same-origin',
    headers:
      method === 'GET'
        ? undefined
        : {
            'Content-Type': 'application/json',
            'X-Csrf-Token': getMeta('ol-csrfToken') ?? '',
          },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    throw new GitSyncRequestError(
      data?.message ?? '',
      data?.code ?? '',
      res.status,
      data?.retryAt
    )
  }
  return data as T
}

// Local wall-clock time, in the page language, for "try again at" copy.
export function formatRetryTime(retryAt: string): string {
  return new Date(retryAt).toLocaleTimeString(
    getMeta('ol-i18n')?.currentLangCode ?? 'en',
    { hour: '2-digit', minute: '2-digit' }
  )
}

type Translate = (
  key: string,
  defaultValue: string,
  options?: Record<string, unknown>
) => string

// Maps a request error to the message shown in the UI.
export function describeGitSyncError(
  error: unknown,
  t: Translate,
  provider: GitProviderUi
): string {
  if (error instanceof GitSyncRequestError) {
    if (error.code === 'reconnect_required') {
      return t('git_sync_reconnect_required', 'Your __provider__ link needs to be renewed.', {
        provider: provider.label,
      })
    }
    if (error.code === 'rate_limited') {
      return error.retryAt
        ? t('git_sync_rate_limited_until', '__provider__ rate limit reached. Try again at __time__.', {
            provider: provider.label,
            time: formatRetryTime(error.retryAt),
          })
        : t('git_sync_rate_limited', '__provider__ rate limit reached. Try again later.', {
            provider: provider.label,
          })
    }
    if (error.code === 'busy') {
      return t('git_sync_busy', 'A sync is already running. Try again in a moment.')
    }
    const options = { provider: provider.label }
    switch (error.code) {
      case 'disabled_by_admin':
        return t('feature_currently_unavailable', 'This feature is currently unavailable.')
      case 'branch_not_found':
        return t('git_sync_branch_not_found', 'The branch was not found in __provider__. It may have been renamed or deleted.', options)
      case 'repo_not_found':
        return t('git_sync_repo_not_found', 'The repository was not found in __provider__. It may have been renamed or deleted, or you no longer have access to it.', options)
      case 'permission_denied':
        return t('git_sync_permission_denied', 'You don’t have permission to change this repository in __provider__.', options)
      case 'branch_protected':
        return t('git_sync_branch_protected', 'The branch is protected in __provider__, so changes can’t be pushed to it.', options)
      case 'push_rejected':
        return t('git_sync_push_rejected', 'The branch changed in __provider__ during the sync. Try again.', options)
    }
  }
  if (error instanceof Error && error.message) return error.message
  return t('generic_something_went_wrong', 'Sorry, something went wrong')
}

export function isReconnectError(error: unknown): boolean {
  return (
    error instanceof GitSyncRequestError && error.code === 'reconnect_required'
  )
}
