import { useTranslation } from 'react-i18next'
import OLBadge from '@/shared/components/ol/ol-badge'
import type { ApprovalDecision } from '../../agent/agent-events'
import { toolGroupAllowed } from '../../agent/tool-switch'
import { ProposalActions } from './proposal-actions'

export type ConnectorDecision = ApprovalDecision

const ARG_PREVIEW_LIMIT = 160

function formatArg(value: unknown): string {
  const text =
    typeof value === 'string' ? value : (JSON.stringify(value) ?? String(value))
  return text.length > ARG_PREVIEW_LIMIT
    ? `${text.slice(0, ARG_PREVIEW_LIMIT)}…`
    : text
}

function siteOf(url: unknown): string {
  try {
    return new URL(String(url)).host
  } catch {
    return ''
  }
}

/** Asks before the assistant runs a connector tool or opens a web page. */
export function ConnectorApprovalCard({
  connectorName,
  toolName,
  toolTitle,
  args = {},
  allowAlways = false,
  onDecision,
}: {
  connectorName: string
  toolName: string
  toolTitle?: string
  args?: Record<string, unknown>
  /** Off for a tool the server asks about each time. */
  allowAlways?: boolean
  onDecision: (decision: ConnectorDecision) => void
}) {
  const { t } = useTranslation()
  const isWebPage = toolName === 'web_fetch'
  const canAccept = toolGroupAllowed(
    isWebPage ? 'webTools' : 'connectorTools'
  )
  const site = isWebPage ? siteOf(args.url) : ''
  const entries = Object.entries(args).filter(
    ([, v]) => v !== undefined && v !== null
  )

  const alwaysLabel = () => {
    if (!allowAlways) return undefined
    if (!isWebPage) return t('connector_permission_allow', 'Always allow')
    return site
      ? t('ai_assist_always_allow_site', 'Always allow __site__', { site })
      : undefined
  }

  return (
    <div
      className="ai-assist-edit-approval ai-assist-settings-approval"
      data-testid="connector-approval-card"
    >
      <div className="ai-assist-edit-approval-header">
        <span className="ai-assist-edit-approval-prompt">
          {isWebPage
            ? t('ai_assist_confirm_open_page', 'Open this web page?')
            : t('ai_assist_confirm_connector_tool', 'Run this tool?')}
        </span>
        <OLBadge bg="info" className="ms-2">
          {connectorName}
        </OLBadge>
      </div>

      <div className="ai-assist-settings-list">
        {!isWebPage && (
          <div className="ai-assist-settings-row">
            <span className="ai-assist-settings-key">
              {t('ai_assist_connector_tool_label', 'Tool:')}
            </span>
            <span className="ai-assist-settings-value">
              {toolTitle || toolName.replace(/^mcp__[a-zA-Z0-9_-]+__/, '')}
            </span>
          </div>
        )}
        {entries.map(([key, val]) => (
          <div key={key} className="ai-assist-settings-row">
            <span className="ai-assist-settings-key">{key}:</span>
            <span className="ai-assist-settings-value">{formatArg(val)}</span>
          </div>
        ))}
      </div>

      <ProposalActions
        locked={false}
        canAccept={canAccept}
        alwaysLabel={alwaysLabel()}
        onDecision={onDecision}
      />
    </div>
  )
}
