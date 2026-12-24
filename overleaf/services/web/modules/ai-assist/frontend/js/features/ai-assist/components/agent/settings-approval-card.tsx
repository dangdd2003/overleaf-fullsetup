import { useTranslation } from 'react-i18next'
import type { ApprovalDecision } from '../../agent/agent-events'
import { ProposalActions } from './proposal-actions'
import { formatSettingValue, getSettingLabel } from './setting-labels'
import OLBadge from '@/shared/components/ol/ol-badge'
import MaterialIcon from '@/shared/components/material-icon'

export function SettingsApprovalCard({
  args = {},
  onDecision,
  decided,
}: {
  args: Record<string, unknown>
  onDecision: (decision: ApprovalDecision) => void
  decided?: 'accepted' | 'rejected'
}) {
  const { t } = useTranslation()
  const entries = Object.entries(args).filter(
    ([key, v]) =>
      v !== undefined &&
      v !== null &&
      // The path says which document it is; the id says nothing to a reader
      !(key === 'rootDocId' && args.rootDocPath)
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
        {entries.length === 0 ? (
          <div className="ai-assist-settings-empty">
            {t('ai_assist_settings_no_parameters')}
          </div>
        ) : (
          entries.map(([key, val]) => (
            <div key={key} className="ai-assist-settings-row">
              <span className="ai-assist-settings-key">{getSettingLabel(key, t)}:</span>
              <span className="ai-assist-settings-value">
                {formatSettingValue(key, val, t)}
              </span>
            </div>
          ))
        )}
      </div>

      <ProposalActions locked={Boolean(decided)} onDecision={onDecision} />
    </div>
  )
}
