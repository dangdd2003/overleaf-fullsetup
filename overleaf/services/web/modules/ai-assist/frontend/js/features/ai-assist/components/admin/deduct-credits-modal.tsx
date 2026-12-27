import { type ChangeEvent, type FormEvent, useId, useState } from 'react'
import { useTranslation } from 'react-i18next'
import Notification from '@/shared/components/notification'
import OLButton from '@/shared/components/ol/ol-button'
import OLForm from '@/shared/components/ol/ol-form'
import OLFormControl from '@/shared/components/ol/ol-form-control'
import OLFormGroup from '@/shared/components/ol/ol-form-group'
import OLFormLabel from '@/shared/components/ol/ol-form-label'
import {
  OLModal,
  OLModalBody,
  OLModalFooter,
  OLModalHeader,
  OLModalTitle,
} from '@/shared/components/ol/ol-modal'
import { formatCreditAmount } from '@/shared/utils/format-credit-balance'
import type { UserCreditRow } from './types'

type DeductCreditsModalProps = {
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

export default function DeductCreditsModal({
  users,
  busy = false,
  error = null,
  onSubmit,
  onHide,
}: DeductCreditsModalProps) {
  const { t, i18n } = useTranslation()
  const inputId = useId()
  const noteId = useId()
  const [amountInput, setAmountInput] = useState('')
  const [bucket, setBucket] = useState<'topup' | 'cycle'>('topup')
  const [note, setNote] = useState('')

  const user = users.length === 1 ? users[0] : null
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
            {t('ai_assist_admin_deduct_credits', 'Deduct credits')}
          </OLModalTitle>
        </OLModalHeader>
        <OLModalBody>
          {error ? (
            <Notification type="error" content={error} className="mb-3" />
          ) : null}
          <p className="mb-3">
            {t(
              'ai_assist_admin_deduct_credits_from_prefix',
              'Deduct credits from'
            )}{' '}
            <strong>{target}</strong>.
          </p>
          <OLFormGroup className="mb-3">
            <OLFormLabel>
              {t('ai_assist_admin_source_bucket', 'Source bucket')}
            </OLFormLabel>
            <div className="d-flex flex-column gap-1 small">
              <label className="d-flex align-items-center gap-2">
                <input
                  type="radio"
                  name="deduct-bucket"
                  checked={bucket === 'topup'}
                  disabled={busy}
                  onChange={() => setBucket('topup')}
                />
                <span>
                  {user
                    ? t(
                        'ai_assist_admin_topup_wallet_available',
                        'Top-up wallet (__available__ available)',
                        {
                          available: formatCreditAmount(
                            user.topUpRemaining,
                            i18n.language
                          ),
                        }
                      )
                    : t('ai_assist_admin_topup_wallet', 'Top-up wallet')}
                </span>
              </label>
              <label className="d-flex align-items-center gap-2">
                <input
                  type="radio"
                  name="deduct-bucket"
                  checked={bucket === 'cycle'}
                  disabled={busy}
                  onChange={() => setBucket('cycle')}
                />
                <span>
                  {t(
                    'ai_assist_admin_current_cycle_allowance',
                    'Current cycle allowance'
                  )}
                </span>
              </label>
            </div>
          </OLFormGroup>
          <OLFormGroup className="mb-3">
            <OLFormLabel htmlFor={inputId}>
              {user
                ? t('ai_assist_admin_credits_to_deduct', 'Credits to deduct')
                : t(
                    'ai_assist_admin_credits_to_deduct_per_user',
                    'Credits to deduct per user'
                  )}
            </OLFormLabel>
            <OLFormControl
              id={inputId}
              type="number"
              min={1}
              max={1000000}
              step="any"
              required
              value={amountInput}
              disabled={busy}
              onChange={(e: ChangeEvent<HTMLInputElement>) =>
                setAmountInput(e.target.value)
              }
            />
          </OLFormGroup>
          <OLFormGroup>
            <OLFormLabel htmlFor={noteId}>
              {t('ai_assist_admin_note_optional', 'Note (optional)')}
            </OLFormLabel>
            <OLFormControl
              id={noteId}
              type="text"
              maxLength={200}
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
            variant="danger"
            type="submit"
            disabled={!isValid || busy}
            isLoading={busy}
          >
            {t('ai_assist_admin_deduct_credits', 'Deduct credits')}
          </OLButton>
        </OLModalFooter>
      </OLForm>
    </OLModal>
  )
}
