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
import OLFormControl from '@/shared/components/ol/ol-form-control'
import OLFormGroup from '@/shared/components/ol/ol-form-group'
import OLFormLabel from '@/shared/components/ol/ol-form-label'
import OLFormSelect from '@/shared/components/ol/ol-form-select'
import OLSpinner from '@/shared/components/ol/ol-spinner'
import OLTable from '@/shared/components/ol/ol-table'
import MaterialIcon from '@/shared/components/material-icon'
import Notification from '@/shared/components/notification'
import { useLocation } from '@/shared/hooks/use-location'
import { useFeatureFlag } from '@/shared/context/split-test-context'
import type {
  GitProviderUi,
  GitRepo,
  GitSyncWarning,
} from '../types/git-sync-types'
import GitSyncWarnings from './git-sync-warnings'
import {
  describeGitSyncError,
  gitSyncRequest,
  isReconnectError,
} from '../utils/git-sync-request'

type Props = { provider: GitProviderUi; onHide: () => void }

type ImportResult = { projectId: string; warnings?: GitSyncWarning[] }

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
  // Set when the import left files out, to list them before the project opens
  const [imported, setImported] = useState<ImportResult | null>(null)
  const [error, setError] = useState<unknown>(null)
  // Ignores responses from searches that were superseded by a newer one.
  const requestId = useRef(0)
  // The same for branch responses of a repository chosen earlier
  const branchRequestId = useRef(0)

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
      const id = ++branchRequestId.current
      setSelected(repo)
      setError(null)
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
          if (id !== branchRequestId.current) return
          // Only an empty repository has no branches
          if (data.branches.length === 0) {
            const empty = { ...repo, empty: true }
            setSelected(prev => (prev === repo ? empty : prev))
            setRepos(prev => prev.map(r => (r === repo ? empty : r)))
          }
          // The default branch may be on a later page, so it stays listed
          const listed =
            data.hasMore && !data.branches.includes(repo.default_branch)
              ? [repo.default_branch, ...data.branches]
              : data.branches
          setBranches(listed)
          setBranchesHasMore(data.hasMore)
          // Default branch is preselected; fall back to the first listed branch.
          setBranch(
            listed.includes(repo.default_branch)
              ? repo.default_branch
              : (listed[0] ?? repo.default_branch)
          )
        })
        .catch(err => {
          if (id === branchRequestId.current) setBranchesError(err)
        })
    },
    [provider.id]
  )

  const loadMoreBranches = useCallback(() => {
    if (!selected) return
    const page = branchesPage + 1
    const id = branchRequestId.current
    const params = new URLSearchParams({
      owner: selected.owner.login,
      name: selected.name,
      page: String(page),
    })
    gitSyncRequest<{ branches: string[]; hasMore: boolean }>(
      `/auth/${provider.id}/branches?${params}`
    )
      .then(data => {
        if (id !== branchRequestId.current) return
        setBranches(prev => [
          ...prev,
          ...data.branches.filter(name => !prev.includes(name)),
        ])
        setBranchesHasMore(data.hasMore)
        setBranchesPage(page)
      })
      .catch(err => {
        if (id === branchRequestId.current) setBranchesError(err)
      })
  }, [branchesPage, provider.id, selected])

  const handleImport = useCallback(async () => {
    if (!selected || !branch) return
    setWorking(true)
    setError(null)
    try {
      const data = await gitSyncRequest<ImportResult>(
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
      if (data.warnings?.length) setImported(data)
      else location.assign(`/project/${data.projectId}`)
    } catch (err) {
      setError(err)
    } finally {
      setWorking(false)
    }
  }, [branch, location, projectName, provider.id, selected])

  const errorText = error ? describeGitSyncError(error, t, provider) : null
  const needsReconnect = isReconnectError(error) || isReconnectError(reposError)

  if (imported) {
    return (
      <OLModal themed={themed} className="project-list-modal" show onHide={onHide}>
        <OLModalHeader>
          <OLModalTitle>{projectName || selected?.name}</OLModalTitle>
        </OLModalHeader>
        <OLModalBody>
          <GitSyncWarnings warnings={imported.warnings} />
        </OLModalBody>
        <OLModalFooter>
          <OLButton
            variant="primary"
            onClick={() => location.assign(`/project/${imported.projectId}`)}
          >
            {t('open_project', 'Open Project')}
          </OLButton>
        </OLModalFooter>
      </OLModal>
    )
  }

  return (
    <OLModal
      themed={themed}
      className="project-list-modal git-import-modal"
      size="lg"
      scrollable
      show
      onHide={onHide}
    >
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
            action={
              <OLButton
                size="sm"
                variant="secondary"
                href="/user/settings#project-sync"
              >
                {t('git_sync_open_account_settings', 'Open account settings')}
              </OLButton>
            }
          />
        ) : null}
        {!needsReconnect && !selected ? (
          <>
            <OLFormGroup>
              <OLFormControl
                type="search"
                value={search}
                onChange={e => setSearch(e.target.value)}
                placeholder={t('git_sync_search_repositories', 'Search repositories')}
                aria-label={t('git_sync_search_repositories', 'Search repositories')}
                prepend={<MaterialIcon type="search" />}
              />
            </OLFormGroup>
            <div aria-live="polite" className="visually-hidden">
              {reposLoading
                ? t('loading', 'Loading')
                : t('git_sync_repository_count', '__count__ repositories', {
                    count: repos.length,
                  })}
            </div>
            {reposError ? (
              <Notification
                type="error"
                content={t('git_sync_repositories_failed', 'Could not load repositories. Try again.')}
                action={
                  <OLButton
                    size="sm"
                    variant="secondary"
                    onClick={() => loadRepos(1, debouncedSearch)}
                  >
                    {t('try_again', 'Try again')}
                  </OLButton>
                }
              />
            ) : repos.length === 0 && !reposLoading ? (
              <p className="text-center">
                {t('git_sync_no_repositories', 'No repositories found.')}
              </p>
            ) : repos.length > 0 ? (
              <OLTable bordered striped hover aria-label={provider.label}>
                <tbody>
                  {repos.map(repo => {
                    const fullName = `${repo.owner.login}/${repo.name}`
                    return (
                      <tr key={fullName}>
                        <td className="align-middle">
                          <span translate="no">{repo.name}</span>
                          {repo.empty ? t('github_repo_empty', ' (empty)') : ''}
                          <div className="small" translate="no">
                            {fullName}
                          </div>
                        </td>
                        <td className="text-end align-middle">
                          <OLButton
                            variant="primary"
                            size="sm"
                            disabled={repo.empty}
                            aria-label={`${t('import', 'Import')} ${fullName}`}
                            onClick={() => selectRepo(repo)}
                          >
                            {t('import', 'Import')}
                          </OLButton>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </OLTable>
            ) : null}
            {reposLoading ? (
              <div className="text-center">
                <OLSpinner size="sm" className="me-2" />
                {t('loading', 'Loading')}
              </div>
            ) : reposHasMore && !reposError ? (
              <div className="text-center">
                <OLButton
                  size="sm"
                  variant="secondary"
                  onClick={() => loadRepos(nextReposPage, debouncedSearch)}
                >
                  {t('git_sync_load_more', 'Load more')}
                </OLButton>
              </div>
            ) : null}
          </>
        ) : null}
        {!needsReconnect && selected ? (
          <>
            <p>
              <strong translate="no">
                {selected.owner.login}/{selected.name}
              </strong>
              {selected.empty ? t('github_repo_empty', ' (empty)') : ''}
            </p>
            {branchesError ? (
              <Notification
                type="error"
                content={t('git_sync_branches_failed', 'Could not load branches. Try again.')}
              />
            ) : (
              <OLFormGroup controlId={`${provider.id}-import-branch`}>
                <OLFormLabel>{t('git_sync_branch', 'Branch')}</OLFormLabel>
                <OLFormSelect
                  value={branch}
                  disabled={branches.length === 0 || working}
                  onChange={e => setBranch(e.target.value)}
                >
                  {branches.map(name => (
                    <option key={name} value={name}>
                      {name}
                    </option>
                  ))}
                </OLFormSelect>
                {branchesHasMore ? (
                  <OLButton
                    size="sm"
                    variant="secondary"
                    className="mt-2"
                    onClick={loadMoreBranches}
                  >
                    {t('git_sync_load_more', 'Load more')}
                  </OLButton>
                ) : null}
              </OLFormGroup>
            )}
            <OLFormGroup controlId={`${provider.id}-import-project-name`}>
              <OLFormLabel>{t('project_name', 'Project name')}</OLFormLabel>
              <OLFormControl
                type="text"
                value={projectName}
                disabled={working}
                onChange={e => setProjectName(e.target.value)}
                placeholder={selected.name}
              />
            </OLFormGroup>
          </>
        ) : null}
        {errorText ? <Notification type="error" content={errorText} /> : null}
      </OLModalBody>
      <OLModalFooter>
        {selected && !needsReconnect ? (
          <div className="me-auto">
            <OLButton
              variant="secondary"
              disabled={working}
              onClick={() => {
                setSelected(null)
                setError(null)
              }}
            >
              {t('back', 'Back')}
            </OLButton>
          </div>
        ) : null}
        <OLButton variant="secondary" disabled={working} onClick={onHide}>
          {t('cancel', 'Cancel')}
        </OLButton>
        {selected && !needsReconnect ? (
          <OLButton
            variant="primary"
            disabled={selected.empty || !branch || working}
            isLoading={working}
            loadingLabel={t('importing', 'Importing')}
            onClick={handleImport}
          >
            {t('import', 'Import')}
          </OLButton>
        ) : null}
      </OLModalFooter>
    </OLModal>
  )
}
