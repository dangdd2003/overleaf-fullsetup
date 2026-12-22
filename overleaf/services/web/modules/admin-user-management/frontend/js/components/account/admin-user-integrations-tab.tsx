import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import OLButton from '@/shared/components/ol/ol-button'
import OLSpinner from '@/shared/components/ol/ol-spinner'
import {
  OLModal,
  OLModalHeader,
  OLModalTitle,
  OLModalBody,
  OLModalFooter,
} from '@/shared/components/ol/ol-modal'
import { getJSON, postJSON } from '@/infrastructure/fetch-json'
import { uiLocale } from '../../utils/ui-dates'
import {
  ActionIcon,
  AdminBadge,
  AdminSection,
  AdminTable,
  EmptyRow,
  RowActions,
} from '@/shared/components/admin-panel'

type GoogleDriveLink = {
  available: boolean
  linked: boolean
  googleEmail?: string
  linkedAt?: string | Date | null
  needsReauth?: boolean
}

type Integrations = {
  gitTokens: {
    id: string
    prefix: string
    createdAt?: string | Date | null
    expiresAt?: string | Date | null
    lastUsedAt?: string | Date | null
  }[]
  linked: {
    googleDrive?: GoogleDriveLink
    [key: string]: GoogleDriveLink | boolean | null | undefined
  }
}

export interface AdminUserIntegrationsTabProps {
  userId: string
  driveEnabled: boolean
  onError: (msg: string) => void
  onSuccess: (msg: string) => void
}

const formatDate = (date: string | Date | null | undefined) =>
  date ? new Date(date).toLocaleString(uiLocale()) : null

// the other linked accounts, by the names the account page uses
const linkedLabel = (t: TFunction, key: string) => {
  switch (key) {
    case 'github':
      return t('github', 'GitHub')
    case 'gitlab':
      return t('gitlab', 'GitLab')
    case 'gitea':
      return t('gitea', 'Gitea')
    case 'dropbox':
      return t('dropbox', 'Dropbox')
    case 'nextcloud':
      return t('nextcloud', 'Nextcloud')
    case 'zotero':
      return t('zotero', 'Zotero')
    case 'mendeley':
      return t('mendeley', 'Mendeley')
    default:
      return key
  }
}

function LinkedStatus({ linked }: { linked: boolean }) {
  const { t } = useTranslation()
  return linked ? (
    <AdminBadge variant="positive">{t('admin_integrations_linked', 'Linked')}</AdminBadge>
  ) : (
    <AdminBadge>{t('admin_integrations_not_linked', 'Not linked')}</AdminBadge>
  )
}

