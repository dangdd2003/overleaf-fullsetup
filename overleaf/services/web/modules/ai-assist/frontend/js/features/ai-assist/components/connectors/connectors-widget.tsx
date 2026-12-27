import { useState, useEffect, useCallback, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { PlugsConnected } from '@phosphor-icons/react'
import OLButton from '@/shared/components/ol/ol-button'
import OLSpinner from '@/shared/components/ol/ol-spinner'
import { useHeldSize } from '@/features/settings/hooks/use-held-size'
import LinkingStatus from '@/features/settings/components/linking/status'
import Notification from '@/shared/components/notification'
import getMeta from '@/utils/meta'
import { toolGroupAllowed } from '../../agent/tool-switch'
import { ConnectorCard } from './connector-card'
import { ConnectorModal } from './connector-modal'
import { ToolPermissionsModal } from './tool-permissions-modal'
import { ImportConnectorsModal } from './import-connectors-modal'
import { ConnectorsMeta, ConnectorView } from '../../connectors/types'
import {
  CONNECTORS_CHANGED_EVENT,
  connectorErrorMessage,
  isConnectorsEnabled,
  listConnectors,
} from '../../connectors/api'
import { OAUTH_CHANNEL, OAUTH_STORAGE_KEY } from '../../connectors/oauth-popup'

// Rows shown before the list folds; the rest sit behind a Show more toggle
const FOLDED_COUNT = 3

export default function ConnectorsWidget() {
  const { t } = useTranslation()
  const enabled = isConnectorsEnabled()
  const turnedOff =
    getMeta('ol-aiTurnedOffByAdmin') || !toolGroupAllowed('connectorTools')

  const [connectors, setConnectors] = useState<ConnectorView[]>([])
  const [meta, setMeta] = useState<ConnectorsMeta | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const [modalConnector, setModalConnector] = useState<{
    open: boolean
    connector: ConnectorView | null
  }>({
    open: false,
    connector: null,
  })

  const [importing, setImporting] = useState(false)
  const [expanded, setExpanded] = useState(false)

  const [configuringToolsConnector, setConfiguringToolsConnector] =
    useState<ConnectorView | null>(null)

  const fetchConnectors = useCallback(async () => {
    try {
      const res = await listConnectors()
      setConnectors(res.connectors || [])
      setMeta(res.meta || null)
      setError(null)
    } catch (err) {
      setError(
        connectorErrorMessage(
          err,
          t('connectors_load_failed', 'Failed to load connectors')
        )
      )
    } finally {
      setLoading(false)
    }
  }, [t])

  useEffect(() => {
    if (!enabled) return
    fetchConnectors()

    const handleChanged = () => {
      fetchConnectors()
    }
    window.addEventListener(CONNECTORS_CHANGED_EVENT, handleChanged)

    // A sign-in that finishes after its window stopped being watched (closed
    // early, or cut off by the server's opener policy) still shows up here
    const channel =
      typeof BroadcastChannel !== 'undefined'
        ? new BroadcastChannel(OAUTH_CHANNEL)
        : null
    if (channel) channel.onmessage = handleChanged
    const handleStorage = (event: StorageEvent) => {
      if (event.key === OAUTH_STORAGE_KEY) handleChanged()
    }
    window.addEventListener('storage', handleStorage)
    return () => {
      window.removeEventListener(CONNECTORS_CHANGED_EVENT, handleChanged)
      window.removeEventListener('storage', handleStorage)
      channel?.close()
    }
  }, [enabled, fetchConnectors])

  // A connector added or imported lands at the end of the list, so unfold
  // it rather than leave the new row hidden
  const previousCount = useRef<number | null>(null)
  useEffect(() => {
    if (loading) return
    if (
      previousCount.current !== null &&
      connectors.length > previousCount.current
    ) {
      setExpanded(true)
    }
    previousCount.current = connectors.length
  }, [loading, connectors.length])

  const descriptionRef = useHeldSize('connectors.description', loading)
  const bodyRef = useHeldSize('connectors.body', loading)

  if (!enabled) return null

  const activeCount = connectors.filter(
    c => c.enabled && c.status === 'connected'
  ).length
  const totalCount = connectors.length

  const foldable = totalCount > FOLDED_COUNT
  const visibleConnectors =
    foldable && !expanded ? connectors.slice(0, FOLDED_COUNT) : connectors
  const hiddenConnectors = connectors.slice(visibleConnectors.length)
  const hiddenNeedingAttention = hiddenConnectors.filter(
    c => c.status === 'error' || c.status === 'needs_auth'
  ).length

  return (
    <div
      className="settings-widget-container connectors-widget"
      data-testid="connectors-settings"
    >
      <div className="linking-icon-fixed-position">
        <PlugsConnected size={40} aria-hidden="true" />
      </div>

      <div className="description-container" ref={descriptionRef}>
        <div className="title-row">
          <h4 id="ai-connectors">{t('connectors', 'Connectors')}</h4>
        </div>
        <p className="small">
          {t(
            'connectors_description',
            'Connect external resources and documentation tools via remote Model Context Protocol (MCP) servers.'
          )}
        </p>

        {totalCount === 0 && loading ? (
          <div className="connectors-loading" role="status">
            <OLSpinner size="sm" />
            <span className="small">
              {t('loading_connectors', 'Loading connectors...')}
            </span>
          </div>
        ) : null}

        {totalCount === 0 && !loading && !error && !turnedOff ? (
          <p className="small" data-testid="connectors-empty">
            {t(
              'connectors_empty_description',
              'No connectors configured. Add a remote MCP server to give the assistant access to external tools and documentation.'
            )}
          </p>
        ) : null}

        {totalCount > 0 && (
          <div className="connectors-status">
            {activeCount > 0 ? (
              <LinkingStatus
                status="success"
                description={t(
                  'connectors_active_summary',
                  '__active__ of __total__ active',
                  { active: activeCount, total: totalCount }
                )}
              />
            ) : (
              <span className="small linking-ai-assist-secondary-text">
                {t(
                  'connectors_none_active',
                  'No active connectors (__total__ configured)',
                  { total: totalCount }
                )}
              </span>
            )}
          </div>
        )}

        {error ? (
          <div className="mt-2">
            <Notification
              type="error"
              isDismissible
              onDismiss={() => setError(null)}
              content={error}
              action={
                <OLButton
                  variant="secondary"
                  size="sm"
                  type="button"
                  onClick={fetchConnectors}
                >
                  {t('connector_try_again', 'Try again')}
                </OLButton>
              }
            />
          </div>
        ) : null}
      </div>

      <div className="connectors-widget-actions">
        {turnedOff ? null : (
          <>
            <OLButton
              variant="secondary"
              type="button"
              onClick={() => setImporting(true)}
            >
              {t('import', 'Import')}
            </OLButton>
            <OLButton
              variant="secondary"
              type="button"
              onClick={() => setModalConnector({ open: true, connector: null })}
            >
              {t('add_custom_connector', 'Add custom connector')}
            </OLButton>
          </>
        )}
      </div>

      {/* Takes no space while empty, see the stylesheet */}
      <div className="connectors-widget-body" ref={bodyRef}>
        {turnedOff ? (
          <p className="small text-muted mb-2">
            {t(
              'ai_assist_connectors_unavailable_for_account',
              'Connectors are not available for this account.'
            )}
          </p>
        ) : null}
        {connectors.length > 0 ? (
          <ul
            id="connectors-card-list"
            className="connectors-card-list"
            aria-label={t('connectors', 'Connectors')}
          >
            {visibleConnectors.map(connector => (
              <li key={connector.id}>
                <fieldset disabled={turnedOff}>
                  <ConnectorCard
                    connector={connector}
                    onEdit={() => setModalConnector({ open: true, connector })}
                    onConfigureTools={() =>
                      setConfiguringToolsConnector(connector)
                    }
                  />
                </fieldset>
              </li>
            ))}
          </ul>
        ) : null}

        {foldable ? (
          <div className="connectors-fold">
            <OLButton
              variant="ghost"
              size="sm"
              type="button"
              className="connectors-fold-toggle"
              trailingIcon={expanded ? 'expand_less' : 'expand_more'}
              aria-expanded={expanded}
              aria-controls="connectors-card-list"
              onClick={() => setExpanded(value => !value)}
              data-testid="connectors-fold-toggle"
            >
              {expanded
                ? t('connectors_show_less', 'Show less')
                : t('connectors_show_more', 'Show __count__ more', {
                    count: hiddenConnectors.length,
                  })}
            </OLButton>
            {!expanded && hiddenNeedingAttention > 0 ? (
              <span className="small connectors-fold-attention">
                {t(
                  'connectors_hidden_need_attention',
                  '__count__ hidden need attention',
                  { count: hiddenNeedingAttention }
                )}
              </span>
            ) : null}
          </div>
        ) : null}
      </div>

      {importing ? (
        <ImportConnectorsModal show onHide={() => setImporting(false)} />
      ) : null}

      {modalConnector.open ? (
        <ConnectorModal
          show={modalConnector.open}
          onHide={() => setModalConnector({ open: false, connector: null })}
          connector={modalConnector.connector}
          meta={meta}
        />
      ) : null}

      {configuringToolsConnector ? (
        <ToolPermissionsModal
          show
          onHide={() => setConfiguringToolsConnector(null)}
          connector={configuringToolsConnector}
        />
      ) : null}
    </div>
  )
}
