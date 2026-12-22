import { useTranslation } from 'react-i18next'
import { useActionNotice } from '@/shared/hooks/use-auto-dismiss'
import { useState, useEffect } from 'react'
import {
  OLModal,
  OLModalHeader,
  OLModalTitle,
  OLModalBody,
  OLModalFooter,
} from '@/shared/components/ol/ol-modal'
import OLButton from '@/shared/components/ol/ol-button'
import OLFormControl from '@/shared/components/ol/ol-form-control'
import OLFormLabel from '@/shared/components/ol/ol-form-label'
import OLBadge from '@/shared/components/ol/ol-badge'
import OLSpinner from '@/shared/components/ol/ol-spinner'
import Notification from '@/shared/components/notification'
import { getJSON, postJSON } from '@/infrastructure/fetch-json'

export interface SearchedUser {
  _id: string
  email: string
  first_name?: string
  last_name?: string
  isAdmin?: boolean
}

export interface TransferProjectModalProps {
  show: boolean
  onHide: () => void
  fromUserId: string
  fromUserEmail: string
  projectId?: string
  projectName?: string
  isBulk?: boolean
  projectIds?: string[]
  totalProjectCount?: number
  onSuccess: (message: string) => void
}

export default function TransferProjectModal({
  show,
  onHide,
  fromUserId,
  fromUserEmail,
  projectId,
  projectName,
  isBulk = false,
  projectIds,
  totalProjectCount = 0,
  onSuccess,
}: TransferProjectModalProps) {
  const { t } = useTranslation()
  const [searchQuery, setSearchQuery] = useState('')
  const [searchResults, setSearchResults] = useState<SearchedUser[]>([])
  const [isSearching, setIsSearching] = useState(false)
  const [selectedUser, setSelectedUser] = useState<SearchedUser | null>(null)
  const [isLoading, setIsLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [actionError, setActionError] = useActionNotice()
  // Several projects picked on the Projects tab, not all of them
  const isSubset = !isBulk && (projectIds?.length ?? 0) > 0

  useEffect(() => {
    if (!show) {
      setSearchQuery('')
      setSearchResults([])
      setSelectedUser(null)
      setError(null)
      setActionError(null)
      setIsLoading(false)
      setIsSearching(false)
    }
  }, [show, setActionError])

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
        const matches = (res.users || []).filter(u => u._id !== fromUserId)
        setSearchResults(matches)
      } catch (err: any) {
        setSearchResults([])
      } finally {
        setIsSearching(false)
      }
    }, 250)

    return () => clearTimeout(timeoutId)
  }, [searchQuery, selectedUser, fromUserId])

  async function handleTransfer() {
    if (!selectedUser) {
      setError(
        t('admin_select_destination_user', 'Please select a destination user.')
      )
      return
    }

    setIsLoading(true)
    setError(null)
    setActionError(null)

    try {
      if (isSubset) {
        const res = await postJSON<{
          succeeded: string[]
          failed: { projectId: string; error: string }[]
        }>(`/admin/users/api/users/${fromUserId}/projects/batch-transfer`, {
          body: { projectIds, newOwnerId: selectedUser._id },
        })
        const movedCount = res.succeeded?.length || 0
        const failedCount = res.failed?.length || 0
        if (movedCount > 0) {
          onSuccess(
            movedCount === 1
              ? t(
                  'admin_transfer_selected_success_one',
                  'Successfully transferred 1 project to __email__.',
                  { email: selectedUser.email }
                )
              : t(
                  'admin_transfer_selected_success_other',
                  'Successfully transferred __count__ projects to __email__.',
                  { count: movedCount, email: selectedUser.email }
                )
          )
        }
        if (failedCount > 0) {
          setActionError(
            t(
              'admin_transfer_selected_partial_error',
              '__count__ of the selected projects could not be transferred.',
              { count: failedCount }
            )
          )
        } else {
          onHide()
        }
      } else if (isBulk) {
        const res = await postJSON<{
          success: boolean
          transferredCount?: number
          newTagName?: string
          error?: string
        }>(`/admin/users/api/users/${fromUserId}/projects/transfer-all`, {
          body: { toUserId: selectedUser._id },
        })

        if (res.error) {
          setActionError(res.error)
        } else {
          const count = res.transferredCount ?? totalProjectCount ?? 0
          onSuccess(
            count === 1
              ? t(
                  'admin_transfer_all_success_one',
                  'Successfully transferred 1 project to __email__.',
                  { email: selectedUser.email }
                )
              : t(
                  'admin_transfer_all_success_other',
                  'Successfully transferred __count__ projects to __email__.',
                  { count, email: selectedUser.email }
                )
          )
          onHide()
        }
      } else {
        if (!projectId) {
          setError(
            t(
              'admin_no_project_selected',
              'No project selected for transfer.'
            )
          )
          return
        }

        const res = await postJSON<{
          success: boolean
          projectId?: string
          newOwnerId?: string
          error?: string
        }>(
          `/admin/users/api/users/${fromUserId}/projects/${projectId}/transfer`,
          {
            body: { newOwnerId: selectedUser._id },
          }
        )

        if (res.error) {
          setActionError(res.error)
        } else {
          onSuccess(
            t(
              'admin_transfer_project_success',
              'Project "__projectName__" transferred to __email__ successfully.',
              {
                projectName: projectName || t('admin_project_fallback', 'project'),
                email: selectedUser.email,
              }
            )
          )
          onHide()
        }
      }
    } catch (err: any) {
      setActionError(
        err?.message ||
          t(
            'admin_transfer_project_failed',
            'Failed to transfer project ownership.'
          )
      )
    } finally {
      setIsLoading(false)
    }
  }

  const modalTitle = isSubset
    ? t(
        'admin_transfer_selected_projects_ownership',
        'Transfer Selected Projects Ownership'
      )
    : isBulk
    ? t(
        'admin_transfer_all_projects_ownership',
        'Transfer All Projects Ownership'
      )
    : t('admin_transfer_project_ownership', 'Transfer Project Ownership')

  return (
    <OLModal show={show} onHide={onHide}>
      <OLModalHeader closeButton>
        <OLModalTitle>{modalTitle}</OLModalTitle>
      </OLModalHeader>
      <OLModalBody>
        {actionError ? (
          <Notification type="error" content={actionError} className="mb-3" />
        ) : null}
        {error ? (
          <Notification type="error" content={error} className="mb-3" />
        ) : null}

        {isSubset ? (
          <>
            <p>
              {t(
                'admin_transfer_selected_confirm',
                'Transfer ownership of __count__ selected projects owned by __email__ to another user.',
                { count: projectIds?.length ?? 0, email: fromUserEmail }
              )}
            </p>
            <div className="alert alert-warning small">
              <strong>{t('admin_note_label', 'Note:')}</strong>{' '}
              {t(
                'admin_transfer_all_note',
                "All transferred projects will be tagged in the destination user's account for easy identification. The current owner (__email__) will remain as a collaborator with read-write access.",
                { email: fromUserEmail }
              )}
            </div>
          </>
        ) : isBulk ? (
          <>
            <p>
              {totalProjectCount === 1
                ? t(
                    'admin_transfer_all_confirm_one',
                    'Transfer ownership of 1 project owned by __email__ to another user.',
                    { email: fromUserEmail }
                  )
                : t(
                    'admin_transfer_all_confirm_other',
                    'Transfer ownership of all __count__ projects owned by __email__ to another user.',
                    { count: totalProjectCount, email: fromUserEmail }
                  )}
            </p>
            <div className="alert alert-warning small">
              <strong>{t('admin_note_label', 'Note:')}</strong>{' '}
              {t(
                'admin_transfer_all_note',
                "All transferred projects will be tagged in the destination user's account for easy identification. The current owner (__email__) will remain as a collaborator with read-write access.",
                { email: fromUserEmail }
              )}
            </div>
          </>
        ) : (
          <>
            <p>
              {t(
                'admin_transfer_single_confirm',
                'Transfer ownership of project __projectName__ from __email__ to another user.',
                {
                  projectName:
                    projectName || t('admin_this_project', 'this project'),
                  email: fromUserEmail,
                }
              )}
            </p>
            <div className="alert alert-info small">
              <strong>{t('admin_note_label', 'Note:')}</strong>{' '}
              {t(
                'admin_transfer_single_note',
                'The new owner will have full administrative ownership of this project. The current owner (__email__) will remain as a collaborator with read-write access.',
                { email: fromUserEmail }
              )}{' '}
              {t(
                'admin_transfer_single_tag_note',
                'The project will also be tagged transferred-from-__email__ in the new owner\'s account.',
                { email: fromUserEmail }
              )}
            </div>
          </>
        )}

        <div className="mb-3">
          <OLFormLabel htmlFor="destination-user-search">
            {t('admin_destination_user', 'Destination User')}
          </OLFormLabel>

          {selectedUser ? (
            <div className="border rounded p-3 bg-light d-flex justify-content-between align-items-center">
              <div>
                <div className="d-flex align-items-center gap-2">
                  <strong>{selectedUser.email}</strong>
                  {selectedUser.isAdmin ? (
                    <OLBadge bg="info">
                      {t('admin_menu_label', 'Admin')}
                    </OLBadge>
                  ) : null}
                </div>
                {[selectedUser.first_name, selectedUser.last_name].filter(
                  Boolean
                ).length > 0 && (
                  <div className="text-muted small">
                    {[selectedUser.first_name, selectedUser.last_name]
                      .filter(Boolean)
                      .join(' ')}
                  </div>
                )}
                <div className="text-muted small font-monospace">
                  {t('admin_user_id_value', 'User ID: __id__', {
                    id: selectedUser._id,
                  })}
                </div>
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
                id="destination-user-search"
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
                  {searchResults.map(u => {
                    const fullName = [u.first_name, u.last_name]
                      .filter(Boolean)
                      .join(' ')
                    return (
                      <button
                        key={u._id}
                        type="button"
                        className="list-group-item list-group-item-action d-flex justify-content-between align-items-center py-2 px-3 text-start"
                        onClick={() => {
                          setSelectedUser(u)
                          setSearchQuery('')
                          setSearchResults([])
                        }}
                      >
                        <div>
                          <div className="fw-semibold">{u.email}</div>
                          {fullName ? (
                            <small className="text-muted">{fullName}</small>
                          ) : null}
                        </div>
                        {u.isAdmin ? (
                          <OLBadge bg="info">
                            {t('admin_menu_label', 'Admin')}
                          </OLBadge>
                        ) : null}
                      </button>
                    )
                  })}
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
        </div>
      </OLModalBody>
      <OLModalFooter>
        <OLButton variant="secondary" onClick={onHide} disabled={isLoading}>
          {t('cancel', 'Cancel')}
        </OLButton>
        <OLButton
          variant="primary"
          onClick={handleTransfer}
          disabled={!selectedUser || isLoading}
          isLoading={isLoading}
          loadingLabel={t('admin_transferring', 'Transferring...')}
        >
          {isSubset
            ? t(
                'admin_transfer_selected_projects',
                'Transfer Selected Projects'
              )
            : isBulk
              ? t('admin_transfer_all_projects', 'Transfer All Projects')
              : t('admin_transfer_project', 'Transfer Project')}
        </OLButton>
      </OLModalFooter>
    </OLModal>
  )
}
