import { ACTION_NOTICE_MS, useAutoDismiss } from '@/shared/hooks/use-auto-dismiss'
import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { getJSON, putJSON } from '@/infrastructure/fetch-json'
import Notification from '@/shared/components/notification'
import OLButton from '@/shared/components/ol/ol-button'
import OLSpinner from '@/shared/components/ol/ol-spinner'
import OLBadge from '@/shared/components/ol/ol-badge'
import WebSearchForm from '../web-search-form'
import { webSearchStatusSummary } from '../web-search-status-summary'
import SectionBlock from './section-block'
import ConfirmActionModal from './confirm-action-modal'
import { extractApiError } from './types'
import {
  getWebSearchLabel,
  WEB_SEARCH_LABELS,
} from '../web-search-settings'
import type {
  MultiWebSearchSettings,
  WebSearchProviderType,
} from '../../providers/types'

type WebToolsResponse = {
  webSearch: MultiWebSearchSettings | null
  webToolsEnabled: boolean
  secretsUnreadable?: boolean
}

const MODE_LABEL_KEYS = {
  disabled: {
    key: 'ai_assist_admin_web_tools_mode_disabled',
    defaultValue: 'Disabled',
  },
  custom: {
    key: 'ai_assist_admin_web_tools_mode_custom',
    defaultValue: 'Custom providers',
  },
  server: {
    key: 'ai_assist_admin_web_tools_mode_server',
    defaultValue: 'Deployment defaults',
  },
}

const API = '/admin/ai/api/web-tools'

