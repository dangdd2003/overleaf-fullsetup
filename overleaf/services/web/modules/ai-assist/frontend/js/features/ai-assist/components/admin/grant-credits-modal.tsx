import { type ChangeEvent, type FormEvent, useId, useState } from 'react'
import { useTranslation } from 'react-i18next'
import Notification from '@/shared/components/notification'
import OLButton from '@/shared/components/ol/ol-button'
import OLForm from '@/shared/components/ol/ol-form'
import OLFormControl from '@/shared/components/ol/ol-form-control'
import OLFormGroup from '@/shared/components/ol/ol-form-group'
import OLFormLabel from '@/shared/components/ol/ol-form-label'
import OLFormText from '@/shared/components/ol/ol-form-text'
import {
  OLModal,
  OLModalBody,
  OLModalFooter,
  OLModalHeader,
  OLModalTitle,
} from '@/shared/components/ol/ol-modal'
import { formatCreditBalance, shownCredits } from '@/shared/utils/format-credit-balance'
import type { UserCreditRow } from './types'

type GrantCreditsModalProps = {
  users: UserCreditRow[]
  busy?: boolean
  error?: string | null
  onSubmit(payload: {
    amount: number
    bucket: 'topup' | 'cycle'
    note: string
  }): void
  onHide(): void
}

/** Modal for granting bonus AI credits to a user (top-up wallet or current cycle). */
export default function GrantCreditsModal({
  users,
  busy = false,
  error = null,
  onSubmit,
  onHide,
}: GrantCreditsModalProps) {
  const { t, i18n } = useTranslation()
  const inputId = useId()
  const noteId = useId()
  const [amountInput, setAmountInput] = useState('')
  const [bucket, setBucket] = useState<'topup' | 'cycle'>('topup')
  const [note, setNote] = useState('')

  const user = users.length === 1 ? users[0] : null
  const shown = user && shownCredits(user)
  const target = user
    ? user.email || user.userId
    : t(
        'ai_assist_admin_selected_users_target',
        'each of the __count__ selected users',
        { count: users.length }
      )

  const parsedAmount = Number(amountInput)
  const isValid =
    Number.isFinite(parsedAmount) && parsedAmount > 0 && parsedAmount <= 1000000

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!isValid || busy) return
    onSubmit({ amount: parsedAmount, bucket, note: note.trim() })
  }

  return (
    <OLModal show onHide={onHide} size="sm">
      <OLForm onSubmit={handleSubmit}>
        <OLModalHeader>
          <OLModalTitle>
            {t('ai_assist_admin_grant_credits', 'Grant credits')}
          </OLModalTitle>
        </OLModalHeader>
        <OLModalBody>
          {error ? (
            <Notification type="error" content={error} className="mb-3" />
          ) : null}
          <p className="mb-3">
            {t(
              'ai_assist_admin_grant_credits_to_prefix',
              'Grant AI credits to'
            )}{' '}
            <strong>{target}</strong>.
          </p>
          {user && shown && (
            <div className="border rounded p-2 mb-3 bg-light small">
              <div className="d-flex justify-content-between">
                <span className="text-muted">
                  {t('ai_assist_admin_monthly_used_cap', 'Monthly used / cap')}
                </span>
                <span>
                  {formatCreditBalance(shown.used, i18n.language)} / {user.allowance == null ? t('unlimited', 'Unlimited') : formatCreditBalance(shown.limit, i18n.language)}
                </span>
              </div>
              <div className="d-flex justify-content-between">
                <span className="text-muted">
                  {t('ai_assist_admin_topup_wallet', 'Top-up wallet')}
                </span>
                <span>{formatCreditBalance(shown.topUpRemaining, i18n.language)}</span>
              </div>
              <div className="d-flex justify-content-between fw-bold border-top mt-1 pt-1">
                <span>
                  {t('ai_assist_admin_total_remaining', 'Total remaining')}
                </span>
                <span>{user.remaining == null ? t('unlimited', 'Unlimited') : formatCreditBalance(shown.remaining, i18n.language)}</span>
              </div>
            </div>
          )}
          <OLFormGroup className="mb-3">
            <OLFormLabel>
              {t('ai_assist_admin_target_bucket', 'Target bucket')}
            </OLFormLabel>
            <div className="d-flex flex-column gap-1 small">
              <label className="d-flex align-items-center gap-2">
                <input
                  type="radio"
                  name="grant-bucket"
                  checked={bucket === 'topup'}
                  disabled={busy}
                  onChange={() => setBucket('topup')}
                />
                <span>
                  {t(
                    'ai_assist_admin_topup_wallet_expiry',
                    'Top-up wallet (uses the configured expiry)'
                  )}
                </span>
              </label>
              <label className="d-flex align-items-center gap-2">
                <input
                  type="radio"
                  name="grant-bucket"
                  checked={bucket === 'cycle'}
                  disabled={busy}
                  onChange={() => setBucket('cycle')}
                />
                <span>
                  {t(
                    'ai_assist_admin_current_cycle_bonus_expiry',
                    'Current cycle bonus (expires at reset)'
                  )}
                </span>
              </label>
            </div>
          </OLFormGroup>
          <OLFormGroup className="mb-3">
            <OLFormLabel htmlFor={inputId}>
              {user
                ? t('ai_assist_admin_credits_to_grant', 'Credits to grant')
                : t(
                    'ai_assist_admin_credits_to_grant_per_user',
                    'Credits to grant per user'
                  )}
            </OLFormLabel>
            <OLFormControl
              id={inputId}
              type="number"
              min={1}
              max={1000000}
              step="any"
              required
              placeholder={t('ai_assist_admin_grant_amount_placeholder', 'e.g. 500')}
              value={amountInput}
              disabled={busy}
              onChange={(e: ChangeEvent<HTMLInputElement>) =>
                setAmountInput(e.target.value)
              }
            />
            <OLFormText>
              {bucket === 'topup'
                ? t(
                    'ai_assist_admin_grant_topup_help',
                    'Added as a rollover top-up lot spent after monthly allowance.'
                  )
                : t(
                    'ai_assist_admin_grant_cycle_help',
                    'Added to the user’s monthly credits until the next reset.'
                  )}
            </OLFormText>
          </OLFormGroup>
          <OLFormGroup>
            <OLFormLabel htmlFor={noteId}>
              {t('ai_assist_admin_note_optional', 'Note (optional)')}
            </OLFormLabel>
            <OLFormControl
              id={noteId}
              type="text"
              maxLength={200}
              placeholder={t(
                'ai_assist_admin_grant_note_placeholder',
                'e.g. Support adjustment'
              )}
              value={note}
              disabled={busy}
              onChange={(e: ChangeEvent<HTMLInputElement>) =>
                setNote(e.target.value)
              }
            />
          </OLFormGroup>
        </OLModalBody>
        <OLModalFooter>
          <OLButton variant="secondary" onClick={onHide} disabled={busy}>
            {t('cancel', 'Cancel')}
          </OLButton>
          <OLButton
            variant="primary"
            type="submit"
            disabled={!isValid || busy}
            isLoading={busy}
          >
            {t('ai_assist_admin_grant_credits', 'Grant credits')}
          </OLButton>
        </OLModalFooter>
      </OLForm>
    </OLModal>
  )
}