export default function AdminUserIntegrationsTab({
  userId,
  driveEnabled,
  onError,
  onSuccess,
}: AdminUserIntegrationsTabProps) {
  const { t } = useTranslation()
  const [data, setData] = useState<Integrations | null>(null)
  const [isLoading, setIsLoading] = useState(true)
  const [unlinkProvider, setUnlinkProvider] = useState<string | null>(null)
  const [isUnlinking, setIsUnlinking] = useState(false)

  const onErrorRef = useRef(onError)
  onErrorRef.current = onError

  const fetchIntegrations = async () => {
    try {
      setData(
        await getJSON<Integrations>(
          `/admin/users/api/users/${userId}/integrations`
        )
      )
    } catch (err: any) {
      onErrorRef.current?.(
        err?.message ||
          t('admin_integrations_load_failed', 'Failed to load integrations.')
      )
    } finally {
      setIsLoading(false)
    }
  }

  useEffect(() => {
    fetchIntegrations()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId])

  async function handleUnlink() {
    setIsUnlinking(true)
    try {
      await postJSON(
        `/admin/users/api/users/${userId}/integrations/${unlinkProvider}/unlink`,
        { body: {} }
      )
      setUnlinkProvider(null)
      onSuccess(
        unlinkProvider === 'google-drive'
          ? t('admin_integrations_unlink_success', 'Google Drive account unlinked.')
          : t('admin_integrations_unlinked', 'Account unlinked.')
      )
      fetchIntegrations()
    } catch (err: any) {
      onError(
        err?.message ||
          t('admin_integrations_unlink_failed', 'Failed to unlink Google Drive.')
      )
    } finally {
      setIsUnlinking(false)
    }
  }

  if (isLoading && !data) {
    return (
      <div className="py-4 text-center">
        <OLSpinner />
      </div>
    )
  }
  if (!data) return null

  const { gitTokens, linked } = data
  const drive = linked.googleDrive
  const otherLinks = Object.entries(linked).filter(
    ([key, value]) => key !== 'googleDrive' && value !== null && value !== undefined
  )

  return (
    <>
      <AdminSection id="admin-user-git-tokens-title" title={t('git_integration', 'Git integration')}>
        <AdminTable label={t('git_integration', 'Git integration')}>
          <thead>
            <tr>
              <th scope="col">{t('token', 'Token')}</th>
              <th scope="col" className="d-none d-md-table-cell">{t('created_at', 'Created at')}</th>
              <th scope="col" className="d-none d-md-table-cell">{t('expires', 'Expires')}</th>
              <th scope="col" className="d-none d-md-table-cell">{t('last_used', 'Last used')}</th>
            </tr>
          </thead>
          <tbody>
            {gitTokens.length === 0 ? (
              <EmptyRow colSpan={4}>
                {t('admin_integrations_no_git_tokens', 'This user has no git tokens.')}
              </EmptyRow>
            ) : (
              gitTokens.map(token => (
                <tr key={token.id}>
                  <td>
                    <code>{token.prefix}…</code>
                    <div className="d-md-none small">
                      <div>{t('created_at', 'Created at')}: {formatDate(token.createdAt) ?? '—'}</div>
                      <div>{t('expires', 'Expires')}: {formatDate(token.expiresAt) ?? '—'}</div>
                      <div>{t('last_used', 'Last used')}: {formatDate(token.lastUsedAt) ?? t('admin_integrations_never', 'Never')}</div>
                    </div>
                  </td>
                  <td className="admin-panel-cell-nowrap d-none d-md-table-cell">{formatDate(token.createdAt) ?? '—'}</td>
                  <td className="admin-panel-cell-nowrap d-none d-md-table-cell">{formatDate(token.expiresAt) ?? '—'}</td>
                  <td className="admin-panel-cell-nowrap d-none d-md-table-cell">
                    {formatDate(token.lastUsedAt) ?? t('admin_integrations_never', 'Never')}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </AdminTable>
      </AdminSection>

      <AdminSection id="admin-user-linked-accounts-title" title={t('linked_accounts', 'Linked accounts')}>
        <AdminTable label={t('linked_accounts', 'Linked accounts')}>
          <thead>
            <tr>
              <th scope="col">{t('admin_integrations_account', 'Account')}</th>
              <th scope="col">{t('status', 'Status')}</th>
              <th scope="col" className="admin-panel-cell-actions">
                {t('actions', 'Actions')}
              </th>
            </tr>
          </thead>
          <tbody>
            {drive ? (
              <tr>
                <td className="admin-panel-cell-user admin-panel-mobile-identity">
                  <div className="admin-panel-primary">{t('google_drive', 'Google Drive')}</div>
                  {drive.linked ? (
                    <div className="admin-panel-secondary admin-panel-cell-break">
                      {[
                        drive.googleEmail
                          ? t('admin_integrations_google_account', 'Google account: __email__', {
                              email: drive.googleEmail,
                            })
                          : null,
                        drive.linkedAt
                          ? t('admin_integrations_linked_on', 'Linked __date__', {
                              date: formatDate(drive.linkedAt),
                            })
                          : null,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </div>
                  ) : null}
                  {drive.needsReauth ? (
                    <div className="mt-1">
                      <AdminBadge variant="warning">
                        {t('admin_integrations_needs_reauth', 'Needs re-authorization')}
                      </AdminBadge>
                    </div>
                  ) : null}
                </td>
                <td>
                  <LinkedStatus linked={Boolean(drive.linked)} />
                </td>
                <td className="admin-panel-cell-actions">
                  <RowActions>
                    {driveEnabled && drive.linked ? (
                      <ActionIcon
                        id="admin-user-google-drive-unlink"
                        icon="link_off"
                        label={t('unlink', 'Unlink')}
                        danger
                        onClick={() => setUnlinkProvider('google-drive')}
                      />
                    ) : null}
                  </RowActions>
                </td>
              </tr>
            ) : null}
            {otherLinks.map(([key, value]) => (
              <tr key={key}>
                <td className="admin-panel-primary">{linkedLabel(t, key)}</td>
                <td>
                  <LinkedStatus linked={Boolean(value)} />
                </td>
                <td className="admin-panel-cell-actions">
                  <RowActions>
                    {value && ['gitlab', 'gitea', 'dropbox', 'nextcloud', 'zotero', 'mendeley'].includes(key) ? (
                      <ActionIcon id={`admin-user-${key}-unlink`} icon="link_off"
                        label={t('unlink', 'Unlink')} danger onClick={() => setUnlinkProvider(key)} />
                    ) : null}
                  </RowActions>
                </td>
              </tr>
            ))}
            {!drive && otherLinks.length === 0 ? (
              <EmptyRow colSpan={3}>{t('admin_integrations_no_linked', 'No linked accounts.')}</EmptyRow>
            ) : null}
          </tbody>
        </AdminTable>
      </AdminSection>

      <OLModal show={Boolean(unlinkProvider)} onHide={() => setUnlinkProvider(null)}>
        <OLModalHeader closeButton>
          <OLModalTitle>
            {unlinkProvider === 'google-drive' ? t('admin_integrations_unlink_title', 'Unlink Google Drive') : t('unlink', 'Unlink')}
          </OLModalTitle>
        </OLModalHeader>
        <OLModalBody>
          <p className="mb-0">
            {unlinkProvider === 'google-drive' ? t(
              'admin_integrations_unlink_confirm',
              'Unlink the Google account __email__ from this user? Google Drive sync will stop until they link again.',
              { email: drive?.googleEmail ?? '' }
            ) : t('admin_integrations_unlink_provider_confirm', 'Unlink __provider__ from this user?', { provider: linkedLabel(t, unlinkProvider ?? '') })}
          </p>
        </OLModalBody>
        <OLModalFooter>
          <OLButton
            variant="secondary"
            onClick={() => setUnlinkProvider(null)}
            disabled={isUnlinking}
          >
            {t('cancel', 'Cancel')}
          </OLButton>
          <OLButton
            variant="danger"
            onClick={handleUnlink}
            isLoading={isUnlinking}
            loadingLabel={t('saving', 'Saving...')}
          >
            {t('unlink', 'Unlink')}
          </OLButton>
        </OLModalFooter>
      </OLModal>
    </>
  )
}
