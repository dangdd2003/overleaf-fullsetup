import { useTranslation } from 'react-i18next'
import { useState, useEffect, useCallback, useRef } from 'react'
import OLButton from '@/shared/components/ol/ol-button'
import OLSpinner from '@/shared/components/ol/ol-spinner'
import { getJSON } from '@/infrastructure/fetch-json'
import RevokeSessionsModal from './revoke-sessions-modal'
import { relativeTime, uiLocale } from '../utils/ui-dates'
import {
  AdminBadge,
  AdminSection,
  AdminTable,
  EmptyRow,
} from '@/shared/components/admin-panel'

export interface SessionInfo {
  ip_address?: string
  session_created?: string | Date
}

export interface AdminUserSessionsCardProps {
  userId: string
  userEmail: string
  isSelf: boolean
  onError: (err: string) => void
  onSuccess: (msg: string) => void
}

export default function AdminUserSessionsCard({
  userId,
  userEmail,
  isSelf,
  onError,
  onSuccess,
}: AdminUserSessionsCardProps) {
  const { t } = useTranslation()
  const [sessions, setSessions] = useState<SessionInfo[]>([])
  const [count, setCount] = useState(0)
  const [isLoading, setIsLoading] = useState(true)
  const [showRevokeModal, setShowRevokeModal] = useState(false)

  const onErrorRef = useRef(onError)
  onErrorRef.current = onError

  const fetchSessions = useCallback(async () => {
    try {
      const data = await getJSON<{
        sessions: SessionInfo[]
        count: number
      }>(`/admin/users/api/users/${userId}/sessions`)
      setSessions(data.sessions || [])
      setCount(data.count ?? (data.sessions ? data.sessions.length : 0))
    } catch (err: any) {
      onErrorRef.current?.(
        err?.message ||
          t('admin_load_sessions_failed', 'Failed to load active sessions')
      )
    } finally {
      setIsLoading(false)
    }
  }, [userId, t])

  useEffect(() => {
    fetchSessions()
  }, [fetchSessions])

  function handleRevokeSuccess(revokedCount: number) {
    fetchSessions()
    const msg = isSelf
      ? revokedCount === 1
        ? t(
            'admin_revoked_self_sessions_one',
            'Revoked 1 session. Your current session remains active.'
          )
        : t(
            'admin_revoked_self_sessions_other',
            'Revoked __count__ sessions. Your current session remains active.',
            { count: revokedCount }
          )
      : revokedCount === 1
        ? t(
            'admin_revoked_other_sessions_one',
            'Revoked 1 session successfully.'
          )
        : t(
            'admin_revoked_other_sessions_other',
            'Revoked __count__ sessions successfully.',
            { count: revokedCount }
          )
    onSuccess(msg)
  }

  const sectionTitle = (
    <span className="d-inline-flex align-items-center gap-2">
      {t('admin_active_sessions', 'Active Sessions')}
      <AdminBadge variant={count > 0 ? 'info' : 'neutral'}>
        {t('admin_active_sessions_count', '__count__ Active', { count })}
      </AdminBadge>
    </span>
  )

  return (
    <AdminSection
      id="admin-user-sessions-title"
      title={sectionTitle}
      description={
        sessions.length > 0
          ? t(
              'admin_active_sessions_description',
              'Active browser sessions currently logged into this account.'
            )
          : undefined
      }
      actions={
        sessions.length > 0 ? (
          <OLButton
            variant="danger"
            size="sm"
            onClick={() => setShowRevokeModal(true)}
            disabled={isLoading || count === 0}
          >
            {t('admin_revoke_all_sessions', 'Revoke All Sessions')}
          </OLButton>
        ) : undefined
      }
    >
      <AdminTable loading={isLoading && sessions.length > 0}>
        <thead>
          <tr>
            <th scope="col">{t('ip_address', 'IP Address')}</th>
            <th scope="col">{t('admin_session_signed_in', 'Signed in')}</th>
          </tr>
        </thead>
        <tbody>
          {isLoading && sessions.length === 0 ? (
            <EmptyRow colSpan={2}>
              <OLSpinner />
            </EmptyRow>
          ) : sessions.length === 0 ? (
            <EmptyRow colSpan={2}>
              {t(
                'admin_no_active_sessions',
                'No active login sessions found for this user.'
              )}
            </EmptyRow>
          ) : (
            sessions.map((session, idx) => (
              <tr key={idx}>
                <td>
                  <span className="font-monospace admin-panel-cell-break">
                    {session.ip_address || t('admin_unknown_ip', 'Unknown IP')}
                  </span>
                </td>
                <td
                  className="admin-panel-cell-nowrap"
                  title={
                    session.session_created
                      ? new Date(session.session_created).toLocaleString(uiLocale())
                      : undefined
                  }
                >
                  {session.session_created
                    ? relativeTime(session.session_created)
                    : '—'}
                </td>
              </tr>
            ))
          )}
        </tbody>
      </AdminTable>
      <RevokeSessionsModal
        show={showRevokeModal}
        userId={userId}
        userEmail={userEmail}
        isSelf={isSelf}
        onHide={() => setShowRevokeModal(false)}
        onSuccess={handleRevokeSuccess}
      />
    </AdminSection>
  )
}
