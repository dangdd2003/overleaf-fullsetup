import { adminErrorMessage } from '../account/admin-user-error-message'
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
import OLFormLabel from '@/shared/components/ol/ol-form-label'
import CopyLink from './copy-link'
import Notification from '@/shared/components/notification'
import { postJSON } from '@/infrastructure/fetch-json'
import OwnerPicker, { type SearchedUser } from './owner-picker'

export type BatchUserActionKind =
  | 'suspend'
  | 'unsuspend'
  | 'admin'
  | 'unadmin'
  | 'activation'
  | 'transfer'

interface BatchUserActionDef {
  endpoint: string
  countField: 'updatedCount' | 'sentCount' | 'transferredCount'
  requiresOwner: boolean
  variant: 'primary' | 'danger'
  body: (userIds: string[], toUserId?: string) => Record<string, unknown>
}

export const BATCH_USER_ACTIONS: Record<BatchUserActionKind, BatchUserActionDef> =
  {
    suspend: {
      endpoint: '/admin/users/api/users/batch-suspend',
      countField: 'updatedCount',
      requiresOwner: false,
      variant: 'danger',
      body: userIds => ({ userIds, suspended: true }),
    },
    unsuspend: {
      endpoint: '/admin/users/api/users/batch-suspend',
      countField: 'updatedCount',
      requiresOwner: false,
      variant: 'primary',
      body: userIds => ({ userIds, suspended: false }),
    },
    admin: {
      endpoint: '/admin/users/api/users/batch-admin',
      countField: 'updatedCount',
      requiresOwner: false,
      variant: 'primary',
      body: userIds => ({ userIds, isAdmin: true }),
    },
    unadmin: {
      endpoint: '/admin/users/api/users/batch-admin',
      countField: 'updatedCount',
      requiresOwner: false,
      variant: 'danger',
      body: userIds => ({ userIds, isAdmin: false }),
    },
    activation: {
      endpoint: '/admin/users/api/users/batch-send-activation',
      countField: 'sentCount',
      requiresOwner: false,
      variant: 'primary',
      body: userIds => ({ userIds }),
    },
    transfer: {
      endpoint: '/admin/users/api/users/batch-transfer-projects',
      countField: 'transferredCount',
      requiresOwner: true,
      variant: 'primary',
      body: (userIds, toUserId) => ({ userIds, toUserId }),
    },
  }

export interface BatchUserActionModalProps {
  show: boolean
  kind: BatchUserActionKind
  users: Array<{ _id: string; email: string }>
  onHide: () => void
  onDone: () => void
}

interface BatchResult {
  success: boolean
  updatedCount?: number
  sentCount?: number
  transferredCount?: number
  skippedSelf?: number
  failed?: Array<{ userId: string; reason: string }>
  // accounts whose email could not be sent; each gets its link to hand over
  links?: Array<{ userId: string; link: string }>
  error?: string
}

