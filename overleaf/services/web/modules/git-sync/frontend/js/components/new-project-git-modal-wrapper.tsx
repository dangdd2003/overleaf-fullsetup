import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  OLModal,
  OLModalBody,
  OLModalFooter,
  OLModalHeader,
  OLModalTitle,
} from '@/shared/components/ol/ol-modal'
import OLButton from '@/shared/components/ol/ol-button'
import Notification from '@/shared/components/notification'
import { useLocation } from '@/shared/hooks/use-location'
import { useFeatureFlag } from '@/shared/context/split-test-context'
import type { GitProviderUi, GitRepo } from '../types/git-sync-types'
import {
  describeGitSyncError,
  gitSyncRequest,
  isReconnectError,
} from '../utils/git-sync-request'

type Props = { provider: GitProviderUi; onHide: () => void }

const SEARCH_DEBOUNCE_MS = 300

export default function NewProjectGitModalWrapper({ provider, onHide }: Props) {
  if (!provider.enabled()) return null
  return <NewProjectGitModalWrapperInner provider={provider} onHide={onHide} />
}

function NewProjectGitModalWrapperInner({ provider, onHide }: Props) {
  const { t } = useTranslation()
  const themed = useFeatureFlag('themed-modals')
  const location = useLocation()

  const [search, setSearch] = useState('')
  const [debouncedSearch, setDebouncedSearch] = useState('')
  const [repos, setRepos] = useState<GitRepo[]>([])
  const [nextReposPage, setNextReposPage] = useState(1)
  const [reposHasMore, setReposHasMore] = useState(false)
  const [reposLoading, setReposLoading] = useState(true)
  // Separates "failed to load" from "no repositories".
  const [reposError, setReposError] = useState<unknown>(null)

  const [selected, setSelected] = useState<GitRepo | null>(null)
  const [branches, setBranches] = useState<string[]>([])
  const [branch, setBranch] = useState('')
  const [branchesHasMore, setBranchesHasMore] = useState(false)
  const [branchesPage, setBranchesPage] = useState(1)
  const [branchesError, setBranchesError] = useState<unknown>(null)

  const [projectName, setProjectName] = useState('')
  const [working, setWorking] = useState(false)
  const [error, setError] = useState<unknown>(null)
  // Ignores responses from searches that were superseded by a newer one.
  const requestId = useRef(0)

  useEffect(() => {
    const timer = window.setTimeout(
      () => setDebouncedSearch(search.trim()),
      SEARCH_DEBOUNCE_MS
    )
    return () => window.clearTimeout(timer)
  }, [search])

  const loadRepos = useCallback(
    (page: number, query: string) => {
      const id = ++requestId.current
      setReposLoading(true)
      setReposError(null)
      const params = new URLSearchParams({ search: query, page: String(page) })
      gitSyncRequest<{ repos: GitRepo[]; hasMore: boolean; nextPage?: number }>(
        `/auth/${provider.id}/repos?${params}`
      )
        .then(data => {
          if (id !== requestId.current) return
          setRepos(prev => (page === 1 ? data.repos : [...prev, ...data.repos]))
          setReposHasMore(data.hasMore)
          setNextReposPage(data.nextPage ?? page + 1)
        })
        .catch(err => {
          if (id !== requestId.current) return
          setReposError(err)
        })
        .finally(() => {
          if (id === requestId.current) setReposLoading(false)
        })
    },
    [provider.id]
  )

  useEffect(() => {
    loadRepos(1, debouncedSearch)
  }, [debouncedSearch, loadRepos])

  const selectRepo = useCallback(
    (repo: GitRepo) => {
      setSelected(repo)
      setProjectName('')
      setBranches([])
      setBranch(repo.default_branch)
      setBranchesError(null)
      setBranchesPage(1)
      const params = new URLSearchParams({
        owner: repo.owner.login,
        name: repo.name,
        page: '1',
      })
      gitSyncRequest<{ branches: string[]; hasMore: boolean }>(
        `/auth/${provider.id}/branches?${params}`
      )
        .then(data => {
          setBranches(data.branches)
          setBranchesHasMore(data.hasMore)
          // Default branch is preselected; fall back to the first listed branch.
          setBranch(
            data.branches.includes(repo.default_branch)
              ? repo.default_branch
              : (data.branches[0] ?? repo.default_branch)
          )
        })
        .catch(err => setBranchesError(err))
    },
    [provider.id]
  )

  const loadMoreBranches = useCallback(() => {
    if (!selected) return
    const page = branchesPage + 1
    const params = new URLSearchParams({
      owner: selected.owner.login,
      name: selected.name,
      page: String(page),
    })
    gitSyncRequest<{ branches: string[]; hasMore: boolean }>(
      `/auth/${provider.id}/branches?${params}`
    )
      .then(data => {
        setBranches(prev => [...prev, ...data.branches])
        setBranchesHasMore(data.hasMore)
        setBranchesPage(page)
      })
      .catch(err => setBranchesError(err))
  }, [branchesPage, provider.id, selected])

  const handleImport = useCallback(async () => {
    if (!selected || !branch) return
    setWorking(true)
    setError(null)
    try {
      const data = await gitSyncRequest<{ projectId: string }>(
        `/auth/${provider.id}/import`,
        {
          method: 'POST',
          body: {
            repoOwner: selected.owner.login,
            repoName: selected.name,
            branch,
            projectName: projectName || selected.name,
          },
        }
      )
      location.assign(`/project/${data.projectId}`)
    } catch (err) {
      setError(err)
    } finally {
      setWorking(false)
    }
  }, [branch, location, projectName, provider.id, selected])

  const errorText = error ? describeGitSyncError(error, t, provider) : null
  const needsReconnect = isReconnectError(error) || isReconnectError(reposError)

  return (
    <OLModal themed={themed} show onHide={onHide}>
      <OLModalHeader>
        <OLModalTitle>
          {t('git_sync_select_repository', 'Select a __provider__ repository', {
            provider: provider.label,
          })}
        </OLModalTitle>
      </OLModalHeader>
      <OLModalBody>
        {needsReconnect ? (
          <Notification
            type="warning"
            content={t(
              'git_sync_link_to_import',
              'Link your __provider__ account to choose a repository.',
              { provider: provider.label }
            )}
          />
        ) : null}
        {!needsReconnect ? (
          <>
            <div className="form-group">
              <label htmlFor={`${provider.id}-import-search`}>
                {t('search', 'Search')}
              </label>
              <input
                id={`${provider.id}-import-search`}
                type="search"
                className="form-control"
                placeholder={t('git_sync_search_repositories', 'Search repositories')}
                value={search}
                onChange={e => setSearch(e.target.value)}
              />
            </div>
            <div aria-live="polite" className="sr-only">
              {reposLoading
                ? t('loading', 'Loading')
                : t('git_sync_repository_count', '__count__ repositories', {
                    count: repos.length,
                  })}
            </div>
            {reposError ? (
              <div className="d-flex align-items-center gap-2">
                <Notification
                  type="error"
                  content={t('git_sync_repositories_failed', 'Could not load repositories. Try again.')}
                />
                <OLButton
                  size="sm"
                  variant="secondary"
                  onClick={() => loadRepos(1, debouncedSearch)}
                >
                  {t('try_again', 'Try again')}
                </OLButton>
              </div>
            ) : repos.length === 0 && !reposLoading ? (
              <p>{t('git_sync_no_repositories', 'No repositories found.')}</p>
            ) : (
              <ul className="list-group" aria-label={provider.label}>
                {repos.map(repo => (
                  <li key={`${repo.owner.login}/${repo.name}`}>
                    <button
                      type="button"
                      className={`list-group-item ${selected === repo ? 'active' : 'bg-transparent text-reset'}`}
                      aria-pressed={selected === repo}
                      onClick={() => selectRepo(repo)}
                    >
                      {repo.owner.login}/{repo.name}
                      {repo.empty ? t('github_repo_empty', ' (empty)') : ''}
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {reposHasMore ? (
              <OLButton
                size="sm"
                variant="secondary"
                disabled={reposLoading}
                onClick={() => loadRepos(nextReposPage, debouncedSearch)}
              >
                {t('git_sync_load_more', 'Load more')}
              </OLButton>
            ) : null}
            {selected ? (
              <div className="form-group mt-3">
                <label htmlFor={`${provider.id}-import-branch`}>
                  {t('git_sync_branch', 'Branch')}
                </label>
                {branchesError ? (
                  <Notification
                    type="error"
                    content={t('git_sync_branches_failed', 'Could not load branches. Try again.')}
                  />
                ) : (
                  <select
                    id={`${provider.id}-import-branch`}
                    className="form-control"
                    value={branch}
                    onChange={e => setBranch(e.target.value)}
                  >
                    {branches.map(name => (
                      <option key={name} value={name}>
                        {name}
                      </option>
                    ))}
                  </select>
                )}
                {branchesHasMore ? (
                  <OLButton size="sm" variant="secondary" onClick={loadMoreBranches}>
                    {t('git_sync_load_more', 'Load more')}
                  </OLButton>
                ) : null}
              </div>
            ) : null}
            <div className="form-group">
              <label htmlFor={`${provider.id}-import-project-name`}>
                {t('project_name', 'Project name')}
              </label>
              <input
                id={`${provider.id}-import-project-name`}
                type="text"
                className="form-control"
                value={projectName}
                onChange={e => setProjectName(e.target.value)}
                placeholder={selected?.name ?? ''}
              />
            </div>
          </>
        ) : null}
        {errorText ? <Notification type="error" content={errorText} /> : null}
      </OLModalBody>
      <OLModalFooter>
        <OLButton variant="secondary" onClick={onHide}>
          {t('cancel', 'Cancel')}
        </OLButton>
        <OLButton
          variant="primary"
          disabled={!selected || selected.empty || !branch || working || needsReconnect}
          onClick={handleImport}
        >
          {t('import', 'Import')}
        </OLButton>
      </OLModalFooter>
    </OLModal>
  )
}
