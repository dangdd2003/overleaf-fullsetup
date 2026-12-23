import { ACTION_NOTICE_MS, useAutoDismiss } from '@/shared/hooks/use-auto-dismiss'
import { type KeyboardEvent, useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { getJSON } from '@/infrastructure/fetch-json'
import Notification from '@/shared/components/notification'
import OLButton from '@/shared/components/ol/ol-button'
import OLBadge from '@/shared/components/ol/ol-badge'
import OLCard from '@/shared/components/ol/ol-card'
import OLSpinner from '@/shared/components/ol/ol-spinner'
import CreditsTab from './credits-tab'
import ProvidersTab from './providers-tab'
import WebToolsTab from './web-tools-tab'
import {
  ADMIN_TABS,
  type AdminConfigResponse,
  type AdminTab,
  adminTabUrl,
  type FlashMessage,
  parseAdminTab,
} from './types'

const TAB_LABEL_KEYS: Record<AdminTab, { key: string; defaultValue: string }> = {
  providers: {
    key: 'ai_assist_admin_tab_providers',
    defaultValue: 'Providers & Models',
  },
  credits: {
    key: 'ai_assist_admin_tab_credits',
    defaultValue: 'Credits',
  },
  'web-tools': {
    key: 'ai_assist_admin_tab_web_tools',
    defaultValue: 'Web Tools',
  },
}

const TAB_SUBTITLE_KEYS: Record<AdminTab, { key: string; defaultValue: string }> = {
  providers: {
    key: 'ai_assist_admin_tab_providers_subtitle',
    defaultValue:
      'Configure server-wide AI providers, model endpoints, and per-token pricing.',
  },
  credits: {
    key: 'ai_assist_admin_tab_credits_subtitle',
    defaultValue:
      'Manage monthly credits, wallet expiry, credit requests and user balances.',
  },
  'web-tools': {
    key: 'ai_assist_admin_tab_web_tools_subtitle',
    defaultValue:
      'Manage server-wide providers for web search and page or PDF retrieval.',
  },
}

function usesConfig(tab: AdminTab) {
  return tab === 'providers' || tab === 'credits'
}

function tabId(tab: AdminTab) {
  return `ai-admin-tab-${tab}`
}

function panelId(tab: AdminTab) {
  return `ai-admin-panel-${tab}`
}

export default function AiAdminPage() {
  const { t } = useTranslation()
  const [tab, setTab] = useState<AdminTab>(() => parseAdminTab(window.location.search))
  const [config, setConfig] = useState<AdminConfigResponse | null>(null)
  const [pendingRequests, setPendingRequests] = useState(0)
  const [needsConfig, setNeedsConfig] = useState(usesConfig(tab))
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [flash, setFlash] = useState<FlashMessage | null>(null)
  useAutoDismiss(Boolean(flash), () => setFlash(null), ACTION_NOTICE_MS, flash?.id)

  const pushFlash = useCallback(
    (type: FlashMessage['type'], content: string) => {
      setFlash({ id: Date.now() + Math.random(), type, content })
    },
    []
  )

  const loadConfig = useCallback(async () => {
    setLoading(true)
    setLoadError(null)
    try {
      const data = await getJSON<AdminConfigResponse>('/admin/ai/api/config')
      setConfig(data)
    } catch (err: any) {
      setLoadError(
        err?.message ||
          t(
            'ai_assist_admin_load_config_error',
            'Failed to load AI configuration.'
          )
      )
    } finally {
      setLoading(false)
    }
  }, [t])

  useEffect(() => {
    if (needsConfig) loadConfig()
  }, [needsConfig, loadConfig])

  const selectTab = useCallback((next: AdminTab) => {
    if (usesConfig(next)) setNeedsConfig(true)
    setTab(next)
    setFlash(null)
    window.history.replaceState(
      window.history.state,
      '',
      adminTabUrl(next, window.location.search)
    )
  }, [])

  function handleTabKeyDown(event: KeyboardEvent<HTMLUListElement>) {
    const current = ADMIN_TABS.indexOf(tab)
    let next: number | null = null
    switch (event.key) {
      case 'ArrowRight':
        next = (current + 1) % ADMIN_TABS.length
        break
      case 'ArrowLeft':
        next = (current - 1 + ADMIN_TABS.length) % ADMIN_TABS.length
        break
      case 'Home':
        next = 0
        break
      case 'End':
        next = ADMIN_TABS.length - 1
        break
      default:
        return
    }
    event.preventDefault()
    const target = ADMIN_TABS[next]
    selectTab(target)
    document.getElementById(tabId(target))?.focus()
  }

  return (
    <div className="row">
      <div className="col-12">
        <OLCard>
          <div className="page-header">
            <h1>{t('ai_assist_admin_title', 'Manage AI')}</h1>
          </div>

          {flash ? (
            <Notification
              key={flash.id}
              type={flash.type}
              content={flash.content}
              ariaLive="polite"
              className="mb-4"
              isDismissible
              onDismiss={() => setFlash(null)}
            />
          ) : null}

          <div className="ol-tabs">
            <div className="nav-tabs-container">
              <ul
                className="nav nav-tabs align-left"
                role="tablist"
                aria-label={t('ai_assist_admin_title', 'Manage AI')}
                onKeyDown={handleTabKeyDown}
              >
                {ADMIN_TABS.map(item => (
                  <li key={item} role="presentation">
                    <button
                      type="button"
                      role="tab"
                      id={tabId(item)}
                      aria-controls={panelId(item)}
                      aria-selected={tab === item}
                      tabIndex={tab === item ? 0 : -1}
                      className={`nav-link ${tab === item ? 'active' : ''}`}
                      onClick={() => selectTab(item)}
                    >
                      {t(TAB_LABEL_KEYS[item].key, TAB_LABEL_KEYS[item].defaultValue)}
                      {item === 'credits' && pendingRequests > 0 && (
                        <OLBadge bg="warning" className="ms-2">
                          {pendingRequests}
                        </OLBadge>
                      )}
                    </button>
                  </li>
                ))}
              </ul>
            </div>

            <div className="tab-content">
              <div
                className="tab-pane active"
                role="tabpanel"
                id={panelId(tab)}
                aria-labelledby={tabId(tab)}
                tabIndex={0}
              >
                <p className="text-muted mb-4">
                  {t(
                    TAB_SUBTITLE_KEYS[tab].key,
                    TAB_SUBTITLE_KEYS[tab].defaultValue
                  )}
                </p>

                {tab === 'web-tools' ? (
                  <WebToolsTab />
                ) : loading ? (
                  <div className="py-5 text-center">
                    <OLSpinner />
                    <span className="visually-hidden">
                      {t(
                        'ai_assist_admin_loading_config',
                        'Loading AI configuration…'
                      )}
                    </span>
                  </div>
                ) : loadError ? (
                  <Notification
                    type="error"
                    content={loadError}
                    className="mb-0"
                    action={
                      <OLButton
                        variant="secondary"
                        size="sm"
                        onClick={loadConfig}
                      >
                        {t('ai_assist_retry', 'Retry')}
                      </OLButton>
                    }
                  />
                ) : config ? (
                  tab === 'providers' ? (
                    <ProvidersTab
                      initialPrimary={config.provider}
                      initialFastProvider={config.fastProvider}
                      onConfigUpdated={setConfig}
                      onFlash={pushFlash}
                    />
                  ) : (
                    <CreditsTab
                      initialCreditsConfig={config.creditsConfig}
                      onConfigUpdated={setConfig}
                      onFlash={pushFlash}
                      onPendingCountChange={setPendingRequests}
                    />
                  )
                ) : null}
              </div>
            </div>
          </div>
        </OLCard>
      </div>
    </div>
  )
}
