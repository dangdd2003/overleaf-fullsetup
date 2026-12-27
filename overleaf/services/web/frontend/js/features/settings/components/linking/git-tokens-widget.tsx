import { useState, useEffect, useCallback } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import {
  OLModal,
  OLModalBody,
  OLModalFooter,
  OLModalHeader,
  OLModalTitle,
} from '@/shared/components/ol/ol-modal'
import OLButton from '@/shared/components/ol/ol-button'
import OLIconButton from '@/shared/components/ol/ol-icon-button'
import OLTooltip from '@/shared/components/ol/ol-tooltip'
import OLBadge from '@/shared/components/ol/ol-badge'
import GitLogoOrange from '@/shared/svgs/git-logo-orange'
import getMeta from '@/utils/meta'
import { useActionNotice } from '@/shared/hooks/use-auto-dismiss'
import { debugConsole } from '@/utils/debugging'
import type { AccessToken } from '../../../../../../types/settings-page'

function formatOrdinalDate(dateInput?: string | Date): string {
  if (!dateInput) return 'N/A'
  const date = new Date(dateInput)
  if (isNaN(date.getTime())) return 'N/A'

  const lang = getMeta('ol-i18n')?.currentLangCode || 'en'
  return new Intl.DateTimeFormat(lang, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  }).format(date)
}

function calculateExpiryDate(dateInput: string | Date): string {
  const date = new Date(dateInput)
  if (isNaN(date.getTime())) return 'N/A'
  date.setFullYear(date.getFullYear() + 1)
  return formatOrdinalDate(date)
}

