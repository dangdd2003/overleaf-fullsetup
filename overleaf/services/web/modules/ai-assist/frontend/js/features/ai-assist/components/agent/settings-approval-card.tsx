import { useTranslation } from 'react-i18next'
import type { ApprovalDecision } from '../../agent/agent-events'
import { ProposalActions } from './proposal-actions'
import OLBadge from '@/shared/components/ol/ol-badge'
import MaterialIcon from '@/shared/components/material-icon'

export function SettingsApprovalCard({
  toolName,
  args = {},
  onDecision,
  decided,
}: {
  toolName: string
  args: Record<string, unknown>
  onDecision: (decision: ApprovalDecision) => void
  decided?: 'accepted' | 'rejected'
}) {
  const { t } = useTranslation()
  const entries = Object.entries(args).filter(
    ([_, v]) => v !== undefined && v !== null
  )

  return (
    <div className="ai-assist-edit-approval ai-assist-settings-approval">
      <div className="ai-assist-edit-approval-header">
        <span className="ai-assist-edit-approval-prompt">
          {t(
            'ai_assist_confirm_settings_title',
            'Review proposed settings change:'
          )}
        </span>
        <OLBadge bg="info" className="ms-2">
          {t('ai_assist_settings_badge', 'settings')}
        </OLBadge>
        {decided && (
          <OLBadge
            bg={decided === 'accepted' ? 'success' : 'danger'}
            className="ai-assist-edit-decision-badge"
            prepend={
              <MaterialIcon type={decided === 'accepted' ? 'check' : 'close'} />
            }
          >
            {decided === 'accepted'
              ? t('ai_assist_decision_accepted', 'Accepted')
              : t('ai_assist_decision_rejected', 'Rejected')}
          </OLBadge>
        )}
      </div>

      <div className="ai-assist-settings-list">
        <div className="ai-assist-settings-tool-name">{toolName}</div>
        {entries.length === 0 ? (
          <div className="ai-assist-settings-empty">
            {t('ai_assist_settings_no_parameters')}
          </div>
        ) : (
          entries.map(([key, val]) => (
            <div key={key} className="ai-assist-settings-row">
              <span className="ai-assist-settings-key">{key}:</span>
              <span className="ai-assist-settings-value">{String(val)}</span>
            </div>
          ))
        )}
      </div>

      <ProposalActions locked={Boolean(decided)} onDecision={onDecision} />
    </div>
  )
}
