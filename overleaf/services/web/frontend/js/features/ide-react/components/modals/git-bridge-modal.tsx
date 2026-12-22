import { useState, useCallback, useEffect } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import Notification from '@/shared/components/notification'
import OLButton from '@/shared/components/ol/ol-button'
import { CopyToClipboard } from '@/shared/components/copy-to-clipboard'
import IntegrationModal from '@/features/integrations-panel/integration-modal'
import GitLogoOrange from '@/shared/svgs/git-logo-orange'
import { useProjectContext } from '@/shared/context/project-context'
import { useRailContext } from '@/features/ide-react/context/rail-context'
import getMeta from '@/utils/meta'
import { useActionNotice } from '@/shared/hooks/use-auto-dismiss'

type GitBridgeModalProps = {
  show: boolean
  onHide?: () => void
}

function getGenerateErrorMessage(t: TFunction, status?: number) {
  if (status === 409) {
    return t(
      'token_limit_reached',
      'You’ve reached the token limit. To generate a new authentication token, please delete an existing one.'
    )
  }
  if (status === 429) {
    return t(
      'too_many_requests',
      'Too many requests were received in a short space of time. Please wait for a few moments and try again.'
    )
  }
  return t('generic_something_went_wrong', 'Sorry, something went wrong')
}

export default function GitBridgeModal({ show, onHide }: GitBridgeModalProps) {
  const { t } = useTranslation()
  const { project } = useProjectContext()
  const { setActiveModal } = useRailContext()
  const [token, setToken] = useState<string | null>(null)
  const [hasExistingTokens, setHasExistingTokens] = useState<boolean>(false)
  const [loading, setLoading] = useState<boolean>(false)
  const [generateError, setGenerateError] = useActionNotice()

  const gitLocked = getMeta('ol-gitBridgeAccess') === false
  // Turned off by a site admin
  const adminOff = getMeta('ol-gitBridgeTurnedOffByAdmin') === true

  const handleClose = useCallback(() => {
    if (token) {
      setHasExistingTokens(true)
      setToken(null)
    }
    if (onHide) {
      onHide()
    } else {
      setActiveModal(null)
    }
  }, [onHide, setActiveModal, token])

  const projectId = project?._id || ''
  const origin = typeof window !== 'undefined' ? window.location.origin : ''
  const gitUrl = `${origin.replace(/^(https?:\/\/)/, '$1git@')}/git/${projectId}`
  const cloneCommand = `git clone ${gitUrl}`

  // Check if user has existing tokens and clear ephemeral state when modal opens
  useEffect(() => {
    setGenerateError(null)
    if (!show) {
      setToken(null)
      return
    }
    fetch('/user/personal-access-tokens')
      .then(res => (res.ok ? res.json() : []))
      .then(tokens => {
        if (Array.isArray(tokens) && tokens.length > 0) {
          setHasExistingTokens(true)
        } else {
          setHasExistingTokens(false)
        }
      })
      .catch(() => {})
  }, [show, setGenerateError])

  const handleGenerateToken = useCallback(async () => {
    if (gitLocked) return
    setLoading(true)
    setGenerateError(null)
    try {
      const csrfToken =
        (typeof window !== 'undefined' && (window as any).csrfToken) ||
        getMeta('ol-csrfToken') ||
        ''
      const res = await fetch('/user/personal-access-tokens', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Csrf-Token': csrfToken,
        },
        body: JSON.stringify({
          name: t(
            'git_token_default_name',
            'Token for project __projectName__',
            { projectName: project?.name || '' }
          ),
        }),
      })
      if (res.ok) {
        const data = await res.json()
        setToken(data.token)
      } else {
        setGenerateError(getGenerateErrorMessage(t, res.status))
      }
    } catch {
      setGenerateError(getGenerateErrorMessage(t))
    } finally {
      setLoading(false)
    }
  }, [gitLocked, project?.name, t, setGenerateError])

  return (
    <IntegrationModal
      id="git-bridge"
      show={show}
      onHide={handleClose}
      icon={<GitLogoOrange size={24} />}
      title={t('clone_with_git', 'Clone with Git')}
      actions={
        <>
          {!token && !hasExistingTokens && (
            <OLButton
              variant="primary"
              onClick={handleGenerateToken}
              disabled={gitLocked || loading}
              isLoading={loading}
              loadingLabel={t('generating', 'Generating...')}
              aria-label={t('generate_token', 'Generate token')}
            >
              {t('generate_token', 'Generate token')}
            </OLButton>
          )}
          {!token && hasExistingTokens && (
            <OLButton
              variant="primary"
              href="/user/settings#project-sync"
              target="_blank"
              rel="noopener noreferrer"
              trailingIcon="open_in_new"
              aria-label={t('go_to_settings', 'Go to settings')}
            >
              {t('go_to_settings', 'Go to settings')}
            </OLButton>
          )}
        </>
      }
    >
      <p className="integration-modal-description">
        {t(
          'git_bridge_description',
          'You can work on this project locally using Git.'
        )}
      </p>

      <div className="git-bridge-copy">
        <code
          aria-label={t(
            'git_clone_project_command',
            'Git clone project command'
          )}
        >
          {cloneCommand}
        </code>
        <CopyToClipboard
          content={cloneCommand}
          tooltipId="git-bridge-clone-command-copy"
          kind="text"
        />
      </div>

      <div className="integration-modal-section">
        <h3 className="integration-modal-section-title">
          {t('credentials', 'Credentials')}
        </h3>
        <p className="integration-modal-description">
          {t(
            'git_credentials_instructions',
            'Username is git, password is a Git Personal Access Token'
          )}
        </p>
        <ul className="mb-3">
          <li>
            <strong>{t('username', 'Username')}:</strong> <code>git</code>
          </li>
          <li>
            <strong>{t('password', 'Password')}:</strong>{' '}
            {t('git_token_credential_explanation', 'Git Personal Access Token')}
          </li>
        </ul>
      </div>

      {adminOff && (
        <Notification
          type="info"
          content={t(
            'git_integration_unavailable_for_account',
            'Git integration is not available for this account.'
          )}
        />
      )}

      {generateError && (
        <Notification type="error" className="mt-3" content={generateError} />
      )}

      {token && (
        <div className="git-bridge-optional-tokens">
          <h3 className="git-bridge-optional-tokens-header">
            {t('git_auth_token_heading', 'Git authentication token')}
          </h3>
          <p className="integration-modal-description">
            {t(
              'git_token_info_subtitle',
              'This is your Git authentication token. You should enter this when prompted for a password.'
            )}
          </p>
          <div className="git-bridge-copy">
            <code aria-label={t('git_auth_token', 'Git authentication token')}>
              {token}
            </code>
            <CopyToClipboard
              content={token}
              tooltipId="git-bridge-token-copy"
              kind="text"
            />
          </div>
          <p className="integration-modal-description mt-2 mb-0">
            <strong>
              {t(
                'git_token_created_warning_bold',
                'You will only see this authentication token once so please copy it and keep it safe.'
              )}
            </strong>{' '}
            {t(
              'git_token_instructions_prefix',
              'For full instructions on using authentication tokens, visit our'
            )}{' '}
            <a
              href="https://www.overleaf.com/learn/how-to/Git_integration"
              target="_blank"
              rel="noopener noreferrer"
            >
              {t('help_page', 'help page')}
            </a>
            .
          </p>
        </div>
      )}

      {!token && hasExistingTokens && (
        <p className="integration-modal-description">
          {t(
            'git_token_already_exists',
            'You have generated a token. If you need a new one, you can generate a new one in Account settings.'
          )}
        </p>
      )}
    </IntegrationModal>
  )
}