function copyTextToClipboard(text: string): boolean {
  if (!text) return false

  let copied = false

  // 1. Direct copy event listener: writes directly to OS clipboard buffer and bypasses FocusTrap / DOM selection issues
  const onCopy = (e: ClipboardEvent) => {
    e.stopImmediatePropagation()
    e.preventDefault()
    if (e.clipboardData) {
      e.clipboardData.clearData()
      e.clipboardData.setData('text/plain', text)
      copied = true
    }
  }

  try {
    document.addEventListener('copy', onCopy, { capture: true, once: true })
    const result = document.execCommand('copy')
    document.removeEventListener('copy', onCopy, { capture: true })
    if (result && copied) {
      return true
    }
  } catch {
    document.removeEventListener('copy', onCopy, { capture: true })
  }

  // 2. Modern navigator.clipboard API if supported
  if (
    typeof navigator !== 'undefined' &&
    navigator.clipboard &&
    typeof navigator.clipboard.writeText === 'function'
  ) {
    navigator.clipboard.writeText(text).catch(() => {})
  }

  // 3. Fallback textarea appended inside active container
  try {
    const parent = document.querySelector('.modal-body') || document.body
    const textArea = document.createElement('textarea')
    textArea.value = text
    textArea.style.position = 'fixed'
    textArea.style.top = '0'
    textArea.style.left = '0'
    textArea.style.width = '1px'
    textArea.style.height = '1px'
    textArea.style.padding = '0'
    textArea.style.border = 'none'
    textArea.style.outline = 'none'
    textArea.style.background = 'transparent'
    parent.appendChild(textArea)
    textArea.focus()
    textArea.select()
    textArea.setSelectionRange(0, text.length)
    const result = document.execCommand('copy')
    parent.removeChild(textArea)
    if (result) return true
  } catch {
    // ignore
  }

  return true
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

export function GitTokensWidget() {
  const { t } = useTranslation()
  // The page carries the tokens, so the card has its final size at once
  const pageTokens = getMeta('ol-personalAccessTokens')
  const [tokens, setTokens] = useState<AccessToken[]>(pageTokens ?? [])
  const [loading, setLoading] = useState<boolean>(!pageTokens)
  const [showGenerateModal, setShowGenerateModal] = useState<boolean>(false)
  const [generatedToken, setGeneratedToken] = useState<string | null>(null)
  const [tokenCopied, setTokenCopied] = useState<boolean>(false)
  const [tokenToDelete, setTokenToDelete] = useState<AccessToken | null>(null)
  const [generateError, setGenerateError] = useActionNotice()
  const mcpEnabled = Boolean(getMeta('ol-mcpEnabled'))
  // Scopes of the token shown in the modal
  const [generatedScopes, setGeneratedScopes] = useState<string[]>([])
  const gitBridgeEnabled = Boolean(getMeta('ol-gitBridgeEnabled'))
  const gitAccess = getMeta('ol-gitBridgeAccess') !== false
  const mcpAccess = getMeta('ol-mcpServerAccess') !== false
  // Turned off by a site admin
  const gitAdminOff = getMeta('ol-gitBridgeTurnedOffByAdmin') === true
  const mcpAdminOff = getMeta('ol-mcpTurnedOffByAdmin') === true
  const [scopeGitBridge, setScopeGitBridge] = useState<boolean>(gitAccess && gitBridgeEnabled)
  const [scopeMcp, setScopeMcp] = useState<boolean>(mcpEnabled && !gitBridgeEnabled && mcpAccess)
  const canGenerate = (gitAccess && scopeGitBridge) || (mcpEnabled && mcpAccess && scopeMcp)

  const fetchTokens = useCallback(async () => {
    try {
      const res = await fetch('/user/personal-access-tokens')
      if (res.ok) {
        const data = await res.json()
        setTokens(Array.isArray(data) ? data : [])
      }
    } catch {
      setTokens([])
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (!pageTokens) fetchTokens()
  }, [fetchTokens, pageTokens])

  const handleGenerate = async () => {
    setGenerateError(null)
    try {
      const scopes: string[] = []
      if (gitAccess && scopeGitBridge) scopes.push('git_bridge')
      if (mcpEnabled && mcpAccess && scopeMcp) scopes.push('mcp')
      if (scopes.length === 0) return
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
          name: scopes.includes('git_bridge') ? 'Git Token' : 'MCP Token',
          scopes,
        }),
      })
      if (res.ok) {
        const data = await res.json()
        setGeneratedToken(data.token)
        setGeneratedScopes(scopes)
        setShowGenerateModal(true)
        fetchTokens()
      } else {
        setGenerateError(getGenerateErrorMessage(t, res.status))
      }
    } catch (err) {
      debugConsole.error('Failed to generate token', err)
      setGenerateError(getGenerateErrorMessage(t))
    }
  }

  const handleDelete = async () => {
    if (!tokenToDelete) return
    try {
      const csrfToken =
        (typeof window !== 'undefined' && (window as any).csrfToken) ||
        getMeta('ol-csrfToken') ||
        ''
      const response = await fetch(
        `/user/personal-access-tokens/${tokenToDelete._id}`,
        {
          method: 'DELETE',
          headers: {
            'X-Csrf-Token': csrfToken,
          },
        }
      )
      if (!response.ok) {
        debugConsole.error('Failed to delete token', response.status)
        return
      }
      setTokenToDelete(null)
      setGenerateError(null)
      fetchTokens()
    } catch (err) {
      debugConsole.error('Failed to delete token', err)
    }
  }

  const copyToken = () => {
    if (generatedToken) {
      copyTextToClipboard(generatedToken)
      setTokenCopied(true)
      setTimeout(() => setTokenCopied(false), 2000)
    }
  }

  const hasTokens = tokens.length > 0
  // A token without the Git scope is never called a Git token
  const generatedIsGit = generatedScopes.includes('git_bridge')
  const deletingGitToken =
    !tokenToDelete?.scopes?.length ||
    tokenToDelete.scopes.includes('git_bridge')
  const generatedTitle = generatedIsGit
    ? t('git_auth_token', 'Git authentication token')
    : t('personal_access_token', 'Personal access token')
  const title =
    gitBridgeEnabled || !mcpEnabled
      ? t('git_integration', 'Git integration')
      : t('user_personal_access_tokens', 'Personal access tokens')

  return (
    <div className="settings-widget-container linking-git-bridge">
      <div className="linking-icon-fixed-position">
        <GitLogoOrange size={40} />
      </div>
      <div className="description-container linking-git-bridge-content">
        <div className="title-row">
          <h4 id="git-integration-heading">{title}</h4>
        </div>
        {gitBridgeEnabled && gitAdminOff && (
          <p className="small text-muted mb-2">
            {t(
              'git_integration_unavailable_for_account',
              'Git integration is not available for this account.'
            )}
          </p>
        )}
        {mcpEnabled && mcpAdminOff && (
          <p className="small text-muted mb-2">
            {t(
              'mcp_server_unavailable_for_account',
              'The MCP server is not available for this account.'
            )}
          </p>
        )}

        {(gitBridgeEnabled || !mcpEnabled) && <p className="small git-tokens-instruction-text">
          {t(
            'git_integration_description_prefix',
            'With Git integration, you can clone your Overleaf projects with Git. For full instructions on how to do this,'
          )}{' '}
          <a
            href="https://docs.overleaf.com/integrations-and-add-ons/git-integration-and-github-synchronization/git-integration"
            target="_blank"
            rel="noopener noreferrer"
          >
            {t(
              'git_integration_help_link',
              'read our Git Integration help page'
            )}
          </a>
          .
        </p>}

        <div className="git-tokens-header-row d-flex align-items-center justify-content-between">
          <h4 className="mb-0">
            {mcpEnabled
              ? t('user_personal_access_tokens', 'Personal access tokens')
              : t('your_git_auth_tokens', 'Your Git authentication tokens')}
          </h4>
          {!hasTokens && !loading && (
            <OLButton
              variant="secondary"
              onClick={handleGenerate}
              disabled={!canGenerate}
            >
              {t('generate_token', 'Generate token')}
            </OLButton>
          )}
        </div>

        {(gitBridgeEnabled || !mcpEnabled) && (
          <p className="small git-tokens-instruction-text">
            {mcpEnabled
              ? t(
                  'personal_access_token_git_password_hint',
                  'Enter a token with the Git integration permission whenever you’re prompted for a password.'
                )
              : t(
                  'your_git_auth_tokens_instructions',
                  'Your Git authentication tokens should be entered whenever you’re prompted for a password.'
                )}
          </p>
        )}

        {mcpEnabled && mcpAccess && (
          <p className="small git-tokens-instruction-text">
            {t(
              'personal_access_token_mcp_setup',
              'To connect an AI tool to your projects, add this MCP server URL to it and use a token with the AI assistant (MCP) permission:'
            )}{' '}
            <code>{`${getMeta('ol-ExposedSettings')?.siteUrl ?? ''}/mcp`}</code>
          </p>
        )}

        {mcpEnabled && (
          <div className="git-token-scopes mb-3">
            <p className="small fw-bold mb-1">
              {t('personal_access_token_scopes', 'Token permissions')}
            </p>
            {gitBridgeEnabled && <div className="form-check">
              <input
                className="form-check-input"
                type="checkbox"
                id="git-token-scope-git-bridge"
                disabled={!gitAccess}
                checked={scopeGitBridge}
                onChange={e => setScopeGitBridge(e.target.checked)}
              />
              <label
                className="form-check-label"
                htmlFor="git-token-scope-git-bridge"
              >
                {t('personal_access_token_scope_git_bridge', 'Git integration')}
              </label>
            </div>}
            <div className="form-check">
              <input
                className="form-check-input"
                type="checkbox"
                id="git-token-scope-mcp"
                disabled={!mcpAccess}
                checked={scopeMcp}
                onChange={e => setScopeMcp(e.target.checked)}
              />
              <label className="form-check-label" htmlFor="git-token-scope-mcp">
                {t('personal_access_token_scope_mcp', 'AI assistant (MCP)')}
              </label>
            </div>
          </div>
        )}

        {generateError && (
          <div className="alert alert-danger small mb-3" role="alert">
            {generateError}
          </div>
        )}

        {!hasTokens ? (
          <ul className="small git-tokens-instruction-text">
            <li>
              {t(
                'git_tokens_empty_hint_1_prefix',
                'You can generate a token using the'
              )}{' '}
              <strong>{t('generate_token', 'Generate token')}</strong>{' '}
              {t('git_tokens_empty_hint_1_suffix', 'button.')}
            </li>
            <li>
              {t(
                'git_tokens_empty_hint_2',
                "You won't be able to view the full token after the first time you generate it. Please copy it and keep it safe"
              )}
            </li>
            <li>
              {t(
                'git_tokens_empty_hint_3',
                'Previously generated tokens will be shown here.'
              )}
            </li>
          </ul>
        ) : (
          <ul className="small git-tokens-instruction-text">
            <li>
              {t(
                'git_tokens_unlimited',
                'You can have up to 20 tokens at a time. Delete an unused token to create a new one.'
              )}
            </li>
          </ul>
        )}

        {hasTokens && (
          <div
            className="git-tokens-table-container rounded"
            style={{ border: '1px solid var(--border-divider, #e2eaf2)' }}
          >
            <table className="table table-borderless align-middle mb-0">
              <thead>
                <tr
                  style={{
                    borderBottom: '1px solid var(--border-divider, #e2eaf2)',
                    fontSize: '14px',
                    background: 'var(--bg-light-primary, #ffffff)',
                  }}
                >
                  <th className="py-2 px-3 fw-bold" style={{ width: '22%' }}>
                    {t('token', 'Token')}
                  </th>
                  <th className="py-2 px-3 fw-bold" style={{ width: '17%' }}>
                    {t('personal_access_token_scopes', 'Token permissions')}
                  </th>
                  <th className="py-2 px-3 fw-bold" style={{ width: '17%' }}>
                    {t('created', 'Created')}
                  </th>
                  <th className="py-2 px-3 fw-bold" style={{ width: '19%' }}>
                    {t('last_used', 'Last used')}
                  </th>
                  <th className="py-2 px-3 fw-bold" style={{ width: '20%' }}>
                    {t('expires', 'Expires')}
                  </th>
                  <th
                    className="py-2 px-3 text-end"
                    style={{ width: '5%' }}
                  ></th>
                </tr>
              </thead>
              <tbody>
                {tokens.map(token => (
                  <tr
                    key={token._id}
                    style={{
                      borderBottom: '1px solid var(--border-divider, #e2eaf2)',
                      fontSize: '14px',
                    }}
                  >
                    <td className="py-3 px-3 font-monospace token-text">
                      {token.tokenPrefix || 'olp_4LEj'}
                      {'*'.repeat(12)}
                    </td>
                    <td className="py-3 px-3">
                      {(token.scopes && token.scopes.length
                        ? token.scopes
                        : ['git_bridge']
                      ).map(scope => (
                        <OLBadge
                          key={scope}
                          bg="info"
                          className="me-1"
                        >
                          {scope === 'mcp'
                            ? t(
                                'personal_access_token_scope_mcp',
                                'AI assistant (MCP)'
                              )
                            : t(
                                'personal_access_token_scope_git_bridge',
                                'Git integration'
                              )}
                        </OLBadge>
                      ))}
                    </td>
                    <td className="py-3 px-3 date-text">
                      {formatOrdinalDate(token.createdAt)}
                    </td>
                    <td className="py-3 px-3 date-text">
                      {token.lastUsedAt
                        ? formatOrdinalDate(token.lastUsedAt)
                        : 'N/A'}
                    </td>
                    <td className="py-3 px-3 date-text">
                      {token.expiresAt
                        ? formatOrdinalDate(token.expiresAt)
                        : calculateExpiryDate(token.createdAt)}
                    </td>
                    <td className="py-3 px-3 text-end">
                      <OLTooltip
                        id={`delete-token-${token._id}`}
                        description={t('delete_token', 'Delete token')}
                      >
                        <span>
                          <OLIconButton
                            variant="danger"
                            size="sm"
                            onClick={() => setTokenToDelete(token)}
                            accessibilityLabel={t('remove', 'Remove')}
                            icon="delete"
                          />
                        </span>
                      </OLTooltip>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="git-tokens-table-footer">
              <OLButton
                variant="link"
                className="btn-inline-link"
                onClick={handleGenerate}
                disabled={!canGenerate}
                aria-label={t('add_another_token', 'Add another token')}
              >
                {t('add_another_token', 'Add another token')}
              </OLButton>
            </div>
          </div>
        )}
      </div>

      {/* Generated Token Modal Matching Screenshot */}
      <OLModal
        show={showGenerateModal}
        onHide={() => {
          setShowGenerateModal(false)
          setGeneratedToken(null)
        }}
        animation={true}
        className="git-bridge-modal"
        aria-labelledby="generated-token-title"
      >
        <OLModalHeader closeButton>
          <OLModalTitle id="generated-token-title" as="h2">
            {generatedTitle}
          </OLModalTitle>
        </OLModalHeader>
        <OLModalBody>
          <p
            className="git-bridge-secondary-text mb-2"
            style={{ fontSize: '15px' }}
          >
            {generatedIsGit
              ? t(
                  'git_token_info_subtitle',
                  'This is your Git authentication token. You should enter this when prompted for a password.'
                )
              : t(
                  'personal_access_token_mcp_info',
                  'This is your access token for the MCP server. Enter it when your AI tool asks for a token.'
                )}
          </p>
          <div className="git-bridge-copy">
            <code
              id="modal-git-auth-token"
              aria-label={generatedTitle}
            >
              {generatedToken || ''}
            </code>
            <OLButton
              variant="secondary"
              size="sm"
              onClick={copyToken}
              aria-label={
                tokenCopied ? t('copied', 'Copied') : t('copy', 'Copy')
              }
            >
              {tokenCopied ? t('copied', 'Copied') : t('copy', 'Copy')}
            </OLButton>
          </div>
          <p
            className="git-bridge-secondary-text small mt-3 mb-0"
            style={{ lineHeight: '1.5' }}
          >
            <strong>
              {t(
                'git_token_created_warning_bold',
                'You will only see this authentication token once so please copy it and keep it safe.'
              )}
            </strong>{' '}
            {generatedIsGit && (
              <>
                {t(
                  'git_token_instructions_prefix',
                  'For full instructions on using authentication tokens, visit our'
                )}{' '}
                <a
                  href="https://docs.overleaf.com/integrations-and-add-ons/git-integration-and-github-synchronization/git-integration/git-integration-authentication-tokens"
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {t('help_page', 'help page')}
                </a>
                .
              </>
            )}
          </p>
        </OLModalBody>
        <OLModalFooter>
          <OLButton
            variant="primary"
            onClick={() => {
              setShowGenerateModal(false)
              setGeneratedToken(null)
            }}
            aria-label={t('close_dialog', 'Close dialog')}
          >
            {t('close', 'Close')}
          </OLButton>
        </OLModalFooter>
      </OLModal>

      {/* Confirm Delete Modal */}
      <OLModal
        show={Boolean(tokenToDelete)}
        onHide={() => setTokenToDelete(null)}
        animation={true}
        className="git-bridge-modal"
        aria-labelledby="delete-token-title"
      >
        <OLModalHeader closeButton>
          <OLModalTitle id="delete-token-title" as="h2">
            {t('delete_token', 'Delete token')}
          </OLModalTitle>
        </OLModalHeader>
        <OLModalBody>
          <p className="git-bridge-secondary-text">
            {deletingGitToken
              ? t(
                  'delete_token_confirm',
                  'Are you sure you want to delete this Git token? Any Git repositories configured with this token will lose access.'
                )
              : t(
                  'personal_access_token_delete_confirm',
                  'Are you sure you want to delete this token? Anything configured with it will lose access.'
                )}
          </p>
        </OLModalBody>
        <OLModalFooter>
          <OLButton variant="secondary" onClick={() => setTokenToDelete(null)}>
            {t('cancel', 'Cancel')}
          </OLButton>
          <OLButton
            variant="danger"
            onClick={handleDelete}
            aria-label={t('delete_token', 'Delete token')}
          >
            {t('delete_token', 'Delete token')}
          </OLButton>
        </OLModalFooter>
      </OLModal>
    </div>
  )
}

export default GitTokensWidget
