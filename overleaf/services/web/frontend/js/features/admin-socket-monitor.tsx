import { useCallback, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { useTranslation } from 'react-i18next'
import localesReady from '@/i18n'
import { getJSON, postJSON } from '@/infrastructure/fetch-json'
import OLButton from '@/shared/components/ol/ol-button'
import { ActionIcon, AdminBadge, AdminTable, RowActions } from '@/shared/components/admin-panel'
import {
  OLModal,
  OLModalBody,
  OLModalFooter,
  OLModalHeader,
  OLModalTitle,
} from '@/shared/components/ol/ol-modal'

type Row = {
  requestId: string
  user: string
  feature: string
  hostname: string
  model: string
  startedAt: number
  status: string
  attempt: number
  children: Row[]
  isCall?: boolean
}
type AiData = { closed: boolean; requests: Row[]; connections: number }

export function Monitor({
  aiAvailable,
  socketAvailable = true,
}: {
  aiAvailable: boolean
  socketAvailable?: boolean
}) {
  const { t, i18n } = useTranslation()
  // Literal keys keep the runtime feature and state labels in the frontend bundle.
  const features: Record<string, string> = {
    chat: t('admin_ai_feature_chat'),
    compact: t('admin_ai_feature_compact'),
    completion: t('admin_ai_feature_completion'),
    texgpt: t('admin_ai_feature_texgpt'),
    equation: t('admin_ai_feature_equation'),
    language: t('admin_ai_feature_language'),
    models: t('admin_ai_feature_models'),
    provider: t('admin_ai_feature_provider'),
    'suggest-fix': t('admin_ai_feature_suggest_fix'),
    table: t('admin_ai_feature_table'),
    test: t('admin_ai_feature_test'),
    tokens: t('admin_ai_feature_tokens'),
    web_search: t('admin_ai_feature_web_search'),
    writing: t('admin_ai_feature_writing'),
  }
  const states: Record<string, string> = {
    approval: t('admin_ai_status_approval'),
    connecting: t('admin_ai_status_connecting'),
    retrying: t('admin_ai_status_retrying'),
    stopping: t('admin_ai_status_stopping'),
    streaming: t('admin_ai_status_streaming'),
    tool: t('admin_ai_status_tool'),
    waiting: t('admin_ai_status_waiting'),
  }
  const seconds = new Intl.NumberFormat(i18n.language, {
    style: 'unit',
    unit: 'second',
    unitDisplay: 'narrow',
  })
  const [sockets, setSockets] = useState<Record<string, string[]> | null>(null)
  const [ai, setAi] = useState<AiData | null>(null)
  const [socketError, setSocketError] = useState(false)
  const [aiError, setAiError] = useState(false)
  const [actionError, setActionError] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [updated, setUpdated] = useState<Date | null>(null)
  const [confirmation, setConfirmation] = useState<{
    message: string
    action: () => void
  } | null>(null)
  const inFlight = useRef(false)
  const active = useRef(false)
  const refresh = useCallback(async () => {
    if (inFlight.current || !active.current) return
    inFlight.current = true
    const options = {
      signal: AbortSignal.timeout(15000),
      swallowAbortError: false,
    }
    const [socketResult, result] = await Promise.allSettled([
      socketAvailable
        ? getJSON<{ openSockets: Record<string, string[]> }>(
            '/admin/api/open-sockets',
            options
          )
        : null,
      aiAvailable ? getJSON<AiData>('/admin/ai/api/requests', options) : null,
    ])
    setSocketError(socketResult.status === 'rejected')
    if (socketResult.status === 'fulfilled' && socketResult.value)
      setSockets(socketResult.value.openSockets)
    if (aiAvailable) {
      setAiError(result.status === 'rejected')
      if (result.status === 'fulfilled') setAi(result.value)
    }
    if (
      (socketAvailable && socketResult.status === 'fulfilled') ||
      (aiAvailable && result.status === 'fulfilled')
    )
      setUpdated(new Date())
    inFlight.current = false
  }, [aiAvailable, socketAvailable])

  useEffect(() => {
    const tab = document.querySelector<HTMLAnchorElement>(
      'a[href="#open-sockets"]'
    )
    const update = () => {
      const visible = !!tab?.classList.contains('active') && !document.hidden
      const wasActive = active.current
      active.current = visible
      if (visible && !wasActive) void refresh()
    }
    document.addEventListener('shown.bs.tab', update)
    document.addEventListener('visibilitychange', update)
    update()
    const timer = window.setInterval(() => {
      if (active.current) void refresh()
    }, 5000)
    return () => {
      active.current = false
      document.removeEventListener('shown.bs.tab', update)
      document.removeEventListener('visibilitychange', update)
      window.clearInterval(timer)
    }
  }, [refresh])

  useEffect(() => {
    const form = document.querySelector<HTMLFormElement>(
      'form[action="/admin/close-ai"]'
    )
    const onSubmit = (event: Event) => {
      event.preventDefault()
      setConfirmation({
        message: t('admin_ai_close_confirm'),
        action: () => form?.submit(),
      })
    }
    form?.addEventListener('submit', onSubmit)
    return () => form?.removeEventListener('submit', onSubmit)
  }, [t])

  function stop(id?: string) {
    setConfirmation({
      message: id ? t('admin_ai_stop_confirm') : t('admin_ai_stop_all_confirm'),
      action: () => {
        setSubmitting(true)
        void postJSON(
          id
            ? `/admin/ai/api/requests/${encodeURIComponent(id)}/stop`
            : '/admin/ai/api/requests/stop-all'
        )
          .then(
            () => setActionError(false),
            () => setActionError(true)
          )
          .finally(() => {
            setSubmitting(false)
            void refresh()
          })
      },
    })
  }
  function renderRow(row: Row, child = false) {
    const feature = features[row.feature] ?? '—'
    const duration = seconds.format(
      Math.max(0, Math.floor((Date.now() - row.startedAt) / 1000))
    )
    return (
      <tr key={row.requestId}>
        <td className="admin-panel-cell-user admin-panel-mobile-identity admin-panel-cell-break">
          {child ? '— ' : ''}{row.user || '—'}
          <div className="d-md-none small text-body-secondary">
            <div>{t('admin_ai_feature')}: {feature}</div>
            <div>{t('admin_ai_hostname')}: {row.hostname || '—'}</div>
            <div>{t('admin_ai_model')}: {row.model || '—'}</div>
            <div>{t('admin_ai_duration')}: {duration}</div>
            <div>{t('admin_ai_attempts')}: {row.attempt}</div>
          </div>
        </td>
        <td className="d-none d-md-table-cell">{feature}</td>
        <td className="d-none d-md-table-cell admin-panel-cell-break">{row.hostname || '—'}</td>
        <td className="d-none d-md-table-cell admin-panel-cell-break">{row.model || '—'}</td>
        <td className="d-none d-md-table-cell">{duration}</td>
        <td><AdminBadge variant={row.status === 'stopping' ? 'warning' : 'info'}>{states[row.status] ?? '—'}</AdminBadge></td>
        <td className="d-none d-md-table-cell">{row.attempt}</td>
        <td>
          <RowActions>
            <ActionIcon
              id={`stop-${row.requestId}`}
              icon="stop"
              label={`${t('admin_ai_stop')} — ${row.user || '—'} (${row.requestId})`}
              danger
              disabled={submitting || row.status === 'stopping'}
              onClick={() => stop(row.requestId)}
            />
          </RowActions>
        </td>
      </tr>
    )
  }
  const httpTitle = <h2 className="h5 my-0">HTTP/HTTPS</h2>
  return (
    <div className="d-flex flex-column gap-3">
      <div className="d-flex justify-content-between align-items-center flex-wrap gap-2">
        {aiAvailable ? (
          <div className="d-flex align-items-center flex-wrap gap-2">
            <h2 className="h5 my-0">{t('admin_ai_operations')}</h2>
            {ai && !aiError && (
              <AdminBadge variant={ai.closed ? 'warning' : 'positive'}>
                {ai.closed
                  ? t('admin_ai_status_closed')
                  : t('admin_ai_status_open')}
              </AdminBadge>
            )}
          </div>
        ) : (
          httpTitle
        )}
        <div className="d-flex align-items-center flex-wrap gap-2">
          {updated && (
            <small className="text-body-secondary">
              {t('admin_monitor_last_updated')}:{' '}
              {updated.toLocaleTimeString(i18n.language)}
            </small>
          )}
          <OLButton
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => void refresh()}
          >
            {t('admin_monitor_refresh')}
          </OLButton>
        </div>
      </div>
      {aiAvailable && (
        <>
          {aiError ? (
            <p className="alert alert-danger mb-0" role="alert">
              {t('admin_ai_load_error')}
            </p>
          ) : !ai ? (
            <p className="text-body-secondary mb-0" role="status">
              {t('loading')}…
            </p>
          ) : ai.requests.length === 0 ? (
            <p className="text-body-secondary mb-0">{t('admin_ai_empty')}</p>
          ) : (
            <>
              <div className="d-flex justify-content-between align-items-center flex-wrap gap-2">
                <div className="d-flex flex-wrap gap-3">
                  <span>
                    {t('admin_ai_total_operations')}:{' '}
                    <strong>
                      {ai.requests.filter(row => !row.isCall).length}
                    </strong>
                  </span>
                  <span>
                    {t('admin_ai_total_connections')}:{' '}
                    <strong>{ai.connections}</strong>
                  </span>
                </div>
                <OLButton
                  type="button"
                  variant="danger"
                  size="sm"
                  disabled={submitting}
                  onClick={() => stop()}
                >
                  {t('admin_ai_stop_all_current')}
                </OLButton>
              </div>
              <AdminTable label={t('admin_ai_operations')}>
                <thead>
                  <tr>
                    <th>{t('admin_ai_user')}</th>
                    <th className="d-none d-md-table-cell">{t('admin_ai_feature')}</th>
                    <th className="d-none d-md-table-cell">{t('admin_ai_hostname')}</th>
                    <th className="d-none d-md-table-cell">{t('admin_ai_model')}</th>
                    <th className="d-none d-md-table-cell">{t('admin_ai_duration')}</th>
                    <th>{t('admin_ai_state')}</th>
                    <th className="d-none d-md-table-cell">{t('admin_ai_attempts')}</th>
                    <th aria-label={t('admin_ai_stop')} />
                  </tr>
                </thead>
                <tbody>
                  {ai.requests.map(row => (
                    <RowGroup
                      key={row.requestId}
                      row={row}
                      renderRow={renderRow}
                      label={t('admin_ai_children')}
                    />
                  ))}
                </tbody>
              </AdminTable>
            </>
          )}
          {actionError && (
            <p className="alert alert-danger mb-0" role="alert">
              {t('admin_ai_action_error')}
            </p>
          )}
          {socketAvailable && (
            <>
              <hr className="my-1" />
              {httpTitle}
            </>
          )}
        </>
      )}
      {socketAvailable && (socketError ? (
        <p className="alert alert-danger mb-0" role="alert">
          {t('admin_socket_load_error')}
        </p>
      ) : !sockets ? (
        <p className="text-body-secondary mb-0" role="status">
          {t('loading')}…
        </p>
      ) : Object.keys(sockets).length === 0 ? (
        <p className="text-body-secondary mb-0">{t('admin_socket_empty')}</p>
      ) : (
        <AdminTable label="HTTP/HTTPS">
          <thead>
            <tr>
              <th>{t('admin_socket_destination')}</th>
              <th>{t('admin_socket_active_count')}</th>
              <th className="d-none d-md-table-cell">{t('admin_socket_paths')}</th>
            </tr>
          </thead>
          <tbody>
            {Object.entries(sockets).map(([destination, paths]) => (
              <tr key={destination}>
                <td className="admin-panel-cell-break">
                  {destination}
                  <div className="d-md-none small text-body-secondary">
                    {t('admin_socket_paths')}:
                    {paths.map((path, i) => <div key={i}>{path}</div>)}
                  </div>
                </td>
                <td>{paths.length}</td>
                <td className="d-none d-md-table-cell admin-panel-cell-break">
                  {paths.map((path, i) => (
                    <div key={i}>{path}</div>
                  ))}
                </td>
              </tr>
            ))}
          </tbody>
        </AdminTable>
      ))}
      <OLModal show={!!confirmation} onHide={() => setConfirmation(null)}>
        <OLModalHeader>
          <OLModalTitle>{t('admin_ai_stop')}</OLModalTitle>
        </OLModalHeader>
        <OLModalBody>{confirmation?.message}</OLModalBody>
        <OLModalFooter>
          <OLButton variant="secondary" onClick={() => setConfirmation(null)}>
            {t('cancel')}
          </OLButton>
          <OLButton
            variant="danger"
            onClick={() => {
              const action = confirmation?.action
              setConfirmation(null)
              action?.()
            }}
          >
            {t('ok')}
          </OLButton>
        </OLModalFooter>
      </OLModal>
    </div>
  )
}

function RowGroup({
  row,
  renderRow,
  label,
}: {
  row: Row
  renderRow: (row: Row, child?: boolean) => React.ReactNode
  label: string
}) {
  const [expanded, setExpanded] = useState(false)
  return (
    <>
      {renderRow(row)}
      {!!row.children.length && (
        <>
          <tr>
            <td colSpan={8}>
              <OLButton
                type="button"
                variant="link"
                aria-expanded={expanded}
                onClick={() => setExpanded(!expanded)}
              >
                {label} ({row.children.length})
              </OLButton>
            </td>
          </tr>
          {expanded && row.children.map(child => renderRow(child, true))}
        </>
      )}
    </>
  )
}

export async function mountAdminSocketMonitor(element: HTMLElement) {
  await localesReady
  createRoot(element).render(
    <Monitor
      aiAvailable={element.dataset.aiAvailable === 'true'}
      socketAvailable={element.dataset.socketAvailable === 'true'}
    />
  )
}
