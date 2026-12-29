import { type ChangeEvent, type FormEvent, useCallback, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { putJSON } from '@/infrastructure/fetch-json'
import OLButton from '@/shared/components/ol/ol-button'
import OLCol from '@/shared/components/ol/ol-col'
import OLForm from '@/shared/components/ol/ol-form'
import OLFormControl from '@/shared/components/ol/ol-form-control'
import OLFormGroup from '@/shared/components/ol/ol-form-group'
import OLFormLabel from '@/shared/components/ol/ol-form-label'
import OLFormText from '@/shared/components/ol/ol-form-text'
import OLRow from '@/shared/components/ol/ol-row'
import { AdminSection } from '@/shared/components/admin-panel'
import CreditBalancesTable from './credit-balances-table'
import CreditRequestsTable from './credit-requests-table'
import type {
  AdminConfigResponse,
  CreditsConfig,
  FlashMessage,
} from './types'

type CreditsTabProps = {
  initialCreditsConfig: CreditsConfig
  onConfigUpdated(next: AdminConfigResponse): void
  onFlash(type: FlashMessage['type'], content: string): void
  onPendingCountChange(count: number): void
}

const MAX_ALLOWANCE = 1000000
const MAX_EXPIRY_DAYS = 3650

/** Monthly credits, wallet expiry, credit requests, and user balances. */
export default function CreditsTab({
  initialCreditsConfig,
  onConfigUpdated,
  onFlash,
  onPendingCountChange,
}: CreditsTabProps) {
  const { t } = useTranslation()
  const [allowanceInput, setAllowanceInput] = useState(
    initialCreditsConfig.monthlyAllowance == null
      ? ''
      : String(initialCreditsConfig.monthlyAllowance)
  )
  const [expiryInput, setExpiryInput] = useState(
    initialCreditsConfig.topUpExpiryDays == null
      ? ''
      : String(initialCreditsConfig.topUpExpiryDays)
  )
  const [saving, setSaving] = useState(false)
  const [refreshKey, setRefreshKey] = useState(0)
  const refreshBalances = useCallback(() => setRefreshKey(key => key + 1), [])

  async function handleSave(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (saving) return
    // An empty allowance is no limit
    const allowance = allowanceInput.trim() === '' ? null : Number(allowanceInput)
    const expiry = expiryInput.trim() === '' ? null : Number(expiryInput)
    if (
      (allowance !== null &&
        (!Number.isInteger(allowance) ||
          allowance < 0 ||
          allowance > MAX_ALLOWANCE)) ||
      (expiry !== null &&
        (!Number.isInteger(expiry) || expiry < 1 || expiry > MAX_EXPIRY_DAYS))
    ) {
      onFlash('error', t('ai_assist_admin_credits_settings_invalid', 'Enter valid credit settings.'))
      return
    }
    setSaving(true)
    try {
      const res = await putJSON<AdminConfigResponse>('/admin/ai/api/config', {
        body: {
          creditsConfig: { monthlyAllowance: allowance, topUpExpiryDays: expiry },
        },
      })
      setAllowanceInput(
        res.creditsConfig.monthlyAllowance == null
          ? ''
          : String(res.creditsConfig.monthlyAllowance)
      )
      setExpiryInput(
        res.creditsConfig.topUpExpiryDays == null
          ? ''
          : String(res.creditsConfig.topUpExpiryDays)
      )
      onConfigUpdated(res)
      onFlash(
        'success',
        t('ai_assist_admin_section_saved', '__section__ saved.', {
          section: t('ai_assist_admin_credit_settings', 'Credit settings'),
        })
      )
      refreshBalances()
    } catch (err: any) {
      onFlash(
        'error',
        err?.message ||
          t('ai_assist_admin_section_save_failed', 'Failed to save __section__.', {
            section: t('ai_assist_admin_credit_settings', 'Credit settings'),
          })
      )
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="d-flex flex-column gap-4">
      <OLForm
        aria-label={t('ai_assist_admin_credit_settings', 'Credit settings')}
        onSubmit={handleSave}
      >
        <AdminSection title={t('ai_assist_admin_credit_settings', 'Credit settings')}>
          <OLRow className="g-3">
            <OLCol xs={12} sm={6} md={4}>
              <OLFormGroup>
                <OLFormLabel htmlFor="ai-credits-monthly-allowance">
                  {t('ai_assist_admin_monthly_credits_default', 'Monthly credits for every user')}
                </OLFormLabel>
                <OLFormControl
                  id="ai-credits-monthly-allowance"
                  type="number"
                  min={0}
                  max={MAX_ALLOWANCE}
                  step={1}
                  disabled={saving}
                  placeholder={t('unlimited', 'Unlimited')}
                  value={allowanceInput}
                  onChange={(e: ChangeEvent<HTMLInputElement>) => {
                    // Text that is no number reads as empty too
                    if (e.target.validity?.badInput) return
                    setAllowanceInput(e.target.value)
                  }}
                />
                <OLFormText>
                  {t(
                    'ai_assist_admin_monthly_credits_default_help',
                    'Used for users without their own monthly credits. Leave empty for no limit. Each user can be set separately in the balances table below.'
                  )}
                </OLFormText>
              </OLFormGroup>
            </OLCol>
            <OLCol xs={12} sm={6} md={4}>
              <OLFormGroup>
                <OLFormLabel htmlFor="ai-credits-expiry-days">
                  {t('ai_assist_admin_wallet_expiry_days', 'Wallet credits expiry (days)')}
                </OLFormLabel>
                <OLFormControl
                  id="ai-credits-expiry-days"
                  type="number"
                  min={1}
                  max={MAX_EXPIRY_DAYS}
                  step={1}
                  disabled={saving}
                  placeholder={t('ai_assist_admin_never', 'Never')}
                  value={expiryInput}
                  onChange={(e: ChangeEvent<HTMLInputElement>) =>
                    setExpiryInput(e.target.value)
                  }
                />
                <OLFormText>
                  {t(
                    'ai_assist_admin_wallet_expiry_help',
                    'Days until granted wallet credits expire. Leave empty so they never expire.'
                  )}
                </OLFormText>
              </OLFormGroup>
            </OLCol>
          </OLRow>
          <div className="d-flex justify-content-end mt-3">
            <OLButton type="submit" variant="primary" disabled={saving} isLoading={saving}>
              {t('ai_assist_admin_save_credit_settings', 'Save credit settings')}
            </OLButton>
          </div>
        </AdminSection>
      </OLForm>
      <CreditRequestsTable
        onFlash={onFlash}
        onDecided={refreshBalances}
        onPendingCountChange={onPendingCountChange}
      />
      <CreditBalancesTable onFlash={onFlash} refreshKey={refreshKey} />
    </div>
  )
}
