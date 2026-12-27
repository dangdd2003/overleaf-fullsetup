import { type ChangeEvent, type FormEvent, useId, useState } from 'react'
import { useTranslation } from 'react-i18next'
import Notification from '@/shared/components/notification'
import OLButton from '@/shared/components/ol/ol-button'
import OLForm from '@/shared/components/ol/ol-form'
import OLFormCheckbox from '@/shared/components/ol/ol-form-checkbox'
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
import type { UserCreditRow } from './types'

type MonthlyAllowanceModalProps = {
  user: UserCreditRow
  busy?: boolean
  error?: string | null
  onSubmit(payload: { amount: number | null }): void
  onHide(): void
}

/** Monthly AI credits of one user, in place of the site default. */
export default function MonthlyAllowanceModal({
  user,
  busy = false,
  error = null,
  onSubmit,
  onHide,
}: MonthlyAllowanceModalProps) {
  const { t } = useTranslation()
  const inputId = useId()
  const [amountInput, setAmountInput] = useState(
    user.allowance == null ? '' : String(user.allowance)
  )
  const [useDefault, setUseDefault] = useState(user.customAllowance === null)

  const parsedAmount = Number(amountInput)
  const isValid =
    useDefault ||
    (amountInput.trim() !== '' &&
      Number.isInteger(parsedAmount) &&
      parsedAmount >= 0 &&
      parsedAmount <= 1000000)

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!isValid || busy) return
    onSubmit({ amount: useDefault ? null : parsedAmount })
  }

  return (
    <OLModal show onHide={onHide} size="sm">
      <OLForm onSubmit={handleSubmit}>
        <OLModalHeader>
          <OLModalTitle>
            {t('ai_assist_admin_monthly_credits', 'Monthly credits')}
          </OLModalTitle>
        </OLModalHeader>
        <OLModalBody>
          {error ? (
            <Notification type="error" content={error} className="mb-3" />
          ) : null}
          <OLFormGroup className="mb-3">
            <OLFormLabel htmlFor={inputId}>
              {t('ai_assist_admin_monthly_credits_for_user', 'Monthly credits for __user__', {
                user: user.email || user.userId,
              })}
            </OLFormLabel>
            <OLFormControl
              id={inputId}
              type="number"
              min={0}
              max={1000000}
              step={1}
              required={!useDefault}
              value={amountInput}
              disabled={busy || useDefault}
              onChange={(e: ChangeEvent<HTMLInputElement>) =>
                setAmountInput(e.target.value)
              }
            />
          </OLFormGroup>
          <OLFormGroup>
            <OLFormCheckbox
              autoComplete="off"
              label={t('ai_assist_admin_use_site_default', 'Use the site default')}
              checked={useDefault}
              disabled={busy}
              onChange={(e: ChangeEvent<HTMLInputElement>) =>
                setUseDefault(e.target.checked)
              }
            />
            <OLFormText>
              {t(
                'ai_assist_admin_monthly_credits_help',
                'Takes effect at once. Top-up credits are not changed.'
              )}
            </OLFormText>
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
            {t('save')}
          </OLButton>
        </OLModalFooter>
      </OLForm>
    </OLModal>
  )
}