export default function WebToolsTab() {
  const { t } = useTranslation()
  const [data, setData] = useState<WebToolsResponse | null>(null)
  const [editing, setEditing] = useState(false)
  const [confirmDefaults, setConfirmDefaults] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  useAutoDismiss(Boolean(message), () => setMessage(null), ACTION_NOTICE_MS, message)
  useAutoDismiss(Boolean(data && error && !confirmDefaults), () => setError(null), ACTION_NOTICE_MS, error)

  const load = useCallback(async () => {
    setError(null)
    setMessage(null)
    try {
      setData(await getJSON<WebToolsResponse>(API))
    } catch (err: any) {
      setError(
        err?.message ||
          t(
            'ai_assist_admin_web_tools_load_error',
            'Failed to load web tools settings.'
          )
      )
    }
  }, [t])
  useEffect(() => {
    load()
  }, [load])

  const save = async (webSearch: MultiWebSearchSettings | null) => {
    setBusy(true)
    setError(null)
    setMessage(null)
    try {
      const result = await putJSON<WebToolsResponse>(API, {
        body: { webSearch },
      })
      setData(result)
      setEditing(false)
      setConfirmDefaults(false)
      setMessage(
        t('ai_assist_admin_web_tools_saved', 'Web tools settings saved.')
      )
    } catch (err: any) {
      setError(
        extractApiError(
          err,
          t(
            'ai_assist_admin_web_tools_save_error',
            'Failed to save web tools settings.'
          )
        )
      )
    } finally {
      setBusy(false)
    }
  }

  if (!data) {
    return error ? (
      <Notification
        type="error"
        content={error}
        action={
          <OLButton variant="secondary" onClick={load}>
            {t('ai_assist_retry', 'Retry')}
          </OLButton>
        }
      />
    ) : (
      <>
        <OLSpinner />
        <span className="visually-hidden">
          {t(
            'ai_assist_admin_web_tools_loading',
            'Loading web tools settings…'
          )}
        </span>
      </>
    )
  }

  const stored = data.webSearch
  const mode = stored?.sourceMode ?? 'server'
  const summary = stored && mode !== 'server' ? webSearchStatusSummary(stored, t) : null
  const hasEnabledProviders = stored?.academicSearch === true || Object.values(stored?.providers ?? {}).some(
    config => config?.enabled
  )
  const editDraft = stored
    ? { ...stored, sourceMode: 'custom' as const }
    : undefined
  const clearFeedback = () => {
    setError(null)
    setMessage(null)
  }

  return (
    <div className="ai-admin-web-tools d-flex flex-column gap-3">
      {!data.webToolsEnabled && (
        <Notification
          type="warning"
          content={t(
            'ai_assist_admin_web_tools_disabled_notice',
            'Web tools are disabled by the AI_ASSIST_WEB_TOOLS_ENABLED deployment setting. You can still configure settings here.'
          )}
        />
      )}
      {data.secretsUnreadable && (
        <Notification
          type="error"
          content={t(
            'ai_assist_saved_secret_unreadable',
            'A saved key can no longer be decrypted because the encryption secret changed. Enter the key again.'
          )}
        />
      )}
      {error && !confirmDefaults && (
        <Notification type="error" content={error} />
      )}
      {message && (
        <Notification type="success" content={message} ariaLive="polite" />
      )}
      <SectionBlock
        title={t(
          'ai_assist_admin_web_tools_config_title',
          'Search provider configuration'
        )}
        actions={
          <OLBadge bg="transparent" text="body" className="border">
            {t(MODE_LABEL_KEYS[mode].key, MODE_LABEL_KEYS[mode].defaultValue)}
          </OLBadge>
        }
      >
        {editing ? (
          <fieldset disabled={busy}>
            <legend className="visually-hidden">
              {t(
                'ai_assist_admin_web_tools_legend',
                'Web provider configuration'
              )}
            </legend>
            <WebSearchForm
              admin
              initial={editDraft}
              onSave={save}
              onCancel={() => {
                clearFeedback()
                setEditing(false)
              }}
            />
          </fieldset>
        ) : (
          <>
            {summary?.configured && (
              <>
                <p className="fw-semibold mb-1">
                  {mode === 'disabled'
                    ? t('ai_assist_admin_web_tools_saved_providers', 'Saved providers')
                    : t('ai_assist_admin_web_tools_enabled_providers', 'Enabled providers')}
                </p>
                <ul className="small mb-2">
                  {summary.providers.map(provider => <li key={provider}>{provider}</li>)}
                </ul>
                <p className="small text-muted">
                  {t(
                    'ai_assist_admin_web_tools_saved_strategy',
                    'Saved rotation strategy: __strategy__',
                    { strategy: summary.notes.join(' ') }
                  )}
                </p>
              </>
            )}
            <details className="ai-admin-provider-catalog mb-3">
              <summary className="fw-semibold">
                {t(
                  'ai_assist_admin_web_tools_available_providers',
                  'Available providers (__count__)',
                  { count: Object.keys(WEB_SEARCH_LABELS).length }
                )}
              </summary>
              <ul className="ai-admin-provider-list text-muted mt-2 mb-0">
                {(Object.keys(WEB_SEARCH_LABELS) as WebSearchProviderType[]).map(
                  key => (
                    <li key={key}>{getWebSearchLabel(t, key)}</li>
                  )
                )}
              </ul>
            </details>
            <OLButton
              variant="primary"
              disabled={busy}
              onClick={() => {
                clearFeedback()
                setEditing(true)
              }}
            >
              {t(
                'ai_assist_admin_web_tools_configure_providers',
                'Configure providers'
              )}
            </OLButton>
          </>
        )}
      </SectionBlock>
      {!editing && (
        <SectionBlock
          title={t(
            'ai_assist_admin_web_tools_deployment_actions',
            'Deployment actions'
          )}
        >
          <p className="text-muted">
            {t(
              'ai_assist_admin_web_tools_deployment_actions_desc',
              'Disable web tools without removing saved providers, or restore the deployment defaults.'
            )}
          </p>
          <div className="d-flex flex-wrap gap-2">
            {mode === 'disabled' && editDraft && hasEnabledProviders ? (
              <OLButton
                variant="secondary"
                disabled={busy}
                onClick={() => save(editDraft)}
              >
                {t(
                  'ai_assist_admin_web_tools_enable_saved',
                  'Enable saved providers'
                )}
              </OLButton>
            ) : (
              <OLButton
                variant="secondary"
                disabled={busy || mode === 'disabled'}
                onClick={() =>
                  save({
                    ...stored,
                    sourceMode: 'disabled',
                    providers: stored?.providers ?? {},
                  })
                }
              >
                {t(
                  'ai_assist_admin_web_tools_disable',
                  'Disable web tools'
                )}
              </OLButton>
            )}
            <OLButton
              variant="secondary"
              disabled={busy || !stored}
              onClick={() => {
                clearFeedback()
                if (stored?.academicSearch || Object.keys(stored?.providers ?? {}).length) {
                  setConfirmDefaults(true)
                } else {
                  save(null)
                }
              }}
            >
              {t(
                'ai_assist_admin_web_tools_use_defaults',
                'Use deployment defaults'
              )}
            </OLButton>
          </div>
        </SectionBlock>
      )}
      <ConfirmActionModal
        show={confirmDefaults}
        title={t(
          'ai_assist_admin_web_tools_restore_title',
          'Restore deployment defaults?'
        )}
        body={
          <p className="mb-0">
            {t(
              'ai_assist_admin_web_tools_restore_body',
              'This removes the saved web provider configuration and its credentials. To keep them for later, disable web tools instead.'
            )}
          </p>
        }
        confirmLabel={t(
          'ai_assist_admin_web_tools_restore_confirm',
          'Restore defaults'
        )}
        variant="danger"
        busy={busy}
        error={error}
        onConfirm={() => save(null)}
        onHide={() => {
          if (!busy) {
            setConfirmDefaults(false)
            clearFeedback()
          }
        }}
      />
    </div>
  )
}
