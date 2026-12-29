import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import OLButton from '@/shared/components/ol/ol-button'
import OLFormControl from '@/shared/components/ol/ol-form-control'
import type { ApprovalDecision } from '../../agent/agent-events'

export function ProposalActions({
  locked,
  onDecision,
  canAccept = true,
  alwaysLabel,
}: {
  locked: boolean
  onDecision: (decision: ApprovalDecision) => void
  canAccept?: boolean
  /** Adds a button that accepts and does not ask again. */
  alwaysLabel?: string
}) {
  const { t } = useTranslation()
  const [note, setNote] = useState('')
  const instruction = note.trim()
  const sendFeedback = () => onDecision({ accepted: false, revise: true, note: instruction })
  return (
    <>
      <OLFormControl
        type="text"
        size="sm"
        value={note}
        disabled={locked}
        placeholder={t(
          'ai_assist_edit_revision_placeholder',
          'What should the assistant change? (optional)'
        )}
        onChange={event => setNote(event.target.value)}
        onKeyDown={event => {
          if (event.key === 'Enter' && !event.nativeEvent.isComposing && event.keyCode !== 229) {
            event.preventDefault()
            event.stopPropagation()
            if (!locked && instruction && !event.repeat) sendFeedback()
          }
        }}
      />

      <div className="ai-assist-edit-approval-actions">
        <OLButton
          type="button"
          variant="secondary"
          size="sm"
          disabled={locked}
          onClick={() => onDecision({ accepted: false })}
        >
          {t('reject', 'Reject')}
        </OLButton>
        {alwaysLabel && (
          <OLButton
            type="button"
            variant="secondary"
            size="sm"
            disabled={locked || Boolean(instruction) || !canAccept}
            onClick={() => onDecision({ accepted: true, always: true })}
          >
            {alwaysLabel}
          </OLButton>
        )}
        <OLButton
          type="button"
          variant="primary"
          size="sm"
          disabled={locked || (!instruction && !canAccept)}
          onClick={instruction ? sendFeedback : () => onDecision({ accepted: true })}
        >
          {instruction ? t('send_feedback', 'Send feedback') : t('accept', 'Accept')}
        </OLButton>
      </div>
    </>
  )
}