export default function BatchUserActionModal({
  show,
  kind,
  users,
  onHide,
  onDone,
}: BatchUserActionModalProps) {
  const { t } = useTranslation()
  const def = BATCH_USER_ACTIONS[kind]
  const [owner, setOwner] = useState<SearchedUser | null>(null)
  const [isLoading, setIsLoading] = useState(false)
  const [error, setError] = useActionNotice()
  const [result, setResult] = useState<BatchResult | null>(null)

  useEffect(() => {
    if (!show) {
      setOwner(null)
      setIsLoading(false)
      setError(null)
      setResult(null)
    }
  }, [show, setError])

  const texts = (() => {
    switch (kind) {
      case 'suspend':
        return {
          title: t('admin_batch_suspend_title', 'Disable selected accounts'),
          description: t(
            'admin_batch_suspend_desc',
            'Disabled accounts cannot sign in until they are enabled again.'
          ),
          button: t('admin_batch_suspend_button', 'Disable accounts'),
        }
      case 'unsuspend':
        return {
          title: t('admin_batch_unsuspend_title', 'Enable selected accounts'),
          description: t(
            'admin_batch_unsuspend_desc',
            'Enabled accounts can sign in again.'
          ),
          button: t('admin_batch_unsuspend_button', 'Enable accounts'),
        }
      case 'admin':
        return {
          title: t(
            'admin_batch_admin_title',
            'Grant site admin to selected users'
          ),
          description: t(
            'admin_batch_admin_desc',
            'Selected users will gain site administrator privileges.'
          ),
          button: t('admin_batch_admin_button', 'Grant site admin'),
        }
      case 'unadmin':
        return {
          title: t(
            'admin_batch_unadmin_title',
            'Remove site admin from selected users'
          ),
          description: t(
            'admin_batch_unadmin_desc',
            'Selected users will lose site administrator privileges.'
          ),
          button: t('admin_batch_unadmin_button', 'Remove site admin'),
        }
      case 'activation':
        return {
          title: t(
            'admin_batch_activation_title',
            'Send activation emails'
          ),
          description: t(
            'admin_batch_activation_desc',
            'A 7-day activation link is emailed to each selected user who is awaiting activation.'
          ),
          button: t('admin_send_activation_email', 'Send activation email'),
        }
      case 'transfer':
        return {
          title: t(
            'admin_batch_transfer_title',
            'Transfer projects of selected users'
          ),
          description: t(
            'admin_batch_transfer_desc',
            'Projects owned by the selected users are transferred to the new owner below. Transferred projects are tagged with the former owner.'
          ),
          button: t('admin_transfer_projects', 'Transfer projects'),
        }
    }
  })()

  async function handleSubmit() {
    if (def.requiresOwner && !owner) return
    setIsLoading(true)
    setError(null)
    try {
      const res = await postJSON<BatchResult>(def.endpoint, {
        body: def.body(
          users.map(u => u._id),
          owner?._id
        ),
      })
      if (res.error) {
        setError(adminErrorMessage(t, res.error, t('admin_batch_action_failed', 'The batch action failed.')))
      } else {
        setResult(res)
      }
    } catch (err: any) {
      setError(
        adminErrorMessage(t, err, t('admin_batch_action_failed', 'The batch action failed.'))
      )
    } finally {
      setIsLoading(false)
    }
  }

  const emailById = new Map(users.map(u => [u._id, u.email]))
  const succeeded = result ? (result[def.countField] ?? 0) : 0

  return (
    <OLModal show={show} onHide={onHide}>
      <OLModalHeader closeButton>
        <OLModalTitle>{texts.title}</OLModalTitle>
      </OLModalHeader>
      <OLModalBody>
        {error ? (
          <Notification type="error" content={error} className="mb-3" />
        ) : null}

        {result ? (
          <div>
            <div className="d-flex align-items-center gap-2 mb-3 flex-wrap">
              <OLBadge bg="success">
                {t('admin_batch_result_succeeded', 'Succeeded: __count__', {
                  count: succeeded,
                })}
              </OLBadge>
              {result.skippedSelf ? (
                <OLBadge bg="warning">
                  {t(
                    'admin_batch_result_skipped_self',
                    'Skipped (your own account): __count__',
                    { count: result.skippedSelf }
                  )}
                </OLBadge>
              ) : null}
              {result.failed && result.failed.length > 0 ? (
                <OLBadge bg="danger">
                  {t('admin_failed_count', 'Failed: __count__', {
                    count: result.failed.length,
                  })}
                </OLBadge>
              ) : null}
            </div>
            {result.links && result.links.length > 0 ? (
              <div className="mb-3">
                <p className="small mb-2">
                  {t(
                    'admin_batch_links_help',
                    'These accounts could not be emailed. Send each user their link:'
                  )}
                </p>
                <ul className="list-group list-group-flush border rounded mb-0">
                  {result.links.map(item => {
                    const email = emailById.get(item.userId) || item.userId
                    return (
                      <li key={item.userId} className="list-group-item py-2">
                        <div className="small mb-1">{email}</div>
                        <CopyLink value={item.link} label={email} />
                      </li>
                    )
                  })}
                </ul>
              </div>
            ) : null}
            {result.failed && result.failed.length > 0 ? (
              <ul className="list-group list-group-flush border rounded mb-0">
                {result.failed.map((f, idx) => (
                  <li
                    key={idx}
                    className="list-group-item d-flex justify-content-between align-items-center py-2 text-danger"
                  >
                    <span>{emailById.get(f.userId) || f.userId}</span>
                    <small>{adminErrorMessage(t, f.reason, t('admin_batch_action_failed', 'The batch action failed.'))}</small>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        ) : (
          <>
            <p>{texts.description}</p>
            <div
              className="border rounded p-2 mb-3 bg-light"
              style={{ maxHeight: '160px', overflowY: 'auto' }}
            >
              <ul className="mb-0 ps-3 small text-break">
                {users.map(u => (
                  <li key={u._id}>{u.email}</li>
                ))}
              </ul>
            </div>
            {def.requiresOwner ? (
              <div className="mb-2">
                <OLFormLabel>
                  {t('admin_batch_transfer_owner_label', 'New owner')}
                </OLFormLabel>
                <OwnerPicker
                  excludeUserIds={users.map(u => u._id)}
                  selected={owner}
                  onSelect={setOwner}
                />
              </div>
            ) : null}
          </>
        )}
      </OLModalBody>
      <OLModalFooter>
        {result ? (
          <OLButton variant="primary" onClick={onDone}>
            {t('done', 'Done')}
          </OLButton>
        ) : (
          <>
            <OLButton variant="secondary" onClick={onHide} disabled={isLoading}>
              {t('cancel', 'Cancel')}
            </OLButton>
            <OLButton
              variant={def.variant}
              onClick={handleSubmit}
              disabled={isLoading || (def.requiresOwner && !owner)}
              isLoading={isLoading}
              loadingLabel={t('admin_working', 'Working...')}
            >
              {texts.button}
            </OLButton>
          </>
        )}
      </OLModalFooter>
    </OLModal>
  )
}
