import { adminErrorMessage } from './account/admin-user-error-message'
import { useTranslation } from 'react-i18next'
import { useActionNotice } from '@/shared/hooks/use-auto-dismiss'
import { useEffect, useState } from 'react'
import {
  OLModal,
  OLModalHeader,
  OLModalTitle,
  OLModalBody,
  OLModalFooter,
} from '@/shared/components/ol/ol-modal'
import OLButton from '@/shared/components/ol/ol-button'
import OLBadge from '@/shared/components/ol/ol-badge'
import OLFormCheckbox from '@/shared/components/ol/ol-form-checkbox'
import OLFormControl from '@/shared/components/ol/ol-form-control'
import OLFormLabel from '@/shared/components/ol/ol-form-label'
import OLSpinner from '@/shared/components/ol/ol-spinner'
import Notification from '@/shared/components/notification'
import MaterialIcon from '@/shared/components/material-icon'
import { getJSON, postJSON } from '@/infrastructure/fetch-json'
import type { SearchedUser } from './transfer-project-modal'

interface DeleteUserModalProps {
  show: boolean
  userId: string
  userEmail: string
  retentionDays?: number
  onHide: () => void
  onSuccess: () => void
}

export default function DeleteUserModal({
  show,
  userId,
  userEmail,
  retentionDays = 90,
  onHide,
  onSuccess,
}: DeleteUserModalProps) {
  const { t } = useTranslation()
  const [isLoading, setIsLoading] = useState(false)
  const [error, setError] = useActionNotice()
  const [sendEmail, setSendEmail] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const [searchResults, setSearchResults] = useState<SearchedUser[]>([])
  const [isSearching, setIsSearching] = useState(false)
  const [selectedUser, setSelectedUser] = useState<SearchedUser | null>(null)
  const [transferredCount, setTransferredCount] = useState<number | null>(
    null
  )

  useEffect(() => {
    if (!show) {
      setSendEmail(false)
      setSearchQuery('')
      setSearchResults([])
      setSelectedUser(null)
      setTransferredCount(null)
      setError(null)
    }
  }, [show, setError])

  useEffect(() => {
    const query = searchQuery.trim()
    if (!query || selectedUser) {
      setSearchResults([])
      setIsSearching(false)
      return
    }

    setIsSearching(true)
    const timeoutId = setTimeout(async () => {
      try {
        const res = await getJSON<{ users: SearchedUser[] }>(
          `/admin/users/api/search-users?query=${encodeURIComponent(query)}`
        )
        setSearchResults((res.users || []).filter(u => u._id !== userId))
      } catch (err: any) {
        setSearchResults([])
      } finally {
        setIsSearching(false)
      }
    }, 250)

    return () => clearTimeout(timeoutId)
  }, [searchQuery, selectedUser, userId])

  async function handleDelete() {
    setIsLoading(true)
    setError(null)
    try {
      const res = await postJSON<{
        success: boolean
        transferredCount?: number
      }>(`/admin/users/api/users/${userId}/delete`, {
        body: {
          sendEmail,
          ...(selectedUser ? { toUserId: selectedUser._id } : {}),
        },
      })
      if (selectedUser) {
        // Stay open to show how many projects were transferred.
        setTransferredCount(res.transferredCount ?? 0)
      } else {
        onSuccess()
        onHide()
      }
    } catch (err: any) {
      setError(
        adminErrorMessage(t, err, t('admin_delete_user_failed', 'Failed to delete user account'))
      )
    } finally {
      setIsLoading(false)
    }
  }

  function handleDone() {
    onSuccess()
    onHide()
  }

  if (transferredCount !== null) {
    return (
      <OLModal show={show} onHide={handleDone}>
        <OLModalHeader closeVariant="white">
          <OLModalTitle>
            {t('admin_delete_user_account', 'Delete User Account')}
          </OLModalTitle>
        </OLModalHeader>
        <OLModalBody>
          <Notification
            type="success"
            content={t(
              'admin_delete_user_transferred_success',
              'Account deleted. __count__ owned projects were transferred to __email__.',
              {
                count: transferredCount,
                email: selectedUser?.email ?? '',
              }
            )}
          />
        </OLModalBody>
        <OLModalFooter>
          <OLButton variant="primary" onClick={handleDone}>
            {t('admin_back_to_user_directory', 'Back to user directory')}
          </OLButton>
        </OLModalFooter>
      </OLModal>
    )
  }

  return (
    <OLModal show={show} onHide={onHide}>
      <OLModalHeader className="bg-danger text-white" closeVariant="white">
        <OLModalTitle className="text-white d-flex align-items-center gap-2">
          <MaterialIcon type="warning" />
          {t('admin_delete_user_account', 'Delete User Account')}
        </OLModalTitle>
      </OLModalHeader>
      <OLModalBody>
        {error ? (
          <Notification type="error" content={error} className="mb-3" />
        ) : null}
        <p className="fs-6 mb-3">
          {t(
            'admin_delete_user_confirm',
            'Are you sure you want to soft-delete the account for __email__?',
            { email: userEmail }
          )}
        </p>

        <div className="alert alert-warning mb-3">
          <ul className="mb-0 ps-3 small">
            <li>
              {t(
                'admin_delete_user_sessions_warning',
                'All active sessions will be terminated and owned projects archived.'
              )}
            </li>
            <li>
              {t(
                'admin_delete_user_retention_warning',
                'The account can be restored within __days__ days before permanent deletion.',
                { days: retentionDays }
              )}
            </li>
          </ul>
        </div>

        <div className="mb-3">
          <OLFormCheckbox
            id="delete-user-send-email"
            type="checkbox"
            label={t(
              'admin_delete_send_email',
              'Email the user about the deletion'
            )}
            checked={sendEmail}
            disabled={isLoading}
            onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
              setSendEmail(e.target.checked)
            }
          />
        </div>

        <div className="mb-0">
          <OLFormLabel htmlFor="delete-user-transfer-search">
            {t(
              'admin_delete_transfer_projects_to',
              'Transfer projects to (optional)'
            )}
          </OLFormLabel>
          {selectedUser ? (
            <div className="border rounded p-3 bg-light d-flex justify-content-between align-items-center">
              <div className="d-flex align-items-center gap-2">
                <strong>{selectedUser.email}</strong>
                {selectedUser.isAdmin ? (
                  <OLBadge bg="info">
                    {t('admin_menu_label', 'Admin')}
                  </OLBadge>
                ) : null}
              </div>
              <OLButton
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => {
                  setSelectedUser(null)
                  setSearchQuery('')
                }}
                disabled={isLoading}
              >
                {t('change', 'Change')}
              </OLButton>
            </div>
          ) : (
            <div className="position-relative">
              <OLFormControl
                id="delete-user-transfer-search"
                type="search"
                placeholder={t(
                  'admin_search_user_placeholder',
                  'Search by email or name...'
                )}
                value={searchQuery}
                onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                  setSearchQuery(e.target.value)
                }
                autoComplete="off"
                disabled={isLoading}
              />
              {isSearching && (
                <div className="position-absolute end-0 top-50 translate-middle-y me-3">
                  <OLSpinner size="sm" />
                </div>
              )}
              {searchResults.length > 0 && (
                <div
                  className="list-group position-absolute w-100 shadow-sm mt-1 border rounded z-3 bg-white"
                  style={{ maxHeight: '200px', overflowY: 'auto' }}
                >
                  {searchResults.map(u => (
                    <button
                      key={u._id}
                      type="button"
                      className="list-group-item list-group-item-action py-2 px-3 text-start"
                      onClick={() => {
                        setSelectedUser(u)
                        setSearchQuery('')
                        setSearchResults([])
                      }}
                    >
                      <div className="fw-semibold">{u.email}</div>
                    </button>
                  ))}
                </div>
              )}
              {!isSearching &&
                searchQuery.trim().length > 0 &&
                searchResults.length === 0 && (
                  <div className="text-muted small mt-2">
                    {t('admin_no_matching_users', 'No matching users found.')}
                  </div>
                )}
            </div>
          )}
          <small className="text-muted d-block mt-2">
            {t(
              'admin_delete_transfer_help',
              'Owned projects are transferred to this user instead of being archived. Leave empty to archive them.'
            )}
          </small>
        </div>
      </OLModalBody>
      <OLModalFooter>
        <OLButton variant="secondary" onClick={onHide} disabled={isLoading}>
          {t('cancel', 'Cancel')}
        </OLButton>
        <OLButton
          variant="danger"
          onClick={handleDelete}
          isLoading={isLoading}
          loadingLabel={t('admin_deleting', 'Deleting...')}
        >
          {t('admin_soft_delete_account', 'Soft Delete Account')}
        </OLButton>
      </OLModalFooter>
    </OLModal>
  )
}
