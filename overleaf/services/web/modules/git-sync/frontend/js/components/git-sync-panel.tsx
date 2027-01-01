import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import Notification from '@/shared/components/notification'
import OLButton from '@/shared/components/ol/ol-button'
import IntegrationCard from '@/features/integrations-panel/integration-card'
import IntegrationModal, {
  AccountSettingsButton,
} from '@/features/integrations-panel/integration-modal'
import { getSyncAccess } from '@/features/integrations-panel/sync-access'
import { useActionNotice } from '@/shared/hooks/use-auto-dismiss'
import { useEditorContext } from '@/shared/context/editor-context'
import getMeta from '@/utils/meta'
import CloudSyncStatus from '@modules/file-sync/frontend/js/components/cloud-sync-status'
import type {
  GitAccountStatus,
  GitProjectStatus,
  GitProviderUi,
  GitSyncResult,
} from '../types/git-sync-types'
import {
  describeGitSyncError,
  GitSyncRequestError,
  gitSyncRequest,
  isReconnectError,
} from '../utils/git-sync-request'
import GitSyncWarnings from './git-sync-warnings'

type Props = { provider: GitProviderUi }

// Slot registrations resolve at build time, so the flag is checked at render.
// Returning null before the inner component mounts stops the status requests
// when the feature is off, for the site or for this user.
export default function GitSyncPanel({ provider }: Props) {
  if (
    !provider.enabled() ||
    getSyncAccess(`${provider.id}Sync`).turnedOff
  ) {
    return null
  }
  return <GitSyncPanelInner provider={provider} />
}

