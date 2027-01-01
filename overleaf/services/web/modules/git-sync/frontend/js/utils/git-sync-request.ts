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
    if (error.code === 'busy' || error.code === 'lock_lost') {
      return t('git_sync_busy', 'A sync is already running. Try again in a moment.')
    }
    const options = { provider: provider.label }
    switch (error.code) {
      case 'disabled_by_admin':
        return t('feature_currently_unavailable', 'This feature is currently unavailable.')
      case 'project_too_large':
        return t('project_too_large', 'Project too large')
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
      case 'server_changed':
        return t('git_sync_server_changed', 'This project was linked to another __provider__ server. Unlink it, then link it again.', options)
      case 'cloud_server':
        return t('git_sync_own_server_only', 'This form is only for your own __provider__ server, not for __server__.', { ...options, server: provider.cloudUrl })
      case 'token_refused':
        return t('git_sync_token_refused', '__provider__ refused the access token. Check the token and try again.', options)
      case 'insufficient_scope':
        return provider.tokenScopes
          ? t('git_sync_insufficient_scope', '__provider__ denied access. Your account or its access token is missing a permission. A token needs: __scopes__', {
              ...options,
              scopes: provider.tokenScopes.join(', '),
            })
          : t('git_sync_insufficient_scope_unknown', '__provider__ denied access. Your account or its access token is missing a permission.', options)
      case 'invalid_server_address':
      case 'invalid_url':
      case 'blocked_address':
        return t('git_sync_invalid_server_address', 'This address cannot be used. Enter a public https:// address on port 443.')
      case 'github_empty_repository_error':
      case 'gitea_empty_repository_error':
      case 'gitlab_empty_repository_error':
        return t('git_sync_empty_repository', 'This __provider__ repository is empty. Add a file to it, then try again.', options)
      case 'github_no_master_branch_error':
      case 'gitea_no_master_branch_error':
      case 'gitlab_no_master_branch_error':
        return t('github_no_master_branch_error', 'This repository cannot be imported as it is missing a default branch. Please make sure the project has a default branch')
      case 'repo_exists':
      case 'repo_name_taken':
        return t('git_sync_repo_name_taken', 'A repository with this name already exists and is not empty. Choose another name.')
      case 'repo_created_not_linked':
        return t('git_sync_repo_created_not_linked', 'The repository was created in __provider__, but this project could not be linked to it. Try again.', options)
      case 'http_error':
      case 'gitea_api_error':
      case 'gitlab_api_error':
      case 'response_too_large':
      case 'unsupported_encoding':
      case 'dns_error':
      case 'connection_failed':
      case 'timeout':
        return t('git_sync_server_unreachable', 'Could not reach the __provider__ server. Check the address, or try again later.', options)
      case 'tls_error':
        return t('git_sync_tls_error', 'No secure connection to the __provider__ server. It needs a certificate from a trusted authority and TLS 1.2 or later.', options)
      case 'redirect_refused':
        return t('git_sync_server_redirects', 'This address redirects to another one. Enter the final address of your __provider__ server.', options)
    }
  }
  // An error without a message has its code there, which says nothing to a user
  if (error instanceof Error && error.message && error.message !== (error as { code?: string }).code) {
    return error.message
  }
  return t('generic_something_went_wrong', 'Sorry, something went wrong')
}

export function isReconnectError(error: unknown): boolean {
  return (
    error instanceof GitSyncRequestError && error.code === 'reconnect_required'
  )
}