function GitSyncPanelInner({ provider }: Props) {
  const { t } = useTranslation()
  const projectId = getMeta('ol-project_id')
  const { isProjectOwner } = useEditorContext()
  const base = `/project/${projectId}/${provider.id}`

  const [show, setShow] = useState(false)
  const [loadedStatus, setStatus] = useState<GitProjectStatus | null>(null)
  const loading = !loadedStatus
  const status: GitProjectStatus = loadedStatus ?? { linked: false }
  const [account, setAccount] = useState<GitAccountStatus | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const [notice, setNotice] = useState('')
  const [lastResult, setLastResult] = useState<GitSyncResult | null>(null)
  const [actionError, setActionError] = useActionNotice()
  const [commitMessage, setCommitMessage] = useState('')
  const [confirmUnlink, setConfirmUnlink] = useState(false)
  const [createName, setCreateName] = useState('')
  const [createOwner, setCreateOwner] = useState('')
  const [createPrivate, setCreatePrivate] = useState(true)
  const [owners, setOwners] = useState<string[]>([])

  const refresh = useCallback(() => {
    if (!projectId) return
    Promise.all([
      gitSyncRequest<GitProjectStatus>(`${base}/status`).catch(() => ({
        linked: false,
      })),
      gitSyncRequest<GitAccountStatus>(`/auth/${provider.id}/status`).catch(
        () => ({ linked: false })
      ),
    ]).then(([project, accountStatus]) => {
      setStatus(project)
      setAccount(accountStatus)
    })
  }, [base, projectId, provider.id])

  useEffect(() => {
    refresh()
  }, [refresh])

  const isOwner = Boolean(isProjectOwner)
  const accountLinked = Boolean(account?.linked)
  const projectLinked = Boolean(status.linked && status.repo)
  const showCreate = show && isOwner && accountLinked && !projectLinked

  // Owners for the create form come from the account, loaded once the form shows.
  useEffect(() => {
    if (!showCreate || owners.length > 0) return
    gitSyncRequest<{ orgs: { login: string }[]; username: string }>(
      `/auth/${provider.id}/orgs`
    )
      .then(data => {
        // GitLab and Gitea also list the user's own namespace among the orgs
        const logins = [
          ...new Set([data.username, ...data.orgs.map(org => org.login)]),
        ]
        setOwners(logins)
        setCreateOwner(logins[0] ?? '')
      })
      .catch(() => setOwners([]))
  }, [showCreate, owners.length, provider.id])

  const run = useCallback(
    async (path: string, body?: Record<string, unknown>) => {
      setBusy(true)
      setError(null)
      setNotice('')
      setLastResult(null)
      setActionError(null)
      try {
        return await gitSyncRequest<any>(`${base}/${path}`, {
          method: 'POST',
          body,
        })
      } catch (err) {
        setError(err)
        setActionError(describeGitSyncError(err, t, provider))
        return null
      } finally {
        setBusy(false)
        refresh()
      }
    },
    [base, provider, refresh, setActionError, t]
  )

  const open = useCallback(() => {
    setShow(true)
    refresh()
  }, [refresh])

  const close = useCallback(() => {
    setShow(false)
    setConfirmUnlink(false)
    setNotice('')
    setLastResult(null)
    setActionError(null)
  }, [setActionError])

  // Turned off after the page loaded
  if (account?.turnedOff) return null

  const reconnect =
    status.reconnectRequired ||
    account?.reconnectRequired ||
    isReconnectError(error)

  const showResult = (result: GitSyncResult, done: string) => {
    if (result.code === 'conflict') {
      setActionError(
        t(
          'git_sync_conflict_pushed',
          'Changes conflict. They were pushed to __branch__ for a manual merge.',
          { branch: result.branchName }
        )
      )
    } else if (result.code === 'notMerged') {
      setActionError(
        t(
          'git_sync_not_merged',
          '__branch__ is not merged into __target__ yet. Merge it in __provider__, then continue.',
          {
            branch: result.branchName,
            target: status.branch,
            provider: provider.label,
          }
        )
      )
    } else {
      setNotice(done)
      setLastResult(result)
    }
  }

  const reconnectButton = reconnect ? (
    <ReconnectButton provider={provider} ownServer={Boolean(account?.serverUrl || account?.oauthUnavailable)} />
  ) : null

  // Stays until a sync succeeds, also when it failed in another session
  const lastError =
    status.syncState === 'error' && status.lastError && !actionError
      ? describeGitSyncError(
          new GitSyncRequestError(
            status.lastError.message ?? '',
            status.lastError.code,
            0,
            status.lastError.retryAt
          ),
          t,
          provider
        )
      : null

  const messages = (
    <>
      {actionError && <Notification type="error" content={actionError} />}
      {lastError ? (
        <Notification
          type="error"
          content={t(
            'git_sync_last_error',
            'The last sync failed: __message__',
            { message: lastError }
          )}
        />
      ) : null}
      {notice ? <Notification type="success" content={notice} /> : null}
      {lastResult?.historyRewritten ? (
        <Notification
          type="info"
          content={t(
            'git_sync_history_rewritten',
            'The history of __branch__ was rewritten in __provider__. Your changes were merged onto the new version.',
            { branch: status.branch, provider: provider.label }
          )}
        />
      ) : null}
      <GitSyncWarnings warnings={lastResult?.warnings} />
    </>
  )

  const createFormId = `${provider.id}-create-repo-form`
  const syncFormId = `${provider.id}-sync-form`

  let body
  let actions
  let secondaryAction
  let footer

  if (confirmUnlink) {
    body = (
      <p>
        {t(
          'git_sync_unlink_project_warning',
          'This project will stop syncing with the repository. Your files and the repository stay as they are.'
        )}
      </p>
    )
    footer = (
      <>
        <OLButton variant="secondary" onClick={() => setConfirmUnlink(false)}>
          {t('cancel', 'Cancel')}
        </OLButton>
        <OLButton
          variant="danger"
          disabled={busy}
          onClick={async () => {
            if (await run('unlink')) setConfirmUnlink(false)
          }}
        >
          {t('unlink', 'Unlink')}
        </OLButton>
      </>
    )
  } else if (loading) {
    body = (
      <div aria-live="polite" className="integration-modal-status">
        <CloudSyncStatus
          state="checking"
          text={t('loading_status', 'Loading sync status...')}
        />
      </div>
    )
  } else if (!projectLinked) {
    if (!isOwner) {
      body = (
        <p className="integration-modal-description">
          {t(
            'integration_owner_only',
            'Only the project owner can set up __provider__ for this project.',
            { provider: provider.label }
          )}
        </p>
      )
    } else if (!accountLinked) {
      body = (
        <p className="integration-modal-description">
          {t(
            'git_sync_link_account_hint',
            'Link your __provider__ account to sync this project.',
            { provider: provider.label }
          )}
        </p>
      )
      actions = <AccountSettingsButton section="project-sync" />
    } else {
      body = (
        <>
          <p className="integration-modal-description">
            {t(
              'git_sync_create_repo_hint',
              'Create a repository from this project.'
            )}
          </p>
          {reconnectButton}
          {messages}
          <form
            id={createFormId}
            onSubmit={async e => {
              e.preventDefault()
              const created = await run('create-repo', {
                name: createName,
                owner: createOwner,
                isPrivate: createPrivate,
              })
              if (created) setCreateName('')
            }}
          >
            <div className="form-group mb-3">
              <label
                className="form-label"
                htmlFor={`${provider.id}-create-name`}
              >
                {t('repository_name', 'Repository name')}
              </label>
              <input
                id={`${provider.id}-create-name`}
                type="text"
                className="form-control"
                required
                value={createName}
                onChange={e => setCreateName(e.target.value)}
              />
            </div>
            <div className="form-group mb-3">
              <label
                className="form-label"
                htmlFor={`${provider.id}-create-owner`}
              >
                {t('owner', 'Owner')}
              </label>
              <select
                id={`${provider.id}-create-owner`}
                className="form-select"
                value={createOwner}
                onChange={e => setCreateOwner(e.target.value)}
              >
                {owners.map(login => (
                  <option key={login} value={login}>
                    {login}
                  </option>
                ))}
              </select>
            </div>
            <div className="form-check">
              <input
                id={`${provider.id}-create-private`}
                type="checkbox"
                className="form-check-input"
                checked={createPrivate}
                onChange={e => setCreatePrivate(e.target.checked)}
              />
              <label
                className="form-check-label"
                htmlFor={`${provider.id}-create-private`}
              >
                {t('private', 'Private')}
              </label>
            </div>
          </form>
        </>
      )
      actions = (
        <OLButton
          type="submit"
          form={createFormId}
          variant="primary"
          disabled={busy || !createName}
        >
          {t('git_sync_create_repo', 'Create repository')}
        </OLButton>
      )
    }
  } else {
    // Locks stay visible and disabled instead of hiding controls.
    const syncLocked = status.canSync === false || !isOwner
    const incoming = status.incoming ?? 0
    const inConflict = status.syncState === 'conflict'

    let description: string
    if (inConflict) {
      description = t(
        'git_sync_conflict_branch',
        'Conflict branch: __branch__',
        {
          branch: status.conflictBranch ?? '',
        }
      )
    } else if (incoming > 0) {
      description = t(
        'git_sync_incoming_commits',
        '__count__ new commits in __provider__',
        { count: incoming, provider: provider.label }
      )
    } else {
      description = t(
        'git_sync_no_new_commits',
        'No new commits in __provider__ since last merge.',
        { provider: provider.label }
      )
    }

    body = (
      <>
        <div className="integration-modal-section">
          <div className="integration-modal-section-title" translate="no">
            {status.repo!.owner}/{status.repo!.name}
            {status.branch ? ` (${status.branch})` : ''}
          </div>
          <p className="integration-modal-description" aria-live="polite">
            {description}
          </p>
          {status.outgoing && !inConflict ? (
            <p className="integration-modal-description">
              {t(
                'git_sync_outgoing_changes',
                'This project has changes that are not in __provider__ yet.',
                { provider: provider.label }
              )}
            </p>
          ) : null}
          {inConflict && status.mergeRequestUrl ? (
            <p className="integration-modal-description">
              <a href={status.mergeRequestUrl} target="_blank" rel="noreferrer">
                {provider.mergeRequestName === 'pull'
                  ? t('git_sync_open_pull_request', 'Open the pull request')
                  : t('git_sync_open_merge_request', 'Open the merge request')}
              </a>
            </p>
          ) : null}
        </div>
        {reconnectButton}
        {status.serverChanged ? (
          <Notification
            type="warning"
            content={t(
              'git_sync_server_changed',
              'This project was linked to another __provider__ server. Unlink it, then link it again.',
              { provider: provider.label }
            )}
          />
        ) : null}
        {messages}
        {inConflict ? null : (
          <form
            id={syncFormId}
            className="integration-modal-section"
            onSubmit={async e => {
              e.preventDefault()
              const result = await run('sync', { message: commitMessage })
              if (!result) return
              setCommitMessage('')
              showResult(
                result,
                t('git_sync_synced', 'Project synced with __provider__.', {
                  provider: provider.label,
                })
              )
            }}
          >
            <label
              htmlFor={`${provider.id}-commit-message`}
              className="form-label"
            >
              {t('commit_message', 'Commit message')} ({t('optional')})
            </label>
            <input
              id={`${provider.id}-commit-message`}
              type="text"
              className="form-control"
              value={commitMessage}
              disabled={syncLocked}
              onChange={e => setCommitMessage(e.target.value)}
            />
          </form>
        )}
      </>
    )
    secondaryAction = isOwner ? (
      <OLButton
        variant="danger-ghost"
        disabled={busy}
        onClick={() => setConfirmUnlink(true)}
      >
        {t('unlink', 'Unlink')}
      </OLButton>
    ) : null
    actions = inConflict ? (
      <OLButton
        key="continue"
        variant="primary"
        disabled={busy || syncLocked}
        onClick={async () => {
          const result = await run('continue-merge')
          if (!result) return
          showResult(
            result,
            result.keptBranch
              ? t(
                  'git_sync_branch_kept',
                  'Merge continued. Your earlier changes are still on __branch__.',
                  { branch: result.keptBranch }
                )
              : t('git_sync_merge_continued', 'Merge continued.')
          )
        }}
      >
        {t('git_sync_continue_merge', 'I have manually merged. Continue')}
      </OLButton>
    ) : (
      <OLButton
        key="sync"
        type="submit"
        form={syncFormId}
        variant="primary"
        disabled={busy || syncLocked}
      >
        {t('sync', 'Sync')}
      </OLButton>
    )
  }

  return (
    <>
      <IntegrationCard
        title={provider.label}
        description={t(
          'integration_sync_repository_description',
          'Sync with a __provider__ repository.',
          { provider: provider.label }
        )}
        icon={<provider.Logo size={24} />}
        showPaywallBadge={false}
        onClick={open}
      />
      <IntegrationModal
        id={`${provider.id}-sync`}
        show={show}
        onHide={close}
        icon={<provider.Logo size={24} />}
        title={provider.label}
        actions={actions}
        secondaryAction={secondaryAction}
        footer={footer}
      >
        {body}
      </IntegrationModal>
    </>
  )
}

function ReconnectButton({
  provider,
  ownServer,
}: {
  provider: GitProviderUi
  ownServer: boolean
}) {
  const { t } = useTranslation()
  // A server linked with a token is linked again in the account settings form.
  return (
    <div className="mb-3">
      <OLButton
        variant="secondary"
        href={(!ownServer && provider.linkUrl) || '/user/settings#project-sync'}
      >
        {t('git_sync_reconnect', 'Reconnect __provider__', {
          provider: provider.label,
        })}
      </OLButton>
    </div>
  )
}
